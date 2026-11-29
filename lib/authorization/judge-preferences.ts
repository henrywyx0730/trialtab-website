import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import {
  AuthenticationHttpError,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import {
  JUDGE_AVAILABILITY_POSITIONS,
  judgeAvailabilityToWire,
  normalizeJudgeAvailabilityRestriction,
  parseJudgeAvailability,
  serializeJudgeAvailability,
  UNRESTRICTED_JUDGE_AVAILABILITY,
  type JudgeAvailability,
  type JudgeAvailabilityPosition,
} from "@/lib/judges/judge-availability";
import {
  findConflictingExistingAssignment,
  JUDGE_CONFLICT_MAX_TEAMS,
  normalizeConflictNote,
  parseJudgeConflictDeclaration,
  resolveEffectiveConflictDeclaration,
  serializeJudgeConflictDeclaration,
  type ExistingJudgeAssignmentConstraint,
} from "@/lib/judges/judge-conflicts";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";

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

type JudgePreferencesErrorCode =
  | "INVALID_REQUEST"
  | "EXISTING_ASSIGNMENT_UNAVAILABLE"
  | "EXISTING_ASSIGNMENT_TEAM_CONFLICT";

class JudgePreferencesError extends Error {
  constructor(
    readonly code: JudgePreferencesErrorCode,
    readonly detail?: string
  ) {
    super(code);
    this.name = "JudgePreferencesError";
  }
}

function reject(code: JudgePreferencesErrorCode, detail?: string): never {
  throw new JudgePreferencesError(code, detail);
}

const privateHeaders = {
  "Cache-Control": "private, no-store",
  Vary: "Origin, Sec-Fetch-Site",
};

function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
}

function databaseErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
}

