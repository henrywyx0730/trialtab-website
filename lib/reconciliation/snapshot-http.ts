import type { PrismaClient } from "@/app/generated/prisma/client";
import { resolveApplicationModeConfiguration } from "@/lib/application-mode";
import { AuthorizationError } from "@/lib/authorization/authorization";
import { createAuthorizationPolicyService } from "@/lib/authorization/authorization-policy";
import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";

import {
  ReconciliationSnapshotError,
  deriveCommentFingerprintKey,
  isAcceptablePassphrase,
  loadReconciliationSnapshot,
  type ReconciliationSource,
} from "./snapshot-builder";

type Dependencies = Readonly<{
  database: PrismaClient;
  authenticateMutation: (
    request: Request,
    now?: Date
  ) => Promise<Readonly<{ userId: string; sessionId: string }>>;
  source?: () => ReconciliationSource;
  now?: () => Date;
}>;

class InvalidSnapshotRequest extends Error {}

function currentSource(): ReconciliationSource {
  const configuration = resolveApplicationModeConfiguration();
  return {
    mode: configuration.mode,
    dataPartition: configuration.dataPartition,
    origin: configuration.currentOrigin,
  };
}

const AUTHORIZATION_STATUSES: Record<AuthorizationError["code"], number> = {
  AUTHENTICATION_REQUIRED: 401,
  FORBIDDEN: 403,
  RESOURCE_NOT_FOUND: 404,
  AUTHORIZATION_CONFLICT: 409,
  SERVICE_UNAVAILABLE: 503,
};

// POST so that the comparison passphrase travels in the body, never a URL.
// The handler reads and fingerprints data; it performs no database writes.
export function createReconciliationSnapshotHandler(dependencies: Dependencies) {
  const policy = createAuthorizationPolicyService({ database: dependencies.database });
  const now = () => dependencies.now?.() ?? new Date();

  return async function handleReconciliationSnapshot(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(request, now());
      const body = await readBoundedJsonObject(request, 4 * 1024);
      const { tournamentId, passphrase } = body;
      if (
        typeof tournamentId !== "string" ||
        tournamentId.length === 0 ||
        tournamentId.length > 200 ||
        !isAcceptablePassphrase(passphrase)
      ) {
        throw new InvalidSnapshotRequest();
      }
      await policy.requireTournamentAdmin({ userId: actor.userId, tournamentId });
      const snapshot = await loadReconciliationSnapshot(dependencies.database, {
        tournamentId,
        fingerprintKey: deriveCommentFingerprintKey(passphrase),
        source: (dependencies.source ?? currentSource)(),
        now: now(),
      });
      return authenticationJsonResponse(
        snapshot as unknown as Record<string, unknown>,
        200
      );
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return authenticationJsonResponse(
          { error: error.code },
          AUTHORIZATION_STATUSES[error.code]
        );
      }
      if (error instanceof AuthenticationHttpError) {
        return authenticationJsonResponse(
          { error: error.code },
          error.code === "PAYLOAD_TOO_LARGE" ? 413 : error.code === "REQUEST_REJECTED" ? 403 : 400
        );
      }
      if (error instanceof InvalidSnapshotRequest) {
        return authenticationJsonResponse({ error: "INVALID_REQUEST" }, 400);
      }
      if (error instanceof ReconciliationSnapshotError) {
        if (error.code === "NOT_FOUND") {
          return authenticationJsonResponse({ error: "NOT_FOUND" }, 404);
        }
        return authenticationJsonResponse(
          {
            error: error.code,
            message:
              error.code === "RANKING_POLICY_BLOCKED"
                ? "Reconciliation requires the current opponent-adjusted ranking formula."
                : "This tournament format cannot be reconciled.",
          },
          409
        );
      }
      return authenticationJsonResponse({ error: "SERVICE_UNAVAILABLE" }, 503);
    }
  };
}
