import type {
  AdminBootstrapGrant,
  PrismaClient,
} from "@/app/generated/prisma/client";

import {
  ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS,
  computeAdminBootstrapSelectorVerifier,
  generateAdminBootstrapSelector,
} from "./admin-bootstrap";
import {
  AuthenticationChallengeError,
  type createAuthenticationChallengeLifecycleService,
} from "./authentication-challenge-lifecycle";
import type {
  SessionMetadata,
  createSessionInTransaction as createSessionInTransactionType,
  revokeSessionInTransaction as revokeSessionInTransactionType,
} from "./session-lifecycle";
import { normalizeAuthenticationEmail } from "./user-email";

export type AdminBootstrapErrorCode =
  | "INVALID_EMAIL"
  | "TOURNAMENT_NOT_FOUND"
  | "BOOTSTRAP_UNAVAILABLE"
  | "ACTIVE_BOOTSTRAP_GRANT_EXISTS"
  | "INVALID_OR_EXPIRED_BOOTSTRAP"
  | "ACCOUNT_CONTEXT_CONFLICT"
  | "CONCURRENT_BOOTSTRAP_CONFLICT"
  | "CONFIGURATION_ERROR"
  | "STORE_FAILED";

const messages: Record<AdminBootstrapErrorCode, string> = {
  INVALID_EMAIL: "Administrator bootstrap email is invalid.",
  TOURNAMENT_NOT_FOUND: "Tournament was not found.",
  BOOTSTRAP_UNAVAILABLE: "BOOTSTRAP_UNAVAILABLE",
  ACTIVE_BOOTSTRAP_GRANT_EXISTS: "ACTIVE_BOOTSTRAP_GRANT_EXISTS",
  INVALID_OR_EXPIRED_BOOTSTRAP: "Administrator bootstrap proof is invalid or expired.",
  ACCOUNT_CONTEXT_CONFLICT: "Administrator bootstrap account context conflicts.",
  CONCURRENT_BOOTSTRAP_CONFLICT: "Another administrator bootstrap operation won the race.",
  CONFIGURATION_ERROR: "Administrator bootstrap configuration is unavailable.",
  STORE_FAILED: "Administrator bootstrap storage is unavailable.",
};

export class AdminBootstrapError extends Error {
  constructor(readonly code: AdminBootstrapErrorCode) {
    super(messages[code]);
    this.name = "AdminBootstrapError";
  }
}

type GrantMetadata = Omit<AdminBootstrapGrant, "selectorVerifier">;

type CreatedSession = {
  token: string;
  session: SessionMetadata;
};

type ChallengeService = Pick<
  ReturnType<typeof createAuthenticationChallengeLifecycleService>,
  "consume"
>;

type SessionCreator = typeof createSessionInTransactionType;
type SessionRevoker = typeof revokeSessionInTransactionType;

class AdminBootstrapChallengeAbort extends AuthenticationChallengeError {
  constructor(readonly bootstrapCode: AdminBootstrapErrorCode) {
    super("INVALID_OR_EXPIRED_CHALLENGE");
    this.name = "AdminBootstrapChallengeAbort";
  }
}

function bootstrapError(code: AdminBootstrapErrorCode): never {
  throw new AdminBootstrapError(code);
}

function abortCompletion(code: AdminBootstrapErrorCode): never {
  throw new AdminBootstrapChallengeAbort(code);
}

function validNow(value: Date) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    bootstrapError("STORE_FAILED");
  }
}

function grantMetadata(grant: AdminBootstrapGrant): GrantMetadata {
  return {
    id: grant.id,
    tournamentId: grant.tournamentId,
    normalizedEmail: grant.normalizedEmail,
    status: grant.status,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
    expiresAt: grant.expiresAt,
    consumedAt: grant.consumedAt,
    resultingUserId: grant.resultingUserId,
  };
}

function databaseErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
}

function isConcurrentDatabaseError(error: unknown) {
  return [
    "P1008",
    "P2002",
    "P2028",
    "P2034",
    "SQLITE_BUSY",
    "SQLITE_BUSY_SNAPSHOT",
  ].includes(databaseErrorCode(error));
}

function normalizeGrantEmail(email: string) {
  try {
    return normalizeAuthenticationEmail(email).normalizedEmail;
  } catch {
    bootstrapError("INVALID_EMAIL");
  }
}

