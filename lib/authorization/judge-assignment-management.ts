import type { PrismaClient } from "@/app/generated/prisma/client";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import {
  judgeAvailableFor,
  parseJudgeAvailability,
} from "@/lib/judges/judge-availability";
import { judgeHasTeamConflict } from "@/lib/judges/judge-conflicts";
import {
  AuthenticationHttpError,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";
import { authoritativeJudgeAssignmentStatuses } from "./judge-assignment-authority";

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

type Dependencies = {
  database: PrismaClient;
  authenticateRead: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  authenticateMutation: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  now?: () => Date;
};

type AssignmentManagementErrorCode =
  | "INVALID_REQUEST"
  | "RESOURCE_NOT_FOUND"
  | "ASSIGNMENT_CONFLICT"
  | "JUDGE_UNAVAILABLE"
  | "JUDGE_TEAM_CONFLICT";

class AssignmentManagementError extends Error {
  constructor(readonly code: AssignmentManagementErrorCode) {
    super(code);
    this.name = "AssignmentManagementError";
  }
}

function reject(code: AssignmentManagementErrorCode): never {
  throw new AssignmentManagementError(code);
}

function requiredString(value: unknown) {
  if (typeof value !== "string" || value.trim().length === 0) {
    reject("INVALID_REQUEST");
  }
  return value.trim();
}

function requiredPosition(value: unknown) {
  if (value !== "PRESIDING" && value !== "SCORING") {
    reject("INVALID_REQUEST");
  }
  return value;
}

function databaseErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
}

function isConcurrentAssignmentError(error: unknown) {
  return [
    "P2002",
    "P2034",
    "SQLITE_BUSY",
    "SQLITE_BUSY_SNAPSHOT",
  ].includes(databaseErrorCode(error));
}

