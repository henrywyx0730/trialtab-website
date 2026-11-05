import type { PrismaClient } from "@/app/generated/prisma/client";
import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

type Dependencies = {
  database: PrismaClient;
  authenticateMutation: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  now?: () => Date;
};

type RosterSide = "P" | "D";

type RosterAssignment = Readonly<{
  memberId: string;
  side: RosterSide;
  role: string;
  witnessSlot: number | null;
}>;

type RosterMutationErrorCode = "INVALID_REQUEST" | "RESOURCE_NOT_FOUND";

class RosterMutationError extends Error {
  constructor(readonly code: RosterMutationErrorCode) {
    super(code);
    this.name = "RosterMutationError";
  }
}

const roleSlots = new Map<string, ReadonlySet<number | null>>([
  ["opening", new Set([null])],
  ["closing", new Set([null])],
  ["witness", new Set([1, 2])],
  ["direct_attorney", new Set([1, 2])],
  ["cross_attorney", new Set([1, 2])],
]);

function reject(code: RosterMutationErrorCode): never {
  throw new RosterMutationError(code);
}

function requiredString(value: unknown) {
  if (typeof value !== "string" || value.length === 0) {
    reject("INVALID_REQUEST");
  }
  return value;
}

function readSide(value: unknown): RosterSide {
  if (value !== "P" && value !== "D") reject("INVALID_REQUEST");
  return value;
}

function readWitnessSlot(value: unknown) {
  if (value === null) return null;
  if (value === 1 || value === 2) return value;
  reject("INVALID_REQUEST");
}

function readAssignments(value: unknown, side: RosterSide) {
  if (!Array.isArray(value) || value.length > 32) {
    reject("INVALID_REQUEST");
  }
  const assignments: RosterAssignment[] = [];
  const occupiedRoles = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      reject("INVALID_REQUEST");
    }
    const input = raw as Record<string, unknown>;
    if (typeof input.memberId !== "string") reject("INVALID_REQUEST");
    if (input.side !== side) reject("INVALID_REQUEST");
    const role = requiredString(input.role);
    const witnessSlot = readWitnessSlot(input.witnessSlot);
    if (!roleSlots.get(role)?.has(witnessSlot)) reject("INVALID_REQUEST");

    const memberId = input.memberId.trim();
    if (!memberId) continue;
    const roleKey = `${role}:${witnessSlot ?? "none"}`;
    if (occupiedRoles.has(roleKey)) reject("INVALID_REQUEST");
    occupiedRoles.add(roleKey);
    assignments.push({ memberId, side, role, witnessSlot });
  }
  return assignments;
}

function errorResponse(error: unknown) {
  if (error instanceof AuthorizationError) {
    const statuses: Record<AuthorizationError["code"], number> = {
      AUTHENTICATION_REQUIRED: 401,
      FORBIDDEN: 403,
      RESOURCE_NOT_FOUND: 404,
      AUTHORIZATION_CONFLICT: 409,
      SERVICE_UNAVAILABLE: 503,
    };
    return authenticationJsonResponse(
      { error: error.code },
      statuses[error.code]
    );
  }
  if (error instanceof AuthenticationHttpError) {
    return authenticationJsonResponse(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  if (error instanceof RosterMutationError) {
    return authenticationJsonResponse(
      { error: error.code },
      error.code === "INVALID_REQUEST" ? 400 : 404
    );
  }
  return authenticationJsonResponse({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function rosterJsonResponse(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Origin, Sec-Fetch-Site",
    },
  });
}

export function createRosterMutationHandlers(dependencies: Dependencies) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function saveRoster(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 32 * 1024);
      const pairingId = requiredString(input.pairingId);
      const teamId = requiredString(input.teamId);
      const side = readSide(input.side);
      const assignments = readAssignments(input.assignments, side);

      const saved = await dependencies.database.$transaction(async (tx) => {
        const pairing = await tx.pairing.findUnique({
          where: { id: pairingId },
          select: {
            tournamentId: true,
            prosecutionId: true,
            defenseId: true,
          },
        });
        if (!pairing) reject("RESOURCE_NOT_FOUND");

        const policy = createAuthorizationPolicyService({ database: tx });
        let membership;
        try {
          membership = await policy.requireTournamentMembership({
            userId: actor.userId,
            tournamentId: pairing.tournamentId,
          });
        } catch (error) {
          if (
            error instanceof AuthorizationError &&
            error.code === "FORBIDDEN"
          ) {
            throw new AuthorizationError("RESOURCE_NOT_FOUND");
          }
          throw error;
        }

        if (membership.roles.includes("PARTICIPANT")) {
          const participant = await policy.requireTournamentParticipant({
            userId: actor.userId,
            tournamentId: pairing.tournamentId,
          });
          if (participant.teamId !== teamId) reject("RESOURCE_NOT_FOUND");
        } else if (!membership.roles.includes("ADMIN")) {
          throw new AuthorizationError("FORBIDDEN");
        }

        const expectedTeamId =
          side === "P" ? pairing.prosecutionId : pairing.defenseId;
        if (teamId !== expectedTeamId) reject("RESOURCE_NOT_FOUND");

        if (pairing.prosecutionId === pairing.defenseId) {
          reject("RESOURCE_NOT_FOUND");
        }
        const pairingTeams = await tx.team.findMany({
          where: {
            id: { in: [pairing.prosecutionId, pairing.defenseId] },
            tournamentId: pairing.tournamentId,
          },
          select: { id: true },
        });
        if (pairingTeams.length !== 2) {
          reject("RESOURCE_NOT_FOUND");
        }

        const memberIds = [...new Set(assignments.map(({ memberId }) => memberId))];
        const memberCount = await tx.teamMember.count({
          where: { id: { in: memberIds }, teamId },
        });
        if (memberCount !== memberIds.length) reject("RESOURCE_NOT_FOUND");

        await tx.roundRoleAssignment.deleteMany({
          where: { pairingId, teamId, side },
        });
        if (assignments.length > 0) {
          await tx.roundRoleAssignment.createMany({
            data: assignments.map((assignment) => ({
              pairingId,
              teamId,
              ...assignment,
            })),
          });
        }
        return tx.roundRoleAssignment.findMany({
          where: { pairingId, teamId, side },
          select: {
            memberId: true,
            role: true,
            witnessSlot: true,
          },
          orderBy: [{ witnessSlot: "asc" }, { role: "asc" }],
        });
      });

      return rosterJsonResponse(saved, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { saveRoster };
}
