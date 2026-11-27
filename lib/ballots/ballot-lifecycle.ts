import { Prisma, type PrismaClient } from "@/app/generated/prisma/client";

import { AuthorizationError } from "@/lib/authorization/authorization";
import { createAuthorizationPolicyService } from "@/lib/authorization/authorization-policy";
import { calculateBallotResult } from "@/lib/ballots/ballot-result";
import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "@/lib/database/serializable-transaction";

export type BallotScoreInput = Readonly<{
  side: "P" | "D";
  category: string;
  slot: number | null;
  // null only in a draft: a Comment saved before its score is entered.
  value: number | null;
  comment?: string | null;
}>;

export type BallotAwardInput = Readonly<{
  category: "attorney" | "witness";
  side: "P" | "D";
  rank: number;
  studentName: string;
}>;

type BallotContentInput = Readonly<{
  judgeName: string;
  scores: readonly BallotScoreInput[];
  awardNominations: readonly BallotAwardInput[];
  generalComments?: string | null;
}>;

// An ADMIN correction keeps whatever it does not send: General Comments, the
// Comment of any score sent without a `comment` key, and award nominations.
// Sending null or [] still clears them.
type AdminCorrectionContentInput = Readonly<{
  judgeName: string;
  scores: readonly BallotScoreInput[];
  awardNominations?: readonly BallotAwardInput[];
  generalComments?: string | null;
}>;

type JudgeBallotContentInput = Readonly<{
  scores: readonly BallotScoreInput[];
  awardNominations: readonly BallotAwardInput[];
  generalComments?: string | null;
  judgeName?: string;
}>;

type ExpectedRevision = Readonly<{ expectedRevisionNumber: number }>;

export type BallotLifecycleErrorCode =
  | "INVALID_INPUT"
  | "INVALID_SCORING"
  | "REASON_REQUIRED"
  | "BALLOT_NOT_FOUND"
  | "FORBIDDEN"
  | "INVALID_TRANSITION"
  | "CONCURRENT_MODIFICATION"
  | "COMMITTED_HISTORY"
  | "DUPLICATE_JUDGE_BALLOT"
  | "SERVICE_UNAVAILABLE";

const messages: Record<BallotLifecycleErrorCode, string> = {
  INVALID_INPUT: "The ballot input is invalid.",
  INVALID_SCORING: "The ballot scoring structure is invalid.",
  REASON_REQUIRED: "A correction reason is required.",
  BALLOT_NOT_FOUND: "The ballot is unavailable.",
  FORBIDDEN: "The ballot operation is not permitted.",
  INVALID_TRANSITION: "The ballot lifecycle transition is not permitted.",
  CONCURRENT_MODIFICATION: "The ballot changed during this operation.",
  COMMITTED_HISTORY: "Committed ballot history cannot be deleted.",
  DUPLICATE_JUDGE_BALLOT:
    "This pairing already has a submitted ballot from this Judge.",
  SERVICE_UNAVAILABLE: "The ballot service is unavailable.",
};

export class BallotLifecycleError extends Error {
  constructor(readonly code: BallotLifecycleErrorCode) {
    super(messages[code]);
    this.name = "BallotLifecycleError";
  }
}

function reject(code: BallotLifecycleErrorCode): never {
  throw new BallotLifecycleError(code);
}

function translateAuthorizationError(error: AuthorizationError): never {
  switch (error.code) {
    case "FORBIDDEN":
      reject("FORBIDDEN");
    case "RESOURCE_NOT_FOUND":
      reject("BALLOT_NOT_FOUND");
    case "AUTHENTICATION_REQUIRED":
      reject("FORBIDDEN");
    case "AUTHORIZATION_CONFLICT":
      reject("FORBIDDEN");
    case "SERVICE_UNAVAILABLE":
      reject("SERVICE_UNAVAILABLE");
  }
}

function translateStoreError(error: unknown): never {
  if (error instanceof BallotLifecycleError) throw error;
  if (error instanceof AuthorizationError) translateAuthorizationError(error);
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";
  const message = error instanceof Error ? error.message : "";
  if (
    code === "P2002" ||
    code === "P2034" ||
    isRetryableSerializableTransactionError(error) ||
    /unique constraint|database is locked|write conflict/i.test(message)
  ) {
    reject("CONCURRENT_MODIFICATION");
  }
  reject("SERVICE_UNAVAILABLE");
}