function jsonResponse(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Origin, Sec-Fetch-Site",
    },
  });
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
    return jsonResponse({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof AuthenticationHttpError) {
    return jsonResponse(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  if (error instanceof AssignmentManagementError) {
    const statuses: Record<AssignmentManagementErrorCode, number> = {
      INVALID_REQUEST: 400,
      RESOURCE_NOT_FOUND: 404,
      ASSIGNMENT_CONFLICT: 409,
      JUDGE_UNAVAILABLE: 409,
      JUDGE_TEAM_CONFLICT: 409,
    };
    return jsonResponse({ error: error.code }, statuses[error.code]);
  }
  if (isConcurrentAssignmentError(error)) {
    return jsonResponse({ error: "ASSIGNMENT_CONFLICT" }, 409);
  }
  return jsonResponse({ error: "SERVICE_UNAVAILABLE" }, 503);
}

export function createJudgeAssignmentManagementHandlers(
  dependencies: Dependencies
) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function listAssignments(request: Request) {
    try {
      const actor = await dependencies.authenticateRead(request, operationNow());
      const tournamentId = requiredString(
        new URL(request.url).searchParams.get("tournamentId")
      );
      const assignments = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        const rows = await tx.judgeAssignment.findMany({
          where: { pairing: { tournamentId } },
          select: {
            id: true,
            status: true,
            position: true,
            judgeId: true,
            pairingId: true,
            judge: { select: { name: true, tournamentId: true } },
            pairing: {
              select: { roundNumber: true, room: true, tournamentId: true },
            },
          },
          orderBy: [
            { pairing: { roundNumber: "asc" } },
            { pairingId: "asc" },
            { judgeId: "asc" },
          ],
        });
        if (
          rows.some(
            (row) =>
              row.judge.tournamentId !== tournamentId ||
              row.pairing.tournamentId !== tournamentId
          )
        ) {
          throw new AuthorizationError("AUTHORIZATION_CONFLICT");
        }
        return rows.map((row) => ({
          id: row.id,
          judgeId: row.judgeId,
          judgeName: row.judge.name,
          pairingId: row.pairingId,
          roundNumber: row.pairing.roundNumber,
          room: row.pairing.room,
          status: row.status,
          position: row.position,
        }));
      });
      return jsonResponse(assignments, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function createAssignment(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 32 * 1024);
      const judgeId = requiredString(input.judgeId);
      const pairingId = requiredString(input.pairingId);
      const position = requiredPosition(input.position);
      const assignment = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
        const policy = createAuthorizationPolicyService({ database: tx });
        const authorized = await policy.requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "PAIRING", id: pairingId },
        });
        const [judge, pairing] = await Promise.all([
          tx.judge.findUnique({
            where: { id: judgeId },
            select: {
              id: true,
              tournamentId: true,
              preferences: true,
              conflicts: { select: { teamId: true } },
              tournamentIdentity: {
                select: {
                  tournamentId: true,
                  type: true,
                  claimedByUserId: true,
                  claimedByUser: {
                    select: {
                      status: true,
                      memberships: {
                        where: { tournamentId: authorized.tournamentId },
                        select: {
                          roleGrants: { select: { role: true } },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
          tx.pairing.findUnique({
            where: { id: pairingId },
            select: {
              id: true,
              tournamentId: true,
              roundNumber: true,
              isChampionship: true,
              prosecutionId: true,
              defenseId: true,
            },
          }),
        ]);
        const identity = judge?.tournamentIdentity;
        if (
          !judge ||
          !pairing ||
          judge.tournamentId !== authorized.tournamentId ||
          pairing.tournamentId !== authorized.tournamentId
        ) {
          reject("RESOURCE_NOT_FOUND");
        }
        if (
          !identity?.claimedByUserId ||
          identity.tournamentId !== authorized.tournamentId ||
          identity.type !== "JUDGE" ||
          identity.claimedByUser?.status !== "ACTIVE" ||
          identity.claimedByUser.memberships.length !== 1 ||
          !identity.claimedByUser.memberships[0].roleGrants.some(
            ({ role }) => role === "JUDGE"
          )
        ) {
          reject("ASSIGNMENT_CONFLICT");
        }
        // Tournament-scoped availability (round and position) is enforced
        // here, not only in the Pairings selector.
        if (
          !judgeAvailableFor(
            parseJudgeAvailability(judge.preferences),
            pairing,
            position
          )
        ) {
          reject("JUDGE_UNAVAILABLE");
        }
        // Hard-block assigning a Judge who declared a conflict with either team.
        if (
          judgeHasTeamConflict(
            judge.conflicts.flatMap(({ teamId }) => (teamId ? [teamId] : [])),
            pairing
          )
        ) {
          reject("JUDGE_TEAM_CONFLICT");
        }
        const existing = await tx.judgeAssignment.findFirst({
          where: {
            OR: [
              { pairingId, judgeId },
              {
                pairingId,
                position,
                status: { in: [...authoritativeJudgeAssignmentStatuses] },
              },
              {
                judgeId,
                status: {
                  in: ["assigned", "submitted", "membership_revoked"],
                },
                pairing: {
                  tournamentId: authorized.tournamentId,
                  roundNumber: pairing.roundNumber,
                  // A final and a preliminary round can share a number.
                  isChampionship: pairing.isChampionship,
                },
              },
            ],
          },
          select: { id: true },
        });
        if (existing) reject("ASSIGNMENT_CONFLICT");
        return tx.judgeAssignment.create({
          data: { judgeId, pairingId, position },
          select: {
            id: true,
            judgeId: true,
            pairingId: true,
            status: true,
            position: true,
            createdAt: true,
          },
        });
        }
      );
      return jsonResponse(assignment, 201);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function deleteAssignment(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 32 * 1024);
      const assignmentId = requiredString(input.assignmentId);
      await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
        await createAuthorizationPolicyService({
          database: tx,
        }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "JUDGE_ASSIGNMENT", id: assignmentId },
        });
        const assignment = await tx.judgeAssignment.findUnique({
          where: { id: assignmentId },
          select: { id: true, status: true, ballot: { select: { id: true } } },
        });
        if (!assignment) reject("RESOURCE_NOT_FOUND");
        if (
          !["assigned", "membership_revoked"].includes(assignment.status) ||
          assignment.ballot
        ) {
          reject("ASSIGNMENT_CONFLICT");
        }
        const deleted = await tx.judgeAssignment.deleteMany({
          where: { id: assignmentId },
        });
        if (deleted.count !== 1) reject("ASSIGNMENT_CONFLICT");
        }
      );
      return jsonResponse({ deleted: true }, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function reactivateAssignment(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 32 * 1024);
      const assignmentId = requiredString(input.assignmentId);
      await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
        const authorized = await createAuthorizationPolicyService({
          database: tx,
        }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "JUDGE_ASSIGNMENT", id: assignmentId },
        });
        const assignment = await tx.judgeAssignment.findUnique({
          where: { id: assignmentId },
          select: {
            id: true,
            judgeId: true,
            pairingId: true,
            position: true,
            status: true,
            ballot: { select: { lifecycleStatus: true } },
            pairing: {
              select: {
                tournamentId: true,
                roundNumber: true,
                isChampionship: true,
                prosecutionId: true,
                defenseId: true,
              },
            },
            judge: {
              select: {
                tournamentId: true,
                preferences: true,
                conflicts: { select: { teamId: true } },
                tournamentIdentity: {
                  select: {
                    tournamentId: true,
                    type: true,
                    claimedByUserId: true,
                    claimedByUser: {
                      select: {
                        status: true,
                        memberships: {
                          where: { tournamentId: authorized.tournamentId },
                          select: {
                            roleGrants: { select: { role: true } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        });
        const identity = assignment?.judge.tournamentIdentity;
        if (
          !assignment ||
          assignment.pairing.tournamentId !== authorized.tournamentId ||
          assignment.judge.tournamentId !== authorized.tournamentId ||
          identity?.tournamentId !== authorized.tournamentId ||
          identity.type !== "JUDGE"
        ) {
          reject("RESOURCE_NOT_FOUND");
        }
        if (
          assignment.status !== "membership_revoked" ||
          !assignment.position ||
          !identity.claimedByUserId ||
          identity.claimedByUser?.status !== "ACTIVE" ||
          identity.claimedByUser.memberships.length !== 1 ||
          !identity.claimedByUser.memberships[0].roleGrants.some(
            ({ role }) => role === "JUDGE"
          ) ||
          assignment.ballot?.lifecycleStatus === "SUBMITTED"
        ) {
          reject("ASSIGNMENT_CONFLICT");
        }
        if (
          !judgeAvailableFor(
            parseJudgeAvailability(assignment.judge.preferences),
            assignment.pairing,
            assignment.position
          )
        ) {
          reject("JUDGE_UNAVAILABLE");
        }
        if (
          judgeHasTeamConflict(
            assignment.judge.conflicts.flatMap(({ teamId }) =>
              teamId ? [teamId] : []
            ),
            assignment.pairing
          )
        ) {
          reject("JUDGE_TEAM_CONFLICT");
        }
        const supersedingAssignment = await tx.judgeAssignment.findFirst({
          where: {
            id: { not: assignment.id },
            status: {
              in: ["assigned", "submitted", "membership_revoked"],
            },
            OR: [
              {
                pairingId: assignment.pairingId,
                position: assignment.position,
              },
              {
                judgeId: assignment.judgeId,
                pairing: {
                  tournamentId: authorized.tournamentId,
                  roundNumber: assignment.pairing.roundNumber,
                  isChampionship: assignment.pairing.isChampionship,
                },
              },
            ],
          },
          select: { id: true },
        });
        if (supersedingAssignment) reject("ASSIGNMENT_CONFLICT");
        const updated = await tx.judgeAssignment.updateMany({
          where: { id: assignment.id, status: "membership_revoked" },
          data: { status: "assigned" },
        });
        if (updated.count !== 1) reject("ASSIGNMENT_CONFLICT");
        }
      );
      return jsonResponse({ reactivated: true }, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    listAssignments,
    createAssignment,
    deleteAssignment,
    reactivateAssignment,
  };
}
