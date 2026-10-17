import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";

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

type IncomingScore = {
  side: "P" | "D";
  category: string;
  slot: number | null;
  value: number;
  comment?: string | null;
};

type IncomingAward = {
  category: "attorney" | "witness";
  side: "P" | "D";
  rank: number;
  studentName: string;
};

type MutationErrorCode =
  | "INVALID_REQUEST"
  | "RESOURCE_NOT_FOUND"
  | "MUTATION_CONFLICT";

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

function calculateTotal(scores: IncomingScore[], side: "P" | "D") {
  return scores
    .filter((score) => score.side === side)
    .reduce((sum, score) => sum + Number(score.value ?? 0), 0);
}

function rankPoints(rank: number) {
  if (rank === 1) return 4;
  if (rank === 2) return 3;
  if (rank === 3) return 2;
  if (rank === 4) return 1;
  return 0;
}

function normalizeScores(raw: unknown[]): IncomingScore[] {
  return raw.map((value) => {
    const score = value as IncomingScore;
    return {
      side: score.side,
      category: score.category,
      slot: score.slot ?? null,
      value: Number(score.value ?? 0),
      comment: score.comment || null,
    };
  });
}

function normalizeAwards(raw: unknown): IncomingAward[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((value) => {
      const award = value as IncomingAward;
      return {
        category: award.category,
        side: award.side,
        rank: Number(award.rank),
        studentName: String(award.studentName || "").trim(),
      };
    })
    .filter(
      (award) =>
        award.studentName &&
        ["attorney", "witness"].includes(award.category) &&
        ["P", "D"].includes(award.side) &&
        award.rank >= 1 &&
        award.rank <= 4
    );
}

function ballotFacts(
  pairing: { prosecutionId: string; defenseId: string },
  scores: IncomingScore[]
) {
  const prosecutionTotal = calculateTotal(scores, "P");
  const defenseTotal = calculateTotal(scores, "D");
  const margin = Math.abs(prosecutionTotal - defenseTotal);
  const winnerSide: "P" | "D" | null =
    prosecutionTotal > defenseTotal
      ? "P"
      : defenseTotal > prosecutionTotal
        ? "D"
        : null;
  return {
    prosecutionTotal,
    defenseTotal,
    margin,
    winnerSide,
    winnerTeamId:
      winnerSide === "P"
        ? pairing.prosecutionId
        : winnerSide === "D"
          ? pairing.defenseId
          : null,
  };
}

function scoreCreates(scores: IncomingScore[], comments: boolean) {
  return scores.map((score) => ({
    side: score.side,
    category: score.category,
    slot: score.slot,
    value: score.value,
    comment: comments ? score.comment || null : null,
  }));
}

function awardCreates(
  awards: IncomingAward[],
  pairing: { prosecutionId: string; defenseId: string },
  winnerSide: "P" | "D" | null
) {
  return awards.map((award) => ({
    teamId:
      award.side === "P" ? pairing.prosecutionId : pairing.defenseId,
    studentName: award.studentName,
    category: award.category,
    side: award.side,
    rank: award.rank,
    points: rankPoints(award.rank) + (winnerSide === award.side ? 1 : 0),
  }));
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

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);
  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }
  return a.localeCompare(b);
}