function requireIdentifier(value: string) {
  if (typeof value !== "string" || value.length === 0) reject("INVALID_INPUT");
  return value;
}

function requireJudgeName(value: string) {
  const judgeName = typeof value === "string" ? value.trim() : "";
  if (!judgeName) reject("INVALID_INPUT");
  return judgeName;
}

// Case, spacing and Unicode width never make two names different Judges.
function judgeIdentityKey(name: string) {
  return name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

function requireReason(value: string) {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason) reject("REASON_REQUIRED");
  return reason;
}

function requireExpectedRevision(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) reject("INVALID_INPUT");
  return value;
}

function witnessCount(format: string) {
  if (format === "4v4") return 2;
  if (format === "6v6") return 3;
  reject("INVALID_SCORING");
}

function scoreKey(score: Pick<BallotScoreInput, "side" | "category" | "slot">) {
  return `${score.side}:${score.category}:${score.slot ?? "none"}`;
}

export function expectedScoreKeys(format: string) {
  const keys = new Set<string>();
  for (const side of ["P", "D"] as const) {
    keys.add(scoreKey({ side, category: "opening", slot: null }));
    keys.add(scoreKey({ side, category: "closing", slot: null }));
  }
  for (let slot = 1; slot <= witnessCount(format); slot += 1) {
    for (const side of ["P", "D"] as const) {
      for (const category of [
        "direct_exam",
        "witness_direct",
        "witness_cross",
        "cross_exam",
      ]) {
        keys.add(scoreKey({ side, category, slot }));
      }
    }
  }
  return keys;
}

function normalizeScores(
  values: readonly BallotScoreInput[],
  format: string,
  requireComplete: boolean
) {
  if (!Array.isArray(values)) reject("INVALID_SCORING");
  const expected = expectedScoreKeys(format);
  const seen = new Set<string>();
  const scores = values.flatMap((value) => {
    if (
      !value ||
      (value.side !== "P" && value.side !== "D") ||
      typeof value.category !== "string" ||
      (value.slot !== null && !Number.isSafeInteger(value.slot)) ||
      // A missing score is an explicit null, never zero, and is allowed only
      // in a draft. Submission and every ADMIN path require all scores.
      (value.value === null
        ? requireComplete
        : !Number.isSafeInteger(value.value) || value.value < 0 || value.value > 10) ||
      (value.comment !== undefined &&
        value.comment !== null &&
        typeof value.comment !== "string")
    ) {
      reject("INVALID_SCORING");
    }
    const key = scoreKey(value);
    if (!expected.has(key) || seen.has(key)) reject("INVALID_SCORING");
    seen.add(key);
    const comment = value.comment?.trim() || null;
    // A draft row with neither a score nor a Comment holds nothing.
    if (value.value === null && comment === null) return [];
    return [
      {
        side: value.side,
        category: value.category,
        slot: value.slot,
        value: value.value,
        comment,
      },
    ];
  });
  if (requireComplete && seen.size !== expected.size) {
    reject("INVALID_SCORING");
  }
  return scores;
}

// Scored rows only. Draft totals are never stored, and a missing score is
// never counted as zero toward any total or winner.
function scoredRows(scores: ReturnType<typeof normalizeScores>) {
  return scores.flatMap((score) =>
    score.value === null ? [] : [{ ...score, value: score.value }]
  );
}

