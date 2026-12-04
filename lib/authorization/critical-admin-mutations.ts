import type {
  Prisma,
  PrismaClient,
  TournamentStatus,
} from "@/app/generated/prisma/client";

import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import { isPlatformAdminUser } from "@/lib/identity/platform-admin";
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

import { COURTROOM_MAX_LENGTH, courtroomKey, normalizeCourtroom } from "@/lib/pairings/courtroom";
import { memberNameKeys, readTeamMemberFields } from "@/lib/teams/team-roster";
import { isRestrictedDeleteError } from "./admin-judge-management";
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
  environment?: Readonly<Record<string, string | undefined>>;
};

type MutationErrorCode =
  | "INVALID_REQUEST"
  | "RESOURCE_NOT_FOUND"
  | "MUTATION_CONFLICT"
  | "CONCURRENT_MODIFICATION"
  | "CHAMPIONSHIP_CONFLICT"
  | "COURTROOM_IN_USE"
  | "MEMBER_DUPLICATE"
  | "MEMBER_IN_USE";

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
      COURTROOM_IN_USE: 409,
      MEMBER_DUPLICATE: 409,
      MEMBER_IN_USE: 409,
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
      DUPLICATE_JUDGE_BALLOT: 409,
      SERVICE_UNAVAILABLE: 503,
    };
    return response({ error: error.code }, statuses[error.code]);
  }
  return response({ error: "SERVICE_UNAVAILABLE" }, 503);
}

// undefined = not sent (keep the stored value); null or a string replaces it.
function optionalGeneralComments(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string") return value;
  reject("INVALID_REQUEST");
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

// Courtroom text is stored normalized (trimmed, single spaces); empty is unassigned.
function readCourtroom(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > COURTROOM_MAX_LENGTH * 4) {
    reject("INVALID_REQUEST");
  }
  const room = normalizeCourtroom(value);
  if (room && room.length > COURTROOM_MAX_LENGTH) reject("INVALID_REQUEST");
  return room;
}