export function createAdminBootstrapGrantService(options: {
  database: PrismaClient;
}) {
  const { database } = options;

  async function create(input: {
    tournamentId: string;
    email: string;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    const normalizedEmail = normalizeGrantEmail(input.email);
    if (!input.tournamentId) bootstrapError("TOURNAMENT_NOT_FOUND");

    try {
      const outcome = await database.$transaction(async (transaction) => {
        const tournament = await transaction.tournament.findUnique({
          where: { id: input.tournamentId },
          select: { id: true },
        });
        if (!tournament) bootstrapError("TOURNAMENT_NOT_FOUND");

        await transaction.adminBootstrapGrant.updateMany({
          where: {
            tournamentId: tournament.id,
            status: "ACTIVE",
            expiresAt: { lte: operationNow },
          },
          data: { status: "EXPIRED", updatedAt: operationNow },
        });

        const adminCount = await transaction.tournamentRoleGrant.count({
          where: {
            role: "ADMIN",
            membership: { tournamentId: tournament.id },
          },
        });
        const consumedGrantCount = await transaction.adminBootstrapGrant.count({
          where: { tournamentId: tournament.id, status: "CONSUMED" },
        });
        if (adminCount > 0 || consumedGrantCount > 0) {
          return {
            kind: "ERROR" as const,
            code: "BOOTSTRAP_UNAVAILABLE" as const,
          };
        }

        const active = await transaction.adminBootstrapGrant.findFirst({
          where: { tournamentId: tournament.id, status: "ACTIVE" },
          select: { id: true },
        });
        if (active) {
          return {
            kind: "ERROR" as const,
            code: "ACTIVE_BOOTSTRAP_GRANT_EXISTS" as const,
          };
        }

        const selector = generateAdminBootstrapSelector();
        const selectorVerifier = computeAdminBootstrapSelectorVerifier(selector);
        const expiresAt = new Date(
          operationNow.getTime() + ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS
        );
        const grant = await transaction.adminBootstrapGrant.create({
          data: {
            tournamentId: tournament.id,
            normalizedEmail,
            selectorVerifier: Uint8Array.from(selectorVerifier),
            createdAt: operationNow,
            updatedAt: operationNow,
            expiresAt,
          },
        });

        return {
          kind: "CREATED" as const,
          selector,
          grant: grantMetadata(grant),
        };
      });
      if (outcome.kind === "ERROR") bootstrapError(outcome.code);
      return { selector: outcome.selector, grant: outcome.grant };
    } catch (error) {
      if (error instanceof AdminBootstrapError) throw error;
      if (isConcurrentDatabaseError(error)) {
        bootstrapError("CONCURRENT_BOOTSTRAP_CONFLICT");
      }
      bootstrapError("STORE_FAILED");
    }
  }

  async function resolveForChallenge(input: { selector: string; now?: Date }) {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    let selectorVerifier: Buffer;
    try {
      selectorVerifier = computeAdminBootstrapSelectorVerifier(input.selector);
    } catch {
      return { kind: "UNAVAILABLE" as const };
    }

    try {
      return await database.$transaction(async (transaction) => {
        const grant = await transaction.adminBootstrapGrant.findUnique({
          where: { selectorVerifier: Uint8Array.from(selectorVerifier) },
        });
        if (!grant || grant.status !== "ACTIVE") {
          return { kind: "UNAVAILABLE" as const };
        }
        if (grant.expiresAt <= operationNow) {
          await transaction.adminBootstrapGrant.updateMany({
            where: {
              id: grant.id,
              status: "ACTIVE",
              expiresAt: { lte: operationNow },
            },
            data: { status: "EXPIRED", updatedAt: operationNow },
          });
          return { kind: "UNAVAILABLE" as const };
        }
        const adminCount = await transaction.tournamentRoleGrant.count({
          where: {
            role: "ADMIN",
            membership: { tournamentId: grant.tournamentId },
          },
        });
        if (adminCount > 0) return { kind: "UNAVAILABLE" as const };
        return {
          kind: "ELIGIBLE" as const,
          grant: grantMetadata(grant),
        };
      });
    } catch (error) {
      if (isConcurrentDatabaseError(error)) {
        bootstrapError("CONCURRENT_BOOTSTRAP_CONFLICT");
      }
      bootstrapError("STORE_FAILED");
    }
  }

  return { create, resolveForChallenge };
}

export function createAdminBootstrapCompletionService(options: {
  database: PrismaClient;
  challenges: ChallengeService;
  createSessionInTransaction: SessionCreator;
  revokeSessionInTransaction: SessionRevoker;
}) {
  async function complete(input: {
    grantSelector: string;
    challengeSelector: string;
    otp: string;
    presentedSession: { id: string; userId: string } | null;
    now?: Date;
  }): Promise<{ user: { id: string }; session: CreatedSession }> {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    let selectorVerifier: Buffer;
    try {
      selectorVerifier = computeAdminBootstrapSelectorVerifier(
        input.grantSelector
      );
    } catch {
      bootstrapError("INVALID_OR_EXPIRED_BOOTSTRAP");
    }

    try {
      const consumed = await options.challenges.consume({
        selector: input.challengeSelector,
        otp: input.otp,
        expectedPurpose: "ADMIN_BOOTSTRAP",
        now: operationNow,
        onConsumed: async ({ transaction, challenge }) => {
          const grant = await transaction.adminBootstrapGrant.findUnique({
            where: { selectorVerifier: Uint8Array.from(selectorVerifier) },
          });
          if (
            !grant ||
            grant.status !== "ACTIVE" ||
            grant.expiresAt <= operationNow ||
            grant.normalizedEmail !== challenge.normalizedEmail
          ) {
            abortCompletion("INVALID_OR_EXPIRED_BOOTSTRAP");
          }

          const existingAdmin = await transaction.tournamentRoleGrant.count({
            where: {
              role: "ADMIN",
              membership: { tournamentId: grant.tournamentId },
            },
          });
          if (existingAdmin > 0) {
            abortCompletion("INVALID_OR_EXPIRED_BOOTSTRAP");
          }

          if (input.presentedSession) {
            const storedSession = await transaction.session.findUnique({
              where: { id: input.presentedSession.id },
              select: { userId: true },
            });
            if (
              !storedSession ||
              storedSession.userId !== input.presentedSession.userId
            ) {
              abortCompletion("ACCOUNT_CONTEXT_CONFLICT");
            }
          }

          const ownedEmail = await transaction.userEmail.findUnique({
            where: { normalizedEmail: grant.normalizedEmail },
            include: { user: true },
          });

          let userId: string;
          if (ownedEmail) {
            if (
              ownedEmail.user.status !== "ACTIVE" ||
              (challenge.userId !== null &&
                challenge.userId !== ownedEmail.userId)
            ) {
              abortCompletion("INVALID_OR_EXPIRED_BOOTSTRAP");
            }
            userId = ownedEmail.userId;
          } else {
            if (challenge.userId !== null) {
              abortCompletion("INVALID_OR_EXPIRED_BOOTSTRAP");
            }
            if (input.presentedSession) {
              abortCompletion("ACCOUNT_CONTEXT_CONFLICT");
            }
            const user = await transaction.user.create({
              data: {
                status: "ACTIVE",
                createdAt: operationNow,
                updatedAt: operationNow,
              },
              select: { id: true },
            });
            userId = user.id;
            await transaction.userEmail.create({
              data: {
                userId,
                displayEmail: grant.normalizedEmail,
                normalizedEmail: grant.normalizedEmail,
                verifiedAt: operationNow,
                isPrimary: true,
                createdAt: operationNow,
                updatedAt: operationNow,
              },
            });
          }

          if (
            input.presentedSession &&
            input.presentedSession.userId !== userId
          ) {
            abortCompletion("ACCOUNT_CONTEXT_CONFLICT");
          }

          const membership = await transaction.tournamentMembership.findUnique({
            where: {
              userId_tournamentId: {
                userId,
                tournamentId: grant.tournamentId,
              },
            },
            select: { id: true },
          });
          if (membership) abortCompletion("INVALID_OR_EXPIRED_BOOTSTRAP");

          const claimedIdentity = await transaction.tournamentIdentity.findFirst({
            where: {
              tournamentId: grant.tournamentId,
              claimedByUserId: userId,
            },
            select: { id: true },
          });
          if (claimedIdentity) {
            abortCompletion("INVALID_OR_EXPIRED_BOOTSTRAP");
          }

          await transaction.tournamentMembership.create({
            data: {
              userId,
              tournamentId: grant.tournamentId,
              role: "ADMIN",
              createdAt: operationNow,
              updatedAt: operationNow,
              roleGrants: {
                create: { role: "ADMIN", createdAt: operationNow },
              },
            },
          });

          const consumedGrant = await transaction.adminBootstrapGrant.updateMany({
            where: {
              id: grant.id,
              status: "ACTIVE",
              expiresAt: { gt: operationNow },
              consumedAt: null,
              resultingUserId: null,
            },
            data: {
              status: "CONSUMED",
              consumedAt: operationNow,
              resultingUserId: userId,
              updatedAt: operationNow,
            },
          });
          if (consumedGrant.count !== 1) {
            abortCompletion("CONCURRENT_BOOTSTRAP_CONFLICT");
          }

          if (input.presentedSession) {
            await options.revokeSessionInTransaction(transaction, {
              sessionId: input.presentedSession.id,
              reason: "SECURITY_ROTATION",
              now: operationNow,
            });
          }
          const session = await options.createSessionInTransaction(transaction, {
            userId,
            now: operationNow,
          });
          return { user: { id: userId }, session };
        },
      });
      return consumed.result;
    } catch (error) {
      if (error instanceof AdminBootstrapChallengeAbort) {
        bootstrapError(error.bootstrapCode);
      }
      if (error instanceof AuthenticationChallengeError) {
        if (error.code === "CONFIGURATION_ERROR") {
          bootstrapError("CONFIGURATION_ERROR");
        }
        if (error.code === "CONCURRENT_CHALLENGE_CONFLICT") {
          bootstrapError("CONCURRENT_BOOTSTRAP_CONFLICT");
        }
        if (error.code === "DATA_INTEGRITY_ERROR") {
          bootstrapError("STORE_FAILED");
        }
        bootstrapError("INVALID_OR_EXPIRED_BOOTSTRAP");
      }
      if (isConcurrentDatabaseError(error)) {
        bootstrapError("CONCURRENT_BOOTSTRAP_CONFLICT");
      }
      bootstrapError("STORE_FAILED");
    }
  }

  return { complete };
}