// Both Ballot UIs offer one slot per category and rank (1-4) and never list the
// same student twice within a category; the server enforces the same shape.
function normalizeAwards(values: readonly BallotAwardInput[]) {
  if (!Array.isArray(values)) reject("INVALID_INPUT");
  const ranks = new Set<string>();
  const students = new Set<string>();
  return values.map((value) => {
    const studentName =
      value && typeof value.studentName === "string"
        ? value.studentName.trim()
        : "";
    if (
      !studentName ||
      (value.category !== "attorney" && value.category !== "witness") ||
      (value.side !== "P" && value.side !== "D") ||
      !Number.isSafeInteger(value.rank) ||
      value.rank < 1 ||
      value.rank > 4
    ) {
      reject("INVALID_INPUT");
    }
    const rankKey = `${value.category}:${value.rank}`;
    const studentKey = `${value.category}:${value.side}:${studentName}`;
    if (ranks.has(rankKey) || students.has(studentKey)) reject("INVALID_INPUT");
    ranks.add(rankKey);
    students.add(studentKey);
    return { ...value, studentName };
  });
}

function rankPoints(rank: number) {
  return rank >= 1 && rank <= 4 ? 5 - rank : 0;
}

function calculateFacts(
  pairing: { prosecutionId: string; defenseId: string },
  scores: ReturnType<typeof normalizeScores>
) {
  const { prosecutionTotal, defenseTotal, winnerSide, margin } =
    calculateBallotResult(scoredRows(scores));
  return {
    prosecutionTotal,
    defenseTotal,
    winnerSide,
    winnerTeamId:
      winnerSide === "P"
        ? pairing.prosecutionId
        : winnerSide === "D"
          ? pairing.defenseId
          : null,
    margin,
  } as const;
}

function awardCreates(
  awards: ReturnType<typeof normalizeAwards>,
  pairing: { prosecutionId: string; defenseId: string },
  winnerSide: "P" | "D" | null
) {
  return awards.map((award) => ({
    teamId: award.side === "P" ? pairing.prosecutionId : pairing.defenseId,
    studentName: award.studentName,
    category: award.category,
    side: award.side,
    rank: award.rank,
    points: rankPoints(award.rank) + (award.side === winnerSide ? 1 : 0),
  }));
}

