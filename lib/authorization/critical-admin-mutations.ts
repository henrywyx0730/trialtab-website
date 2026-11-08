import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";

import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import {
  BallotLifecycleError,
  createBallotLifecycleService,
  type BallotAwardInput,
  type BallotScoreInput,
} from "@/lib/ballots/ballot-lifecycle";

import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "@/lib/database/serializable-transaction";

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

type MutationErrorCode =
  | "INVALID_REQUEST"
  | "RESOURCE_NOT_FOUND"
  | "MUTATION_CONFLICT"
  | "CONCURRENT_MODIFICATION"
  | "CHAMPIONSHIP_CONFLICT";

class CriticalAdminMutationError extends Error {
  constructor(readonly code: MutationErrorCode) {
    super(code);
    this.name = "CriticalAdminMutationError";
  }
}

function reject(code: MutationErrorCode): never {
  throw new CriticalAdminMutationError(code);
}

function response(body: Record<string, unknown>, status: number) {
  return authenticationJsonResponse(body, status);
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
    return response({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof AuthenticationHttpError) {
    return response(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  if (error instanceof CriticalAdminMutationError) {
    const statuses: Record<MutationErrorCode, number> = {
      INVALID_REQUEST: 400,
      RESOURCE_NOT_FOUND: 404,
      MUTATION_CONFLICT: 409,
      CONCURRENT_MODIFICATION: 409,
      CHAMPIONSHIP_CONFLICT: 409,
    };
    return response({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof BallotLifecycleError) {
    const statuses: Record<BallotLifecycleError["code"], number> = {
      INVALID_INPUT: 400,
      INVALID_SCORING: 400,
      REASON_REQUIRED: 400,
      BALLOT_NOT_FOUND: 404,
      FORBIDDEN: 403,
      INVALID_TRANSITION: 409,
      CONCURRENT_MODIFICATION: 409,
      COMMITTED_HISTORY: 409,
      SERVICE_UNAVAILABLE: 503,
    };
    return response({ error: error.code }, statuses[error.code]);
  }
  return response({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function requiredString(value: unknown) {
  if (typeof value !== "string" || value.length === 0) {
    reject("INVALID_REQUEST");
  }
  return value;
}

function readOptionalString(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function requiredTeamNumber(value: unknown) {
  const text =
    typeof value === "string"
      ? value.trim()
      : typeof value === "number" && Number.isSafeInteger(value)
        ? String(value)
        : "";
  if (!text) reject("INVALID_REQUEST");
  return text;
}

function readUntrimmedOptionalString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readCourtroomAllLossPenalty(body: Record<string, unknown>) {
  if ("allLossPenalty" in body) return Boolean(body.allLossPenalty);
  return Boolean(
    body.prosecutionAllLossPenalty || body.defenseAllLossPenalty
  );
}

function hasCourtroomAllLossPenalty(body: Record<string, unknown>) {
  return (
    "allLossPenalty" in body ||
    "prosecutionAllLossPenalty" in body ||
    "defenseAllLossPenalty" in body
  );
}

function sameMatchup(
  pairing: { prosecutionId: string; defenseId: string },
  prosecutionId: string,
  defenseId: string
) {
  return (
    (pairing.prosecutionId === prosecutionId &&
      pairing.defenseId === defenseId) ||
    (pairing.prosecutionId === defenseId &&
      pairing.defenseId === prosecutionId)
  );
}

async function requireTeamsInTournament(
  database: Prisma.TransactionClient,
  tournamentId: string,
  teamIds: string[]
) {
  const uniqueIds = [...new Set(teamIds)];
  const count = await database.team.count({
    where: {
      id: { in: uniqueIds },
      tournamentId,
    },
  });
  if (count !== uniqueIds.length) reject("RESOURCE_NOT_FOUND");
}

// Check-then-insert writes (team number, pairing conflicts, the single final)
// run Serializable with retry: under PostgreSQL's default Read Committed,
// concurrent requests could all pass the same check and all insert. A retry
// re-runs the checks; exhausted retries become a bounded 409.
async function serializableMutation<TResult>(
  database: PrismaClient,
  operation: (transaction: Prisma.TransactionClient) => Promise<TResult>
) {
  try {
    return await runSerializableTransactionWithRetry(database, operation);
  } catch (error) {
    if (isRetryableSerializableTransactionError(error)) {
      reject("CONCURRENT_MODIFICATION");
    }
    throw error;
  }
}

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);
  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }
  return a.localeCompare(b);
}

// A tournament has at most one final. If more than one exists, which result is
// shown would be arbitrary, so every championship operation fails closed.
async function requireSingleChampionship(
  database: Prisma.TransactionClient,
  tournamentId: string
) {
  const finals = await database.pairing.count({
    where: { tournamentId, isChampionship: true },
  });
  if (finals > 1) reject("CHAMPIONSHIP_CONFLICT");
}

async function loadChampionship(
  database: Prisma.TransactionClient,
  tournamentId: string
) {
  await requireSingleChampionship(database, tournamentId);
  const [teams, pairing] = await Promise.all([
    database.team.findMany({ where: { tournamentId } }),
    database.pairing.findFirst({
      where: { tournamentId, isChampionship: true },
      include: {
        ballots: {
          where: { submitted: true, lifecycleStatus: "SUBMITTED" },
          include: {
            scores: true,
            revisions: {
              select: { revisionNumber: true },
              orderBy: { revisionNumber: "desc" },
              take: 1,
            },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
  ]);
  return {
    teams: teams.sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber)),
    pairing: pairing
      ? {
          ...pairing,
          ballots: pairing.ballots.map(({ revisions, ...ballot }) => ({
            ...ballot,
            revisionNumber: revisions[0]?.revisionNumber ?? 0,
          })),
        }
      : null,
  };
}

export function createCriticalAdminMutationHandlers(
  dependencies: Dependencies
) {
  const ballotLifecycle = createBallotLifecycleService({
    database: dependencies.database,
  });
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function run(operation: () => Promise<Response>) {
    try {
      return await operation();
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function authenticated(request: Request) {
    return dependencies.authenticateMutation(request, operationNow());
  }

  async function body(request: Request, maximumBytes = 32 * 1024) {
    return readBoundedJsonObject(request, maximumBytes);
  }

  async function createTournament(request: Request) {
    return run(async () => {
      await authenticated(request);
      return response({ error: "FORBIDDEN" }, 403);
    });
  }

  async function createTeam(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const tournamentId = requiredString(input.tournamentId);
      const teamNumber = requiredTeamNumber(input.teamNumber);
      const team = await serializableMutation(dependencies.database, async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        // Team number identifies a team within its tournament (the Teams page
        // reports a conflict as a duplicate team number).
        const duplicate = await tx.team.findFirst({
          where: { tournamentId, teamNumber },
          select: { id: true },
        });
        if (duplicate) reject("MUTATION_CONFLICT");
        return tx.team.create({
          data: {
            tournamentId,
            teamNumber,
            name: readUntrimmedOptionalString(input.name),
          },
        });
      });
      return response(team, 200);
    });
  }

  async function updateTeam(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const id = requiredString(input.id);
      const name = String(input.name ?? "").trim();
      const team = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "TEAM", id },
        });
        return tx.team.update({
          where: { id },
          data: { name: name || null },
          include: { members: { orderBy: { name: "asc" } } },
        });
      });
      return response(team, 200);
    });
  }

  async function createTeamMember(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const teamId = requiredString(input.teamId);
      const name = requiredString(input.name);
      const member = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "TEAM", id: teamId },
        });
        return tx.teamMember.create({
          data: {
            teamId,
            name,
            preferredRole: readUntrimmedOptionalString(input.preferredRole),
            sidePreference: readUntrimmedOptionalString(input.sidePreference),
            characterName: readUntrimmedOptionalString(input.characterName),
            notes: readUntrimmedOptionalString(input.notes),
          },
        });
      });
      return response(member, 200);
    });
  }

  async function createPairing(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const tournamentId = requiredString(input.tournamentId);
      const prosecutionId = requiredString(input.prosecutionId);
      const defenseId = requiredString(input.defenseId);
      if (prosecutionId === defenseId) reject("INVALID_REQUEST");
      const roundNumber = input.roundNumber;
      if (
        typeof roundNumber !== "number" ||
        !Number.isSafeInteger(roundNumber) ||
        roundNumber < 1
      ) {
        reject("INVALID_REQUEST");
      }
      // Finals are created and changed only through the Championship workflow.
      if (input.isChampionship !== undefined && input.isChampionship !== false) {
        reject("INVALID_REQUEST");
      }
      const allLossPenalty = readCourtroomAllLossPenalty(input);
      const pairing = await serializableMutation(dependencies.database, async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        await requireTeamsInTournament(tx, tournamentId, [
          prosecutionId,
          defenseId,
        ]);

        const tournament = await tx.tournament.findUniqueOrThrow({
          where: { id: tournamentId },
          select: { rounds: true },
        });
        if (roundNumber > tournament.rounds) reject("INVALID_REQUEST");
        const existingPairings = await tx.pairing.findMany({
          where: { tournamentId, isChampionship: false },
          select: {
            roundNumber: true,
            prosecutionId: true,
            defenseId: true,
          },
        });
        const sameRoundConflict = existingPairings.some(
          (existing) =>
            existing.roundNumber === roundNumber &&
            [existing.prosecutionId, existing.defenseId].some((teamId) =>
              [prosecutionId, defenseId].includes(teamId)
            )
        );
        if (sameRoundConflict) reject("MUTATION_CONFLICT");
        // Teams meet at most once in preliminary rounds, whichever round is
        // entered first.
        if (
          existingPairings.some((existing) =>
            sameMatchup(existing, prosecutionId, defenseId)
          )
        ) {
          reject("MUTATION_CONFLICT");
        }

        return tx.pairing.create({
          data: {
            tournamentId,
            roundNumber,
            prosecutionId,
            defenseId,
            room: readUntrimmedOptionalString(input.room),
            prosecutionAllLossPenalty: allLossPenalty,
            defenseAllLossPenalty: allLossPenalty,
            isChampionship: false,
            presidingJudgeName: readOptionalString(input.presidingJudgeName),
            scoringJudgeNames: readOptionalString(input.scoringJudgeNames),
          },
        });
      });
      return response(pairing, 200);
    });
  }

  async function updatePairing(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const id = requiredString(input.id);
      const allLossPenalty = readCourtroomAllLossPenalty(input);
      const data: Record<string, boolean | string | null> = {};
      if (hasCourtroomAllLossPenalty(input)) {
        data.prosecutionAllLossPenalty = allLossPenalty;
        data.defenseAllLossPenalty = allLossPenalty;
      }
      if ("room" in input) data.room = readOptionalString(input.room);
      if ("presidingJudgeName" in input) {
        data.presidingJudgeName = readOptionalString(input.presidingJudgeName);
      }
      if ("scoringJudgeNames" in input) {
        data.scoringJudgeNames = readOptionalString(input.scoringJudgeNames);
      }
      const pairing = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "PAIRING", id },
        });
        const existing = await tx.pairing.findUnique({
          where: { id },
          select: { isChampionship: true },
        });
        if (!existing) reject("RESOURCE_NOT_FOUND");
        if (existing.isChampionship) reject("MUTATION_CONFLICT");
        return tx.pairing.update({ where: { id }, data });
      });
      return response(pairing, 200);
    });
  }

  async function deletePairing(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const id = requiredString(new URL(request.url).searchParams.get("id"));
      await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "PAIRING", id },
        });
        const pairing = await tx.pairing.findUnique({
          where: { id },
          include: {
            _count: {
              select: { ballots: true, judgeAssignments: true, roleAssignments: true },
            },
          },
        });
        if (!pairing) reject("RESOURCE_NOT_FOUND");
        if (
          pairing.isChampionship ||
          pairing._count.ballots > 0 ||
          pairing._count.judgeAssignments > 0 ||
          pairing._count.roleAssignments > 0
        ) {
          reject("MUTATION_CONFLICT");
        }
        await tx.pairing.delete({ where: { id } });
      });
      return response({ ok: true }, 200);
    });
  }

  async function createBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request, 256 * 1024);
      const pairingId = requiredString(input.pairingId);
      const judgeName = requiredString(input.judgeName);
      const result = await ballotLifecycle.createAdminPaperBallot({
        userId: actor.userId,
        pairingId,
        judgeName,
        scores: input.scores as BallotScoreInput[],
        awardNominations: (input.awardNominations ?? []) as BallotAwardInput[],
      });
      return response(
        { ...result.ballot, revisionNumber: result.revision.revisionNumber },
        200
      );
    });
  }

  async function updateBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request, 256 * 1024);
      const ballotId = requiredString(input.ballotId);
      const judgeName = requiredString(input.judgeName);
      const result = await ballotLifecycle.correctSubmittedBallotAsAdmin({
        userId: actor.userId,
        ballotId,
        expectedRevisionNumber: Number(input.expectedRevisionNumber),
        reason: String(input.reason ?? ""),
        judgeName,
        scores: input.scores as BallotScoreInput[],
        awardNominations: (input.awardNominations ?? []) as BallotAwardInput[],
      });
      return response(
        { ...result.ballot, revisionNumber: result.revision.revisionNumber },
        200
      );
    });
  }

  async function reopenBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const result = await ballotLifecycle.reopenSubmittedBallotAsAdmin({
        userId: actor.userId,
        ballotId: requiredString(input.ballotId),
        expectedRevisionNumber: Number(input.expectedRevisionNumber),
        reason: String(input.reason ?? ""),
      });
      return response(
        { ...result.ballot, revisionNumber: result.revision.revisionNumber },
        200
      );
    });
  }

  async function deleteBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const ballotId = requiredString(new URL(request.url).searchParams.get("id"));
      await ballotLifecycle.deleteBallotAsAdmin({
        userId: actor.userId,
        ballotId,
      });
      return response({ ok: true }, 200);
    });
  }

  async function saveChampionship(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const tournamentId = requiredString(input.tournamentId);
      const prosecutionId = requiredString(input.prosecutionId);
      const defenseId = requiredString(input.defenseId);
      if (prosecutionId === defenseId) reject("INVALID_REQUEST");
      // Two concurrent saves must not both create a final.
      const result = await serializableMutation(
        dependencies.database,
        async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        await requireTeamsInTournament(tx, tournamentId, [
          prosecutionId,
          defenseId,
        ]);
        await requireSingleChampionship(tx, tournamentId);
        const existing = await tx.pairing.findFirst({
          where: { tournamentId, isChampionship: true },
          include: { ballots: { select: { id: true } } },
        });
        if (existing) {
          const teamsChanged =
            existing.prosecutionId !== prosecutionId ||
            existing.defenseId !== defenseId;
          if (teamsChanged && existing.ballots.length > 0) {
            reject("MUTATION_CONFLICT");
          }
          await tx.pairing.update({
            where: { id: existing.id },
            data: {
              prosecutionId,
              defenseId,
              room:
                readUntrimmedOptionalString(input.room) ?? "Championship",
              isChampionship: true,
              prosecutionAllLossPenalty: false,
              defenseAllLossPenalty: false,
            },
          });
        } else {
          await tx.pairing.create({
            data: {
              tournamentId,
              roundNumber: 5,
              prosecutionId,
              defenseId,
              room:
                readUntrimmedOptionalString(input.room) ?? "Championship",
              isChampionship: true,
              prosecutionAllLossPenalty: false,
              defenseAllLossPenalty: false,
            },
          });
        }
        return loadChampionship(tx, tournamentId);
        }
      );
      return response(result, 200);
    });
  }

  async function saveChampionshipBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request, 256 * 1024);
      const pairingId = requiredString(input.pairingId);
      const judgeName = requiredString(input.judgeName);
      const pairing = await dependencies.database.pairing.findUnique({
        where: { id: pairingId },
        select: { id: true, tournamentId: true, isChampionship: true },
      });
      if (!pairing || !pairing.isChampionship) reject("RESOURCE_NOT_FOUND");
      await requireSingleChampionship(dependencies.database, pairing.tournamentId);
      if (input.ballotId) {
        const ballotId = requiredString(input.ballotId);
        const ballot = await dependencies.database.ballot.findUnique({
          where: { id: ballotId },
          select: { pairingId: true },
        });
        if (!ballot || ballot.pairingId !== pairingId) {
          reject("RESOURCE_NOT_FOUND");
        }
        await ballotLifecycle.correctSubmittedBallotAsAdmin({
          userId: actor.userId,
          ballotId,
          expectedRevisionNumber: Number(input.expectedRevisionNumber),
          reason: String(input.reason ?? ""),
          judgeName,
          scores: input.scores as BallotScoreInput[],
          awardNominations: [],
        });
      } else {
        await ballotLifecycle.createAdminPaperBallot({
          userId: actor.userId,
          pairingId,
          judgeName,
          scores: input.scores as BallotScoreInput[],
          awardNominations: [],
        });
      }
      const result = await dependencies.database.$transaction((tx) =>
        loadChampionship(tx, pairing.tournamentId)
      );
      return response(result, 200);
    });
  }

  async function deleteChampionshipBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const ballotId = requiredString(
        new URL(request.url).searchParams.get("ballotId")
      );
      const deleted = await ballotLifecycle.deleteBallotAsAdmin({
        userId: actor.userId,
        ballotId,
      });
      const result = await dependencies.database.$transaction((tx) =>
        loadChampionship(tx, deleted.tournamentId)
      );
      return response(result, 200);
    });
  }

  return {
    createTournament,
    createTeam,
    updateTeam,
    createTeamMember,
    createPairing,
    updatePairing,
    deletePairing,
    createBallot,
    updateBallot,
    reopenBallot,
    deleteBallot,
    saveChampionship,
    saveChampionshipBallot,
    deleteChampionshipBallot,
  };
}