async function loadChampionship(
  database: Prisma.TransactionClient,
  tournamentId: string
) {
  const [teams, pairing] = await Promise.all([
    database.team.findMany({ where: { tournamentId } }),
    database.pairing.findFirst({
      where: { tournamentId, isChampionship: true },
      include: {
        ballots: {
          include: { scores: true },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
  ]);
  return {
    teams: teams.sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber)),
    pairing,
  };
}

export function createCriticalAdminMutationHandlers(
  dependencies: Dependencies
) {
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
      const teamNumber = requiredString(String(input.teamNumber ?? ""));
      const team = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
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
      if (!input.roundNumber || prosecutionId === defenseId) {
        reject("INVALID_REQUEST");
      }
      const roundNumber = Number(input.roundNumber);
      const isChampionship = Boolean(input.isChampionship);
      const allLossPenalty = readCourtroomAllLossPenalty(input);
      const pairing = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        await requireTeamsInTournament(tx, tournamentId, [
          prosecutionId,
          defenseId,
        ]);

        if (!isChampionship) {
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
          if (
            existingPairings.some(
              (existing) =>
                existing.roundNumber < roundNumber &&
                sameMatchup(existing, prosecutionId, defenseId)
            )
          ) {
            reject("MUTATION_CONFLICT");
          }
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
            isChampionship,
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
          include: { _count: { select: { ballots: true } } },
        });
        if (!pairing) reject("RESOURCE_NOT_FOUND");
        if (pairing.isChampionship || pairing._count.ballots > 0) {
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
      if (!Array.isArray(input.scores)) reject("INVALID_REQUEST");
      const scores = normalizeScores(input.scores);
      const awards = normalizeAwards(input.awardNominations);
      const ballot = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "PAIRING", id: pairingId },
        });
        const pairing = await tx.pairing.findUnique({ where: { id: pairingId } });
        if (!pairing) reject("RESOURCE_NOT_FOUND");
        const facts = ballotFacts(pairing, scores);
        return tx.ballot.create({
          data: {
            pairingId,
            judgeName,
            prosecutionTotal: facts.prosecutionTotal,
            defenseTotal: facts.defenseTotal,
            winnerTeamId: facts.winnerTeamId,
            margin: facts.margin,
            generalComments: null,
            provenance: "ADMIN_PAPER",
            lifecycleStatus: "SUBMITTED",
            submitted: true,
            scores: { createMany: { data: scoreCreates(scores, true) } },
            awardNominations:
              awards.length > 0
                ? {
                    createMany: {
                      data: awardCreates(
                        awards,
                        pairing,
                        facts.winnerSide
                      ),
                    },
                  }
                : undefined,
          },
          include: { scores: true, awardNominations: true },
        });
      });
      return response(ballot, 200);
    });
  }

  async function updateBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request, 256 * 1024);
      const ballotId = requiredString(input.ballotId);
      const judgeName = requiredString(input.judgeName);
      if (!Array.isArray(input.scores)) reject("INVALID_REQUEST");
      const scores = normalizeScores(input.scores);
      const awards = normalizeAwards(input.awardNominations);
      const ballot = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "BALLOT", id: ballotId },
        });
        const existing = await tx.ballot.findUnique({
          where: { id: ballotId },
          include: { pairing: true },
        });
        if (!existing) reject("RESOURCE_NOT_FOUND");
        const facts = ballotFacts(existing.pairing, scores);
        await tx.score.deleteMany({ where: { ballotId } });
        await tx.awardNomination.deleteMany({ where: { ballotId } });
        return tx.ballot.update({
          where: { id: ballotId },
          data: {
            judgeName,
            prosecutionTotal: facts.prosecutionTotal,
            defenseTotal: facts.defenseTotal,
            winnerTeamId: facts.winnerTeamId,
            margin: facts.margin,
            lifecycleStatus: "SUBMITTED",
            submitted: true,
            scores: { createMany: { data: scoreCreates(scores, true) } },
            awardNominations:
              awards.length > 0
                ? {
                    createMany: {
                      data: awardCreates(
                        awards,
                        existing.pairing,
                        facts.winnerSide
                      ),
                    },
                  }
                : undefined,
          },
          include: { scores: true, awardNominations: true },
        });
      });
      return response(ballot, 200);
    });
  }

  async function deleteBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const ballotId = requiredString(new URL(request.url).searchParams.get("id"));
      await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "BALLOT", id: ballotId },
        });
        await tx.score.deleteMany({ where: { ballotId } });
        await tx.awardNomination.deleteMany({ where: { ballotId } });
        await tx.ballot.delete({ where: { id: ballotId } });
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
      const result = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        await requireTeamsInTournament(tx, tournamentId, [
          prosecutionId,
          defenseId,
        ]);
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
      });
      return response(result, 200);
    });
  }

  async function saveChampionshipBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request, 256 * 1024);
      const pairingId = requiredString(input.pairingId);
      const judgeName = requiredString(input.judgeName);
      if (!Array.isArray(input.scores)) reject("INVALID_REQUEST");
      const scores = normalizeScores(input.scores);
      const result = await dependencies.database.$transaction(async (tx) => {
        const policy = createAuthorizationPolicyService({ database: tx });
        const pairingScope = await policy.requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "PAIRING", id: pairingId },
        });
        const pairing = await tx.pairing.findUnique({ where: { id: pairingId } });
        if (!pairing || !pairing.isChampionship) {
          reject("RESOURCE_NOT_FOUND");
        }
        const facts = ballotFacts(pairing, scores);
        if (input.ballotId) {
          const ballotId = requiredString(input.ballotId);
          const ballotScope = await policy.requireResourceTournamentAdmin({
            userId: actor.userId,
            resource: { type: "BALLOT", id: ballotId },
          });
          if (ballotScope.tournamentId !== pairingScope.tournamentId) {
            reject("RESOURCE_NOT_FOUND");
          }
          const existing = await tx.ballot.findUnique({
            where: { id: ballotId },
            include: { pairing: true },
          });
          if (
            !existing ||
            existing.pairingId !== pairing.id ||
            !existing.pairing.isChampionship
          ) {
            reject("RESOURCE_NOT_FOUND");
          }
          await tx.score.deleteMany({ where: { ballotId } });
          await tx.awardNomination.deleteMany({ where: { ballotId } });
          await tx.ballot.update({
            where: { id: ballotId },
            data: {
              judgeName,
              prosecutionTotal: facts.prosecutionTotal,
              defenseTotal: facts.defenseTotal,
              winnerTeamId: facts.winnerTeamId,
              margin: facts.margin,
              lifecycleStatus: "SUBMITTED",
              submitted: true,
              scores: { createMany: { data: scoreCreates(scores, false) } },
            },
          });
        } else {
          await tx.ballot.create({
            data: {
              pairingId: pairing.id,
              judgeName,
              prosecutionTotal: facts.prosecutionTotal,
              defenseTotal: facts.defenseTotal,
              winnerTeamId: facts.winnerTeamId,
              margin: facts.margin,
              provenance: "ADMIN_PAPER",
              lifecycleStatus: "SUBMITTED",
              submitted: true,
              scores: { createMany: { data: scoreCreates(scores, false) } },
            },
          });
        }
        return loadChampionship(tx, pairing.tournamentId);
      });
      return response(result, 200);
    });
  }

  async function deleteChampionshipBallot(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const ballotId = requiredString(
        new URL(request.url).searchParams.get("ballotId")
      );
      const result = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "BALLOT", id: ballotId },
        });
        const ballot = await tx.ballot.findUnique({
          where: { id: ballotId },
          include: { pairing: true },
        });
        if (!ballot || !ballot.pairing.isChampionship) {
          reject("RESOURCE_NOT_FOUND");
        }
        await tx.score.deleteMany({ where: { ballotId } });
        await tx.awardNomination.deleteMany({ where: { ballotId } });
        await tx.ballot.delete({ where: { id: ballotId } });
        return loadChampionship(tx, ballot.pairing.tournamentId);
      });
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
    deleteBallot,
    saveChampionship,
    saveChampionshipBallot,
    deleteChampionshipBallot,
  };
}