const ballotStateInclude = {
  pairing: {
    select: {
      id: true,
      tournamentId: true,
      prosecutionId: true,
      defenseId: true,
      tournament: { select: { format: true } },
    },
  },
  scores: { orderBy: [{ side: "asc" }, { category: "asc" }, { slot: "asc" }, { id: "asc" }] },
  awardNominations: {
    orderBy: [{ category: "asc" }, { rank: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.BallotInclude;

type BallotState = Prisma.BallotGetPayload<{ include: typeof ballotStateInclude }>;

function snapshot(state: BallotState) {
  return {
    ballot: {
      id: state.id,
      pairingId: state.pairingId,
      judgeAssignmentId: state.judgeAssignmentId,
      judgeName: state.judgeName,
      prosecutionTotal: state.prosecutionTotal,
      defenseTotal: state.defenseTotal,
      winnerTeamId: state.winnerTeamId,
      margin: state.margin,
      generalComments: state.generalComments,
      provenance: state.provenance,
      lifecycleStatus: state.lifecycleStatus,
      submitted: state.submitted,
      createdAt: state.createdAt.toISOString(),
    },
    scores: state.scores.map((score) => ({
      side: score.side,
      category: score.category,
      slot: score.slot,
      value: score.value,
      comment: score.comment,
    })),
    awardNominations: state.awardNominations.map((award) => ({
      teamId: award.teamId,
      studentName: award.studentName,
      category: award.category,
      side: award.side,
      rank: award.rank,
      points: award.points,
    })),
  };
}

function withPreservedFeedback(
  ballot: BallotState,
  input: AdminCorrectionContentInput
): BallotContentInput {
  const existingComments = new Map(
    ballot.scores.map((score) => [
      scoreKey({
        side: score.side as BallotScoreInput["side"],
        category: score.category,
        slot: score.slot,
      }),
      score.comment,
    ])
  );
  return {
    judgeName: input.judgeName,
    // JSON cannot carry undefined, so an undefined comment was never sent.
    scores: Array.isArray(input.scores)
      ? input.scores.map((score) =>
          score && typeof score === "object" && score.comment === undefined
            ? { ...score, comment: existingComments.get(scoreKey(score)) ?? null }
            : score
        )
      : input.scores,
    awardNominations:
      input.awardNominations === undefined
        ? ballot.awardNominations.map((award) => ({
            category: award.category as BallotAwardInput["category"],
            side: award.side as BallotAwardInput["side"],
            rank: award.rank,
            studentName: award.studentName,
          }))
        : input.awardNominations,
    generalComments:
      input.generalComments === undefined
        ? ballot.generalComments
        : input.generalComments,
  };
}

async function loadBallot(database: Prisma.TransactionClient, ballotId: string) {
  const ballot = await database.ballot.findUnique({
    where: { id: ballotId },
    include: ballotStateInclude,
  });
  if (!ballot) reject("BALLOT_NOT_FOUND");
  return ballot;
}

async function requireRevision(
  database: Prisma.TransactionClient,
  ballotId: string,
  expectedRevisionNumber: number
) {
  const latest = await database.ballotRevision.findFirst({
    where: { ballotId },
    orderBy: { revisionNumber: "desc" },
    select: { revisionNumber: true },
  });
  const currentRevisionNumber = latest?.revisionNumber ?? 0;
  if (currentRevisionNumber !== requireExpectedRevision(expectedRevisionNumber)) {
    reject("CONCURRENT_MODIFICATION");
  }
  return currentRevisionNumber + 1;
}

async function createRevision(
  database: Prisma.TransactionClient,
  input: {
    ballotId: string;
    revisionNumber: number;
    actorUserId: string;
    actorRole: "ADMIN" | "JUDGE";
    action: "DRAFT_SAVED" | "SUBMITTED" | "REOPENED" | "REOPENED_SAVED" | "CORRECTED";
    lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED";
    reason?: string | null;
    value: unknown;
  }
) {
  return database.ballotRevision.create({
    data: {
      ballotId: input.ballotId,
      revisionNumber: input.revisionNumber,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: input.action,
      lifecycleStatus: input.lifecycleStatus,
      reason: input.reason ?? null,
      snapshotVersion: 1,
      snapshotJson: JSON.stringify(input.value),
    },
  });
}

async function replaceContent(
  database: Prisma.TransactionClient,
  ballot: BallotState,
  content: BallotContentInput,
  lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED",
  requireComplete: boolean
) {
  const judgeName = requireJudgeName(content.judgeName);
  const scores = normalizeScores(
    content.scores,
    ballot.pairing.tournament.format,
    requireComplete
  );
  const awards = normalizeAwards(content.awardNominations);
  const facts = calculateFacts(ballot.pairing, scores);
  await database.score.deleteMany({ where: { ballotId: ballot.id } });
  await database.awardNomination.deleteMany({ where: { ballotId: ballot.id } });
  await database.ballot.update({
    where: { id: ballot.id },
    data: {
      judgeName,
      prosecutionTotal: requireComplete ? facts.prosecutionTotal : null,
      defenseTotal: requireComplete ? facts.defenseTotal : null,
      winnerTeamId: requireComplete ? facts.winnerTeamId : null,
      margin: requireComplete ? facts.margin : null,
      generalComments: content.generalComments?.trim() || null,
      lifecycleStatus,
      submitted: lifecycleStatus === "SUBMITTED",
      scores: { createMany: { data: scores } },
      awardNominations:
        awards.length > 0
          ? {
              createMany: {
                data: awardCreates(awards, ballot.pairing, facts.winnerSide),
              },
            }
          : undefined,
    },
  });
  return loadBallot(database, ballot.id);
}

function createTransactionOperations(database: Prisma.TransactionClient) {
  const policy = createAuthorizationPolicyService({ database });

  async function loadAuthorizedJudgeName(input: {
    judgeId: string;
    tournamentId: string;
  }) {
    const judge = await database.judge.findUnique({
      where: { id: input.judgeId },
      select: { name: true, tournamentId: true },
    });
    if (
      !judge ||
      judge.tournamentId !== input.tournamentId ||
      !judge.name.trim()
    ) {
      reject("FORBIDDEN");
    }
    return judge.name.trim();
  }

  async function requireAdminForBallot(userId: string, ballotId: string) {
    try {
      await policy.requireResourceTournamentAdmin({
        userId: requireIdentifier(userId),
        resource: { type: "BALLOT", id: requireIdentifier(ballotId) },
      });
    } catch (error) {
      if (error instanceof AuthorizationError) translateAuthorizationError(error);
      throw error;
    }
  }

  async function requireAdminForPairing(userId: string, pairingId: string) {
    try {
      await policy.requireResourceTournamentAdmin({
        userId: requireIdentifier(userId),
        resource: { type: "PAIRING", id: requireIdentifier(pairingId) },
      });
    } catch (error) {
      if (error instanceof AuthorizationError) translateAuthorizationError(error);
      throw error;
    }
  }

  async function requireJudgeOwnership(userId: string, ballot: BallotState) {
    let authority;
    try {
      authority = await policy.requireJudgeAssignmentForPairing({
        userId: requireIdentifier(userId),
        pairingId: ballot.pairingId,
      });
    } catch (error) {
      if (error instanceof AuthorizationError) translateAuthorizationError(error);
      throw error;
    }
    if (
      ballot.provenance !== "JUDGE_ONLINE" ||
      !ballot.judgeAssignmentId ||
      authority.assignmentId !== ballot.judgeAssignmentId
    ) {
      reject("BALLOT_NOT_FOUND");
    }
    return authority;
  }

  async function createJudgeDraft(input: {
    userId: string;
    pairingId: string;
  } & JudgeBallotContentInput) {
    let authority;
    try {
      authority = await policy.requireJudgeAssignmentForPairing({
        userId: requireIdentifier(input.userId),
        pairingId: requireIdentifier(input.pairingId),
      });
    } catch (error) {
      if (error instanceof AuthorizationError) translateAuthorizationError(error);
      throw error;
    }
    const pairing = await database.pairing.findUnique({
      where: { id: input.pairingId },
      select: {
        id: true,
        prosecutionId: true,
        defenseId: true,
        tournament: { select: { format: true } },
      },
    });
    if (!pairing) reject("BALLOT_NOT_FOUND");
    const judgeName = await loadAuthorizedJudgeName(authority);
    const scores = normalizeScores(input.scores, pairing.tournament.format, false);
    const awards = normalizeAwards(input.awardNominations);
    const created = await database.ballot.create({
      data: {
        pairingId: input.pairingId,
        judgeAssignmentId: authority.assignmentId,
        judgeName,
        provenance: "JUDGE_ONLINE",
        lifecycleStatus: "DRAFT",
        submitted: false,
        generalComments: input.generalComments?.trim() || null,
        scores: { createMany: { data: scores } },
        awardNominations:
          awards.length > 0
            ? {
                createMany: {
                  data: awardCreates(awards, pairing, null),
                },
              }
            : undefined,
      },
    });
    const state = await loadBallot(database, created.id);
    const revision = await createRevision(database, {
      ballotId: state.id,
      revisionNumber: 1,
      actorUserId: input.userId,
      actorRole: "JUDGE",
      action: "DRAFT_SAVED",
      lifecycleStatus: "DRAFT",
      value: snapshot(state),
    });
    return { ballot: state, revision };
  }

  async function saveJudgeBallot(input: {
    userId: string;
    ballotId: string;
  } & ExpectedRevision & JudgeBallotContentInput) {
    const ballot = await loadBallot(database, requireIdentifier(input.ballotId));
    const authority = await requireJudgeOwnership(input.userId, ballot);
    if (ballot.lifecycleStatus === "SUBMITTED") reject("INVALID_TRANSITION");
    const judgeName = await loadAuthorizedJudgeName(authority);
    const revisionNumber = await requireRevision(
      database,
      ballot.id,
      input.expectedRevisionNumber
    );
    const updated = await replaceContent(
      database,
      ballot,
      { ...input, judgeName },
      ballot.lifecycleStatus,
      false
    );
    const action =
      ballot.lifecycleStatus === "REOPENED" ? "REOPENED_SAVED" : "DRAFT_SAVED";
    const revision = await createRevision(database, {
      ballotId: ballot.id,
      revisionNumber,
      actorUserId: input.userId,
      actorRole: "JUDGE",
      action,
      lifecycleStatus: ballot.lifecycleStatus,
      value: snapshot(updated),
    });
    return { ballot: updated, revision };
  }

  async function submitJudgeBallot(input: {
    userId: string;
    ballotId: string;
  } & ExpectedRevision & JudgeBallotContentInput) {
    const ballot = await loadBallot(database, requireIdentifier(input.ballotId));
    const authority = await requireJudgeOwnership(input.userId, ballot);
    if (ballot.lifecycleStatus === "SUBMITTED") reject("INVALID_TRANSITION");
    const judgeName = await loadAuthorizedJudgeName(authority);
    const revisionNumber = await requireRevision(
      database,
      ballot.id,
      input.expectedRevisionNumber
    );
    const updated = await replaceContent(
      database,
      ballot,
      { ...input, judgeName },
      "SUBMITTED",
      true
    );
    await database.judgeAssignment.update({
      where: { id: authority.assignmentId },
      data: { status: "submitted" },
    });
    const revision = await createRevision(database, {
      ballotId: ballot.id,
      revisionNumber,
      actorUserId: input.userId,
      actorRole: "JUDGE",
      action: "SUBMITTED",
      lifecycleStatus: "SUBMITTED",
      value: snapshot(updated),
    });
    return { ballot: updated, revision };
  }

  async function getJudgeBallotForPairing(input: {
    userId: string;
    pairingId: string;
  }) {
    let authority;
    try {
      authority = await policy.requireJudgeAssignmentForPairing({
        userId: requireIdentifier(input.userId),
        pairingId: requireIdentifier(input.pairingId),
      });
    } catch (error) {
      if (error instanceof AuthorizationError) translateAuthorizationError(error);
      throw error;
    }
    const ballots = await database.ballot.findMany({
      where: {
        pairingId: authority.pairingId,
        judgeAssignmentId: authority.assignmentId,
      },
      take: 2,
      include: ballotStateInclude,
    });
    if (ballots.length > 1) reject("SERVICE_UNAVAILABLE");
    const ballot = ballots[0] ?? null;
    if (!ballot) return { ballot: null, revisionNumber: 0 };
    if (
      ballot.provenance !== "JUDGE_ONLINE" ||
      ballot.pairingId !== authority.pairingId ||
      ballot.judgeAssignmentId !== authority.assignmentId ||
      ballot.pairing.tournamentId !== authority.tournamentId
    ) {
      reject("BALLOT_NOT_FOUND");
    }
    const latest = await database.ballotRevision.findFirst({
      where: { ballotId: ballot.id },
      orderBy: { revisionNumber: "desc" },
      select: { revisionNumber: true },
    });
    if (!latest) reject("SERVICE_UNAVAILABLE");
    return { ballot, revisionNumber: latest.revisionNumber };
  }

  async function createAdminPaperBallot(input: {
    userId: string;
    pairingId: string;
  } & BallotContentInput) {
    await requireAdminForPairing(input.userId, input.pairingId);
    const pairing = await database.pairing.findUnique({
      where: { id: input.pairingId },
      select: {
        id: true,
        prosecutionId: true,
        defenseId: true,
        tournament: { select: { format: true } },
      },
    });
    if (!pairing) reject("BALLOT_NOT_FOUND");
    const scores = normalizeScores(input.scores, pairing.tournament.format, true);
    const awards = normalizeAwards(input.awardNominations);
    const facts = calculateFacts(pairing, scores);
    const judgeName = requireJudgeName(input.judgeName);
    // One Judge scores a pairing once. A second submitted Ballot under the same
    // name is a double entry (a repeated click, or a retry after a lost
    // response) that would count twice and can never be deleted. A REOPENED
    // Ballot is not counted, so a paper replacement for it is still allowed.
    // The service runs this Serializable, so concurrent entries cannot both pass.
    const counted = await database.ballot.findMany({
      where: { pairingId: pairing.id, lifecycleStatus: "SUBMITTED", submitted: true },
      select: { judgeName: true },
    });
    const identity = judgeIdentityKey(judgeName);
    if (counted.some((ballot) => judgeIdentityKey(ballot.judgeName) === identity)) {
      reject("DUPLICATE_JUDGE_BALLOT");
    }
    const created = await database.ballot.create({
      data: {
        pairingId: pairing.id,
        judgeName,
        prosecutionTotal: facts.prosecutionTotal,
        defenseTotal: facts.defenseTotal,
        winnerTeamId: facts.winnerTeamId,
        margin: facts.margin,
        generalComments: input.generalComments?.trim() || null,
        provenance: "ADMIN_PAPER",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
        scores: { createMany: { data: scores } },
        awardNominations:
          awards.length > 0
            ? {
                createMany: {
                  data: awardCreates(awards, pairing, facts.winnerSide),
                },
              }
            : undefined,
      },
    });
    const state = await loadBallot(database, created.id);
    const revision = await createRevision(database, {
      ballotId: state.id,
      revisionNumber: 1,
      actorUserId: input.userId,
      actorRole: "ADMIN",
      action: "SUBMITTED",
      lifecycleStatus: "SUBMITTED",
      value: snapshot(state),
    });
    return { ballot: state, revision };
  }

  async function reopenSubmittedBallotAsAdmin(input: {
    userId: string;
    ballotId: string;
    reason: string;
  } & ExpectedRevision) {
    await requireAdminForBallot(input.userId, input.ballotId);
    const reason = requireReason(input.reason);
    const ballot = await loadBallot(database, input.ballotId);
    if (ballot.lifecycleStatus !== "SUBMITTED" || !ballot.submitted) {
      reject("INVALID_TRANSITION");
    }
    if (ballot.provenance !== "JUDGE_ONLINE" || !ballot.judgeAssignmentId) {
      reject("INVALID_TRANSITION");
    }
    const assignment = await database.judgeAssignment.findUnique({
      where: { id: ballot.judgeAssignmentId },
      select: {
        pairingId: true,
        status: true,
        pairing: { select: { tournamentId: true } },
        judge: {
          select: {
            tournamentId: true,
            tournamentIdentity: {
              select: {
                tournamentId: true,
                type: true,
                claimedByUserId: true,
                claimedByUser: {
                  select: {
                    status: true,
                    memberships: {
                      where: { tournamentId: ballot.pairing.tournamentId },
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
      assignment.pairingId !== ballot.pairingId ||
      assignment.status !== "submitted" ||
      assignment.pairing.tournamentId !== ballot.pairing.tournamentId ||
      assignment.judge.tournamentId !== ballot.pairing.tournamentId ||
      identity?.tournamentId !== ballot.pairing.tournamentId ||
      identity.type !== "JUDGE" ||
      !identity.claimedByUserId ||
      identity.claimedByUser?.status !== "ACTIVE" ||
      identity.claimedByUser.memberships.length !== 1 ||
      !identity.claimedByUser.memberships[0].roleGrants.some(
        ({ role }) => role === "JUDGE"
      )
    ) {
      reject("INVALID_TRANSITION");
    }
    const revisionNumber = await requireRevision(
      database,
      ballot.id,
      input.expectedRevisionNumber
    );
    const before = snapshot(ballot);
    await database.ballot.update({
      where: { id: ballot.id },
      data: { lifecycleStatus: "REOPENED", submitted: false },
    });
    await database.judgeAssignment.update({
      where: { id: ballot.judgeAssignmentId },
      data: { status: "assigned" },
    });
    const updated = await loadBallot(database, ballot.id);
    const revision = await createRevision(database, {
      ballotId: ballot.id,
      revisionNumber,
      actorUserId: input.userId,
      actorRole: "ADMIN",
      action: "REOPENED",
      lifecycleStatus: "REOPENED",
      reason,
      value: { before, after: snapshot(updated) },
    });
    return { ballot: updated, revision };
  }

  async function correctSubmittedBallotAsAdmin(input: {
    userId: string;
    ballotId: string;
    reason: string;
  } & ExpectedRevision & AdminCorrectionContentInput) {
    await requireAdminForBallot(input.userId, input.ballotId);
    const reason = requireReason(input.reason);
    const ballot = await loadBallot(database, input.ballotId);
    if (ballot.lifecycleStatus !== "SUBMITTED" || !ballot.submitted) {
      reject("INVALID_TRANSITION");
    }
    const revisionNumber = await requireRevision(
      database,
      ballot.id,
      input.expectedRevisionNumber
    );
    const before = snapshot(ballot);
    const updated = await replaceContent(
      database,
      ballot,
      withPreservedFeedback(ballot, input),
      "SUBMITTED",
      true
    );
    const revision = await createRevision(database, {
      ballotId: ballot.id,
      revisionNumber,
      actorUserId: input.userId,
      actorRole: "ADMIN",
      action: "CORRECTED",
      lifecycleStatus: "SUBMITTED",
      reason,
      value: { before, after: snapshot(updated) },
    });
    return { ballot: updated, revision };
  }

  async function deleteBallotAsAdmin(input: {
    userId: string;
    ballotId: string;
  }) {
    await requireAdminForBallot(input.userId, input.ballotId);
    const ballot = await loadBallot(database, input.ballotId);
    const revisionCount = await database.ballotRevision.count({
      where: { ballotId: ballot.id },
    });
    if (
      revisionCount > 0 ||
      ballot.submitted ||
      ballot.lifecycleStatus !== "DRAFT"
    ) {
      reject("COMMITTED_HISTORY");
    }
    await database.score.deleteMany({ where: { ballotId: ballot.id } });
    await database.awardNomination.deleteMany({ where: { ballotId: ballot.id } });
    await database.ballot.delete({ where: { id: ballot.id } });
    return { id: ballot.id, tournamentId: ballot.pairing.tournamentId };
  }

  return {
    getJudgeBallotForPairing,
    createJudgeDraft,
    saveJudgeBallot,
    submitJudgeBallot,
    createAdminPaperBallot,
    reopenSubmittedBallotAsAdmin,
    correctSubmittedBallotAsAdmin,
    deleteBallotAsAdmin,
  };
}

export function createBallotLifecycleTransactionService(input: {
  database: Prisma.TransactionClient;
}) {
  return createTransactionOperations(input.database);
}

export function createBallotLifecycleService(input: { database: PrismaClient }) {
  const run = async <T>(
    operation: (
      service: ReturnType<typeof createTransactionOperations>
    ) => Promise<T>,
    isolationLevel?: Prisma.TransactionIsolationLevel
  ) => {
    try {
      if (isolationLevel === Prisma.TransactionIsolationLevel.Serializable) {
        return await runSerializableTransactionWithRetry(
          input.database,
          (transaction) =>
            operation(createTransactionOperations(transaction))
        );
      }
      return await input.database.$transaction(
        (transaction) => operation(createTransactionOperations(transaction)),
        undefined
      );
    } catch (error) {
      translateStoreError(error);
    }
  };

  return {
    getJudgeBallotForPairing: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["getJudgeBallotForPairing"]>[0]
    ) => run((service) => service.getJudgeBallotForPairing(value)),
    createJudgeDraft: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["createJudgeDraft"]>[0]
    ) => run((service) => service.createJudgeDraft(value)),
    saveJudgeBallot: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["saveJudgeBallot"]>[0]
    ) => run((service) => service.saveJudgeBallot(value)),
    submitJudgeBallot: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["submitJudgeBallot"]>[0]
    ) => run((service) => service.submitJudgeBallot(value)),
    createAdminPaperBallot: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["createAdminPaperBallot"]>[0]
    ) =>
      run(
        (service) => service.createAdminPaperBallot(value),
        Prisma.TransactionIsolationLevel.Serializable
      ),
    reopenSubmittedBallotAsAdmin: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["reopenSubmittedBallotAsAdmin"]>[0]
    ) =>
      run(
        (service) => service.reopenSubmittedBallotAsAdmin(value),
        Prisma.TransactionIsolationLevel.Serializable
      ),
    correctSubmittedBallotAsAdmin: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["correctSubmittedBallotAsAdmin"]>[0]
    ) => run((service) => service.correctSubmittedBallotAsAdmin(value)),
    deleteBallotAsAdmin: (
      value: Parameters<ReturnType<typeof createTransactionOperations>["deleteBallotAsAdmin"]>[0]
    ) => run((service) => service.deleteBallotAsAdmin(value)),
  };
}
