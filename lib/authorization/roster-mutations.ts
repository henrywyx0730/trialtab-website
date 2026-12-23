import type { PrismaClient } from "@/app/generated/prisma/client";
import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "@/lib/database/serializable-transaction";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";
import { judgeRosterProjection } from "./judge-pairing-reads";
import {
  readExpectedRoundRosterVersion,
  roundRosterVersion,
} from "./round-roster-version";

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

type RosterMutationErrorCode =
  | "INVALID_REQUEST"
  | "RESOURCE_NOT_FOUND"
  | "CONCURRENT_MODIFICATION"
  | "BALLOT_SUBMITTED";

type PairingRosterProjection = ReturnType<typeof judgeRosterProjection>;

// A single-role save whose expected participant no longer matches. Carries the
// current roster so the Judge sees who is recorded now instead of a blind
// overwrite.
class RosterRoleConflict extends Error {
  constructor(readonly roleAssignments: PairingRosterProjection) {
    super("CONCURRENT_MODIFICATION");
    this.name = "RosterRoleConflict";
  }
}

class RosterMutationError extends Error {
  constructor(readonly code: RosterMutationErrorCode) {
    super(code);
    this.name = "RosterMutationError";
  }
}

const roleSlots = new Map<string, ReadonlySet<number | null>>([
  ["opening", new Set([null])],
  ["closing", new Set([null])],
  ["witness", new Set([1, 2, 3])],
  ["direct_attorney", new Set([1, 2, 3])],
  ["cross_attorney", new Set([1, 2, 3])],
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
  if (value === 1 || value === 2 || value === 3) return value;
  reject("INVALID_REQUEST");
}

function readOptionalMemberId(value: unknown) {
  if (value === null) return null;
  if (typeof value !== "string") reject("INVALID_REQUEST");
  const memberId = value.trim();
  if (!memberId || memberId.length > 128) reject("INVALID_REQUEST");
  return memberId;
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
  if (error instanceof RosterRoleConflict) {
    return authenticationJsonResponse(
      { error: "CONCURRENT_MODIFICATION", roleAssignments: error.roleAssignments },
      409
    );
  }
  if (error instanceof RosterMutationError) {
    if (
      error.code === "CONCURRENT_MODIFICATION" ||
      error.code === "BALLOT_SUBMITTED"
    ) {
      return authenticationJsonResponse({ error: error.code }, 409);
    }
    return authenticationJsonResponse(
      { error: error.code },
      error.code === "INVALID_REQUEST" ? 400 : 404
    );
  }
  if (isRetryableSerializableTransactionError(error)) {
    return authenticationJsonResponse(
      { error: "CONCURRENT_MODIFICATION" },
      409
    );
  }
  return authenticationJsonResponse({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function rosterJsonResponse(
  body: unknown,
  status: number,
  version: string
) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Origin, Sec-Fetch-Site",
      ETag: version,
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
      const expectedVersion = readExpectedRoundRosterVersion(request);
      if (!expectedVersion) reject("INVALID_REQUEST");

      const saved = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
        const pairing = await tx.pairing.findUnique({
          where: { id: pairingId },
          select: {
            tournamentId: true,
            prosecutionId: true,
            defenseId: true,
            tournament: { select: { format: true } },
          },
        });
        if (!pairing) reject("RESOURCE_NOT_FOUND");

        const witnessCount = pairing.tournament.format === "6v6" ? 3 : 2;
        if (
          assignments.some(
            ({ witnessSlot }) =>
              witnessSlot !== null && witnessSlot > witnessCount
          )
        ) {
          reject("INVALID_REQUEST");
        }

        const policy = createAuthorizationPolicyService({ database: tx });
        let participantTeamId: string | null = null;
        try {
          await policy.requireTournamentAdmin({
            userId: actor.userId,
            tournamentId: pairing.tournamentId,
          });
        } catch (error) {
          if (
            error instanceof AuthorizationError &&
            error.code === "FORBIDDEN"
          ) {
            try {
              const participant = await policy.requireTournamentParticipant({
                userId: actor.userId,
                tournamentId: pairing.tournamentId,
              });
              participantTeamId = participant.teamId;
            } catch {
              throw new AuthorizationError("RESOURCE_NOT_FOUND");
            }
          } else {
            throw error;
          }
        }

        const expectedTeamId =
          side === "P" ? pairing.prosecutionId : pairing.defenseId;
        if (teamId !== expectedTeamId) reject("RESOURCE_NOT_FOUND");
        if (participantTeamId !== null && participantTeamId !== teamId) {
          reject("RESOURCE_NOT_FOUND");
        }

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

        const currentAssignments = await tx.roundRoleAssignment.findMany({
          where: { pairingId, teamId, side },
          select: { memberId: true, role: true, witnessSlot: true },
        });
        if (roundRosterVersion(currentAssignments) !== expectedVersion) {
          reject("CONCURRENT_MODIFICATION");
        }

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

      return rosterJsonResponse(saved, 200, roundRosterVersion(saved));
    } catch (error) {
      return errorResponse(error);
    }
  }

  // One role at a time, for Judges selecting participants on their Ballot and
  // for ADMIN corrections. Writes the same RoundRoleAssignment rows the
  // Official Roster page edits. Compare-and-set on the participant the caller
  // last saw for this role (null = unassigned): a different current value
  // means another Judge or ADMIN changed it, so nothing is written and the
  // current roster is returned. Other roles are never touched.
  async function saveRosterRole(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 4 * 1024);
      const pairingId = requiredString(input.pairingId);
      const side = readSide(input.side);
      const role = requiredString(input.role);
      const witnessSlot = readWitnessSlot(input.witnessSlot);
      if (!roleSlots.get(role)?.has(witnessSlot)) reject("INVALID_REQUEST");
      const memberId = readOptionalMemberId(input.memberId);
      const expectedMemberId = readOptionalMemberId(input.expectedMemberId);

      const result = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          const pairing = await tx.pairing.findUnique({
            where: { id: pairingId },
            select: {
              tournamentId: true,
              prosecutionId: true,
              defenseId: true,
              tournament: { select: { format: true } },
            },
          });
          if (!pairing) reject("RESOURCE_NOT_FOUND");

          // Tournament ADMIN, or a Judge with an authoritative assignment to
          // this exact pairing. Outsiders learn nothing (404); members of the
          // tournament without either authority are refused (403).
          const policy = createAuthorizationPolicyService({ database: tx });
          let membership;
          try {
            membership = await policy.requireTournamentMembership({
              userId: actor.userId,
              tournamentId: pairing.tournamentId,
            });
          } catch (error) {
            if (error instanceof AuthorizationError && error.code === "FORBIDDEN") {
              throw new AuthorizationError("RESOURCE_NOT_FOUND");
            }
            throw error;
          }
          let actorKind: "ADMIN" | "JUDGE";
          if (membership.roles.includes("ADMIN")) {
            actorKind = "ADMIN";
          } else if (membership.roles.includes("JUDGE")) {
            const assignment = await policy.requireJudgeAssignmentForPairing({
              userId: actor.userId,
              pairingId,
            });
            // A Judge's submitted Ballot is locked: participant corrections
            // after submission belong to the tab room (Official Roster page).
            const ownBallot = await tx.ballot.findUnique({
              where: {
                judgeAssignmentId_pairingId: {
                  judgeAssignmentId: assignment.assignmentId,
                  pairingId,
                },
              },
              select: { lifecycleStatus: true },
            });
            if (ownBallot?.lifecycleStatus === "SUBMITTED") {
              reject("BALLOT_SUBMITTED");
            }
            actorKind = "JUDGE";
          } else {
            throw new AuthorizationError("FORBIDDEN");
          }

          const witnessCount = pairing.tournament.format === "6v6" ? 3 : 2;
          if (
            (pairing.tournament.format !== "4v4" &&
              pairing.tournament.format !== "6v6") ||
            (witnessSlot !== null && witnessSlot > witnessCount)
          ) {
            reject("INVALID_REQUEST");
          }
          if (pairing.prosecutionId === pairing.defenseId) {
            reject("RESOURCE_NOT_FOUND");
          }
          const pairingTeams = await tx.team.count({
            where: {
              id: { in: [pairing.prosecutionId, pairing.defenseId] },
              tournamentId: pairing.tournamentId,
            },
          });
          if (pairingTeams !== 2) reject("RESOURCE_NOT_FOUND");
          const teamId = side === "P" ? pairing.prosecutionId : pairing.defenseId;

          // The selected participant must be an imported member of the team
          // performing this side in this pairing.
          if (memberId) {
            const member = await tx.teamMember.findFirst({
              where: { id: memberId, teamId },
              select: { id: true },
            });
            if (!member) reject("RESOURCE_NOT_FOUND");
          }

          const readPairingRoster = async () =>
            judgeRosterProjection({
              prosecutionId: pairing.prosecutionId,
              defenseId: pairing.defenseId,
              tournament: pairing.tournament,
              roleAssignments: await tx.roundRoleAssignment.findMany({
                where: { pairingId },
                select: {
                  memberId: true,
                  teamId: true,
                  side: true,
                  role: true,
                  witnessSlot: true,
                  member: { select: { teamId: true, name: true } },
                },
              }),
            });

          // The current value is exactly what Judges are shown for this role:
          // one valid row, otherwise unassigned (none, or ambiguous rows).
          const before = await readPairingRoster();
          const currentMemberId =
            before.find(
              (assignment) =>
                assignment.side === side &&
                assignment.role === role &&
                assignment.witnessSlot === witnessSlot
            )?.memberId ?? null;
          // Already recorded as requested (for example, the other Judge chose
          // the same participant first): nothing to change, and not a conflict.
          if (currentMemberId === memberId) {
            return { roleAssignments: before, changed: false, actorKind, teamId };
          }
          if (currentMemberId !== expectedMemberId) {
            throw new RosterRoleConflict(before);
          }

          // Replace every row for this one role on this side (including any
          // invalid or duplicated rows Judges could not see), then record the
          // selection. Other roles and the other side are untouched.
          await tx.roundRoleAssignment.deleteMany({
            where: { pairingId, side, role, witnessSlot },
          });
          if (memberId) {
            await tx.roundRoleAssignment.create({
              data: { pairingId, teamId, memberId, side, role, witnessSlot },
            });
          }
          return {
            roleAssignments: await readPairingRoster(),
            changed: true,
            actorKind,
            teamId,
            previousMemberId: currentMemberId,
          };
        }
      );

      if (result.changed) {
        // Rosters keep only their current state; this structured line is the
        // change record (identifiers only, no names or Ballot content).
        console.info(
          JSON.stringify({
            event: "round_roster_role_updated",
            pairingId,
            teamId: result.teamId,
            side,
            role,
            witnessSlot,
            previousMemberId: result.previousMemberId ?? null,
            memberId,
            actorUserId: actor.userId,
            actorKind: result.actorKind,
            at: operationNow().toISOString(),
          })
        );
      }
      return authenticationJsonResponse(
        { roleAssignments: result.roleAssignments },
        200
      );
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { saveRoster, saveRosterRole };
}