// A nonempty courtroom may be used by only one preliminary pairing per round. Championship
// pairings are managed by their own workflow and are not part of preliminary rounds.
async function requireCourtroomAvailable(
  tx: Prisma.TransactionClient,
  input: Readonly<{
    tournamentId: string;
    roundNumber: number;
    room: string | null;
    excludePairingId?: string;
  }>
) {
  const key = courtroomKey(input.room);
  if (!key) return;
  const sameRound = await tx.pairing.findMany({
    where: {
      tournamentId: input.tournamentId,
      roundNumber: input.roundNumber,
      isChampionship: false,
      room: { not: null },
      ...(input.excludePairingId ? { id: { not: input.excludePairingId } } : {}),
    },
    select: { room: true },
  });
  if (sameRound.some((pairing) => courtroomKey(pairing.room) === key)) {
    reject("COURTROOM_IN_USE");
  }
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

  function parseTournamentStatus(value: unknown): TournamentStatus {
    if (value === "UPCOMING" || value === "IN_PROGRESS" || value === "PAST") {
      return value;
    }
    reject("INVALID_REQUEST");
  }

  function parseTournamentFormat(value: unknown): "4v4" | "6v6" {
    if (value === "4v4" || value === "6v6") return value;
    reject("INVALID_REQUEST");
  }

  async function createTournament(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const allowed = await isPlatformAdminUser(
        dependencies.database,
        actor.userId,
        dependencies.environment ?? process.env
      );
      if (!allowed) {
        return response({ error: "FORBIDDEN" }, 403);
      }

      const input = await body(request);
      const name = requiredString(input.name);
      if (name.length > 120) reject("INVALID_REQUEST");
      const rounds = Number(input.rounds);
      if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20) {
        reject("INVALID_REQUEST");
      }
      const format = parseTournamentFormat(input.format);
      const status =
        input.status === undefined
          ? "UPCOMING"
          : parseTournamentStatus(input.status);

      const created = await serializableMutation(
        dependencies.database,
        async (tx) => {
          const tournament = await tx.tournament.create({
            data: {
              name,
              rounds,
              format,
              status,
              rankingFormulaVersion: "opponent_adjusted_v2",
            },
            select: {
              id: true,
              name: true,
              rounds: true,
              format: true,
              status: true,
              createdAt: true,
              rankingFormulaVersion: true,
            },
          });

          const membership = await tx.tournamentMembership.create({
            data: {
              userId: actor.userId,
              tournamentId: tournament.id,
              role: "ADMIN",
            },
            select: { id: true },
          });

          await tx.tournamentRoleGrant.create({
            data: {
              membershipId: membership.id,
              role: "ADMIN",
            },
          });

          return tournament;
        }
      );

      return response(
        {
          id: created.id,
          name: created.name,
          rounds: created.rounds,
          format: created.format,
          status: created.status,
          createdAt: created.createdAt.toISOString(),
          rankingFormulaVersion: created.rankingFormulaVersion,
          roles: ["ADMIN"],
        },
        201
      );
    });
  }

  async function updateTournament(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const tournamentId = requiredString(input.tournamentId);

      const data: { name?: string; status?: TournamentStatus } = {};
      if ("name" in input && input.name !== undefined) {
        const nextName = requiredString(input.name);
        if (nextName.length > 120) reject("INVALID_REQUEST");
        data.name = nextName;
      }
      if ("status" in input && input.status !== undefined) {
        data.status = parseTournamentStatus(input.status);
      }
      if (Object.keys(data).length === 0) {
        reject("INVALID_REQUEST");
      }

      const updated = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        return tx.tournament.update({
          where: { id: tournamentId },
          data,
          select: {
            id: true,
            name: true,
            rounds: true,
            format: true,
            status: true,
            createdAt: true,
            rankingFormulaVersion: true,
          },
        });
      });

      return response(
        {
          id: updated.id,
          name: updated.name,
          rounds: updated.rounds,
          format: updated.format,
          status: updated.status,
          createdAt: updated.createdAt.toISOString(),
          rankingFormulaVersion: updated.rankingFormulaVersion,
        },
        200
      );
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

  // A participant (TeamMember) on one team. Names are compared without case or extra spaces,
  // and "English (中文)" also matches either part, so the same student cannot be added twice.
  async function requireUniqueMemberName(
    tx: Prisma.TransactionClient,
    teamId: string,
    name: string,
    excludeMemberId?: string
  ) {
    const keys = memberNameKeys(name);
    const others = await tx.teamMember.findMany({
      where: { teamId, ...(excludeMemberId ? { id: { not: excludeMemberId } } : {}) },
      select: { name: true },
    });
    if (others.some((other) => [...memberNameKeys(other.name)].some((key) => keys.has(key)))) {
      reject("MEMBER_DUPLICATE");
    }
  }

  function readMemberFields(input: Record<string, unknown>) {
    const result = readTeamMemberFields(input);
    if (!result.ok) reject("INVALID_REQUEST");
    return result.fields;
  }

  async function createTeamMember(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const teamId = requiredString(input.teamId);
      const fields = readMemberFields(input);
      const member = await serializableMutation(dependencies.database, async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "TEAM", id: teamId },
        });
        await requireUniqueMemberName(tx, teamId, fields.name);
        return tx.teamMember.create({ data: { teamId, ...fields } });
      });
      return response(member, 200);
    });
  }

  // Edits one participant's details in place. The member stays on its team, so its id, Round
  // roster assignments and any claimed participant identity are unchanged.
  async function updateTeamMember(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const input = await body(request);
      const id = requiredString(input.id);
      const fields = readMemberFields(input);
      const member = await serializableMutation(dependencies.database, async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "TEAM_MEMBER", id },
        });
        const existing = await tx.teamMember.findUnique({ where: { id }, select: { teamId: true } });
        if (!existing) reject("RESOURCE_NOT_FOUND");
        await requireUniqueMemberName(tx, existing.teamId, fields.name, id);
        return tx.teamMember.update({ where: { id }, data: fields });
      });
      return response(member, 200);
    });
  }

  // Removes a participant who has no Round roster assignment and no claimed participant
  // identity; otherwise refuses, so no tournament record loses its participant.
  async function deleteTeamMember(request: Request) {
    return run(async () => {
      const actor = await authenticated(request);
      const id = requiredString(new URL(request.url).searchParams.get("id"));
      await serializableMutation(dependencies.database, async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "TEAM_MEMBER", id },
        });
        const member = await tx.teamMember.findUnique({
          where: { id },
          select: { _count: { select: { roleAssignments: true } }, tournamentIdentity: { select: { id: true } } },
        });
        if (!member) reject("RESOURCE_NOT_FOUND");
        if (member._count.roleAssignments > 0 || member.tournamentIdentity) reject("MEMBER_IN_USE");
        try {
          await tx.teamMember.delete({ where: { id } });
        } catch (error) {
          // A reference committed concurrently is refused by ON DELETE RESTRICT; report it as
          // in use rather than as an outage. A missing DELETE privilege still fails closed (503).
          if (isRestrictedDeleteError(error)) reject("MEMBER_IN_USE");
          throw error;
        }
      });
      return response({ ok: true }, 200);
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
      const room = readCourtroom(input.room);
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
        await requireCourtroomAvailable(tx, { tournamentId, roundNumber, room });

        return tx.pairing.create({
          data: {
            tournamentId,
            roundNumber,
            prosecutionId,
            defenseId,
            room,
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
      if ("room" in input) data.room = readCourtroom(input.room);
      if ("presidingJudgeName" in input) {
        data.presidingJudgeName = readOptionalString(input.presidingJudgeName);
      }
      if ("scoringJudgeNames" in input) {
        data.scoringJudgeNames = readOptionalString(input.scoringJudgeNames);
      }
      // Serializable, so two pairings cannot claim the same courtroom concurrently.
      const pairing = await serializableMutation(dependencies.database, async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireResourceTournamentAdmin({
          userId: actor.userId,
          resource: { type: "PAIRING", id },
        });
        const existing = await tx.pairing.findUnique({
          where: { id },
          select: { isChampionship: true, tournamentId: true, roundNumber: true, room: true },
        });
        if (!existing) reject("RESOURCE_NOT_FOUND");
        if (existing.isChampionship) reject("MUTATION_CONFLICT");
        // Only a changed courtroom is checked, so a duplicate saved before this rule existed
        // never blocks unrelated edits to the same pairing.
        if (
          "room" in data &&
          courtroomKey(data.room as string | null) !== courtroomKey(existing.room)
        ) {
          await requireCourtroomAvailable(tx, {
            tournamentId: existing.tournamentId,
            roundNumber: existing.roundNumber,
            room: data.room as string | null,
            excludePairingId: id,
          });
        }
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
        // Omitted feedback is kept; only an explicit value replaces it.
        awardNominations: input.awardNominations as BallotAwardInput[] | undefined,
        generalComments: optionalGeneralComments(input.generalComments),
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
          // The Championship form has no Comments or awards; keep any stored.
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
    updateTournament,
    createTeam,
    updateTeam,
    createTeamMember,
    updateTeamMember,
    deleteTeamMember,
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