function isConcurrentWriteError(error: unknown) {
  return [
    "P2002",
    "P2034",
    "SQLITE_BUSY",
    "SQLITE_BUSY_SNAPSHOT",
  ].includes(databaseErrorCode(error));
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
    return privateJson({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof AuthenticationHttpError) {
    return privateJson(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  if (error instanceof JudgePreferencesError) {
    const status = error.code === "INVALID_REQUEST" ? 400 : 409;
    return privateJson(
      { error: error.code, ...(error.detail ? { detail: error.detail } : {}) },
      status
    );
  }
  if (isConcurrentWriteError(error)) {
    return privateJson({ error: "CONCURRENT_MODIFICATION" }, 409);
  }
  return privateJson({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function requiredTournamentId(value: unknown) {
  if (typeof value !== "string" || value.trim().length === 0) {
    reject("INVALID_REQUEST");
  }
  return value.trim();
}

function compareTeamNumbers(left: string, right: string) {
  const numLeft = Number(left);
  const numRight = Number(right);
  if (Number.isFinite(numLeft) && Number.isFinite(numRight)) {
    return numLeft - numRight;
  }
  return left.localeCompare(right, "en-US", { numeric: true });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const blockingAssignmentStatuses = [
  "assigned",
  "submitted",
  "membership_revoked",
] as const;

async function loadJudgePreferencesPayload(
  tx: Prisma.TransactionClient,
  tournamentId: string,
  judgeId: string
) {
  const [tournament, judge, teams, assignments] = await Promise.all([
    tx.tournament.findUnique({
      where: { id: tournamentId },
      select: { id: true, name: true, rounds: true, format: true },
    }),
    tx.judge.findUnique({
      where: { id: judgeId },
      select: {
        id: true,
        tournamentId: true,
        preferences: true,
        notes: true,
        conflicts: {
          select: { teamId: true, note: true },
          orderBy: [{ teamId: "asc" }, { id: "asc" }],
        },
      },
    }),
    tx.team.findMany({
      where: { tournamentId },
      select: { id: true, teamNumber: true, name: true },
    }),
    tx.judgeAssignment.findMany({
      where: {
        judgeId,
        status: { in: [...blockingAssignmentStatuses] },
        pairing: { tournamentId },
      },
      select: {
        position: true,
        pairing: {
          select: {
            roundNumber: true,
            isChampionship: true,
            prosecutionId: true,
            defenseId: true,
          },
        },
      },
    }),
  ]);

  if (!tournament || !judge || judge.tournamentId !== tournamentId) {
    throw new AuthorizationError("AUTHORIZATION_CONFLICT");
  }

  const sortedTeams = [...teams].sort((a, b) =>
    compareTeamNumbers(a.teamNumber, b.teamNumber)
  );
  const teamIds = new Set(sortedTeams.map((team) => team.id));

  const validConflicts: { teamId: string; note: string | null }[] = [];
  const seenConflictTeams = new Set<string>();
  for (const conflict of judge.conflicts) {
    if (!conflict.teamId || !teamIds.has(conflict.teamId)) continue;
    if (seenConflictTeams.has(conflict.teamId)) continue;
    seenConflictTeams.add(conflict.teamId);
    validConflicts.push({
      teamId: conflict.teamId,
      note: conflict.note ?? null,
    });
  }

  const rawDeclaration = parseJudgeConflictDeclaration(judge.notes);
  const conflictDeclaration = resolveEffectiveConflictDeclaration(
    rawDeclaration,
    validConflicts.length
  );

  const assignedRounds = new Set<number>();
  let assignedChampionship = false;
  const assignedPositions = new Set<JudgeAvailabilityPosition>();
  const assignedTeamIds = new Set<string>();

  for (const assignment of assignments) {
    if (assignment.pairing.isChampionship) {
      assignedChampionship = true;
    } else {
      assignedRounds.add(assignment.pairing.roundNumber);
    }
    if (
      assignment.position === "PRESIDING" ||
      assignment.position === "SCORING"
    ) {
      assignedPositions.add(assignment.position);
    }
    if (teamIds.has(assignment.pairing.prosecutionId)) {
      assignedTeamIds.add(assignment.pairing.prosecutionId);
    }
    if (teamIds.has(assignment.pairing.defenseId)) {
      assignedTeamIds.add(assignment.pairing.defenseId);
    }
  }

  return {
    tournament,
    availability: judgeAvailabilityToWire(
      parseJudgeAvailability(judge.preferences)
    ),
    conflictDeclaration: {
      status: conflictDeclaration.status,
      updatedAt: conflictDeclaration.updatedAt,
    },
    conflicts: validConflicts,
    teams: sortedTeams,
    assignedConstraints: {
      rounds: [...assignedRounds].sort((a, b) => a - b),
      championship: assignedChampionship,
      positions: JUDGE_AVAILABILITY_POSITIONS.filter((position) =>
        assignedPositions.has(position)
      ),
      teamIds: [...assignedTeamIds],
    },
  };
}

function parseAvailabilityInput(
  raw: unknown,
  tournamentRounds: number
): JudgeAvailability {
  if (!isPlainObject(raw)) reject("INVALID_REQUEST");
  if (typeof raw.allAvailable !== "boolean") reject("INVALID_REQUEST");
  if (raw.allAvailable) {
    return UNRESTRICTED_JUDGE_AVAILABILITY;
  }
  const normalized = normalizeJudgeAvailabilityRestriction({
    rounds: raw.rounds,
    positions: raw.positions,
    championship: raw.championship,
  });
  if (!normalized) {
    reject(
      "INVALID_REQUEST",
      "Select at least one preliminary round and at least one judging position."
    );
  }
  if (normalized.rounds.some((round) => round > tournamentRounds)) {
    reject("INVALID_REQUEST");
  }
  const coversAllPreliminaryRounds =
    normalized.rounds.length === tournamentRounds &&
    normalized.rounds.every((round, index) => round === index + 1);
  if (
    coversAllPreliminaryRounds &&
    normalized.positions.length === JUDGE_AVAILABILITY_POSITIONS.length &&
    normalized.championship
  ) {
    return UNRESTRICTED_JUDGE_AVAILABILITY;
  }
  return normalized;
}

function parseConflictsInput(
  noConflicts: unknown,
  rawConflicts: unknown,
  validTeamIds: ReadonlySet<string>
): readonly Readonly<{ teamId: string; note: string | null }>[] {
  if (typeof noConflicts !== "boolean") reject("INVALID_REQUEST");
  if (!Array.isArray(rawConflicts)) reject("INVALID_REQUEST");
  if (noConflicts) {
    if (rawConflicts.length > 0) reject("INVALID_REQUEST");
    return [];
  }
  if (
    rawConflicts.length === 0 ||
    rawConflicts.length > JUDGE_CONFLICT_MAX_TEAMS
  ) {
    reject(
      "INVALID_REQUEST",
      'Select at least one conflicted team, or choose "No conflicts".'
    );
  }
  const seen = new Set<string>();
  const parsed: { teamId: string; note: string | null }[] = [];
  for (const item of rawConflicts) {
    if (!isPlainObject(item) || typeof item.teamId !== "string") {
      reject("INVALID_REQUEST");
    }
    const teamId = item.teamId.trim();
    if (!teamId || !validTeamIds.has(teamId) || seen.has(teamId)) {
      reject("INVALID_REQUEST");
    }
    const note = normalizeConflictNote(item.note);
    if (note === "INVALID") {
      reject("INVALID_REQUEST");
    }
    seen.add(teamId);
    parsed.push({ teamId, note });
  }
  return parsed;
}

export function createJudgePreferencesHandlers(dependencies: Dependencies) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function readPreferences(request: Request) {
    try {
      const actor = await dependencies.authenticateRead(
        request,
        operationNow()
      );
      const tournamentId = requiredTournamentId(
        new URL(request.url).searchParams.get("tournamentId")
      );
      const payload = await dependencies.database.$transaction(async (tx) => {
        const judge = await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentJudge({
          userId: actor.userId,
          tournamentId,
        });
        return loadJudgePreferencesPayload(tx, tournamentId, judge.judgeId);
      });
      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function updatePreferences(request: Request) {
    try {
      const now = operationNow();
      const actor = await dependencies.authenticateMutation(request, now);
      const input = await readBoundedJsonObject(request, 64 * 1024);
      const tournamentId = requiredTournamentId(input.tournamentId);

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          const authorizedJudge = await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentJudge({
            userId: actor.userId,
            tournamentId,
          });

          const [tournament, teams, activeAssignments] = await Promise.all([
            tx.tournament.findUnique({
              where: { id: tournamentId },
              select: { id: true, rounds: true },
            }),
            tx.team.findMany({
              where: { tournamentId },
              select: { id: true, teamNumber: true },
            }),
            tx.judgeAssignment.findMany({
              where: {
                judgeId: authorizedJudge.judgeId,
                status: { in: [...blockingAssignmentStatuses] },
                pairing: { tournamentId },
              },
              select: {
                position: true,
                pairing: {
                  select: {
                    roundNumber: true,
                    isChampionship: true,
                    prosecutionId: true,
                    defenseId: true,
                  },
                },
              },
            }),
          ]);

          if (!tournament) {
            throw new AuthorizationError("AUTHORIZATION_CONFLICT");
          }

          const teamMap = new Map(
            teams.map((team) => [team.id, team.teamNumber])
          );
          const nextAvailability = parseAvailabilityInput(
            input.availability,
            tournament.rounds
          );
          const nextConflicts = parseConflictsInput(
            input.noConflicts,
            input.conflicts,
            new Set(teamMap.keys())
          );

          const constraints: ExistingJudgeAssignmentConstraint[] =
            activeAssignments.map((assignment) => ({
              roundNumber: assignment.pairing.roundNumber,
              isChampionship: assignment.pairing.isChampionship,
              position:
                assignment.position === "PRESIDING" ||
                assignment.position === "SCORING"
                  ? assignment.position
                  : null,
              prosecutionId: assignment.pairing.prosecutionId,
              defenseId: assignment.pairing.defenseId,
            }));

          const compatibility = findConflictingExistingAssignment(
            nextAvailability,
            new Set(nextConflicts.map((item) => item.teamId)),
            constraints
          );
          if (compatibility.kind === "UNAVAILABLE") {
            const roundLabel = compatibility.isChampionship
              ? "Championship"
              : `Round ${compatibility.roundNumber}`;
            const positionLabel =
              compatibility.position === "PRESIDING" ? "Presiding" : "Scoring";
            reject(
              "EXISTING_ASSIGNMENT_UNAVAILABLE",
              `You are already assigned to ${roundLabel} (${positionLabel}). Contact the Tab Room administrator to change availability for an assigned round.`
            );
          }
          if (compatibility.kind === "TEAM_CONFLICT") {
            const teamNumber =
              teamMap.get(compatibility.teamId) ?? "this team";
            const roundLabel = compatibility.isChampionship
              ? "Championship"
              : `Round ${compatibility.roundNumber}`;
            reject(
              "EXISTING_ASSIGNMENT_TEAM_CONFLICT",
              `You are already assigned to ${roundLabel} with Team ${teamNumber}. Contact the Tab Room administrator immediately to resolve this conflict.`
            );
          }

          const serializedPreferences =
            nextAvailability.kind === "RESTRICTED"
              ? serializeJudgeAvailability(nextAvailability)
              : null;
          const serializedNotes = serializeJudgeConflictDeclaration({
            status:
              nextConflicts.length === 0 ? "NO_CONFLICTS" : "HAS_CONFLICTS",
            updatedAt: now.toISOString(),
          });

          await tx.judge.update({
            where: { id: authorizedJudge.judgeId },
            data: {
              preferences: serializedPreferences,
              notes: serializedNotes,
            },
          });

          await tx.judgeConflict.deleteMany({
            where: { judgeId: authorizedJudge.judgeId },
          });
          if (nextConflicts.length > 0) {
            await tx.judgeConflict.createMany({
              data: nextConflicts.map((item) => ({
                judgeId: authorizedJudge.judgeId,
                teamId: item.teamId,
                note: item.note,
              })),
            });
          }

          return loadJudgePreferencesPayload(
            tx,
            tournamentId,
            authorizedJudge.judgeId
          );
        }
      );
      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    readPreferences,
    updatePreferences,
  };
}
