import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "../generated/client/client";

type Database = PrismaClient;

function operationId(label: string) {
  return `${label}_${randomUUID()}`;
}

async function requireLatestRevision(
  transaction: Prisma.TransactionClient,
  ballotId: string,
  expectedRevisionNumber: number
) {
  const latest = await transaction.ballotRevision.findFirst({
    where: { ballotId },
    orderBy: { revisionNumber: "desc" },
    select: { revisionNumber: true },
  });
  if ((latest?.revisionNumber ?? 0) !== expectedRevisionNumber) {
    throw new Error("CONCURRENT_MODIFICATION");
  }
  return expectedRevisionNumber + 1;
}

async function requireJudgeBallot(
  transaction: Prisma.TransactionClient,
  ballotId: string,
  userId: string
) {
  const ballot = await transaction.ballot.findUnique({
    where: { id: ballotId },
    include: {
      pairing: true,
      judgeAssignment: {
        include: {
          judge: { include: { tournamentIdentity: true } },
        },
      },
    },
  });
  if (
    !ballot ||
    ballot.provenance !== "JUDGE_ONLINE" ||
    !ballot.judgeAssignment ||
    !["assigned", "submitted"].includes(ballot.judgeAssignment.status) ||
    ballot.judgeAssignment.pairingId !== ballot.pairingId ||
    ballot.judgeAssignment.judge.tournamentId !== ballot.pairing.tournamentId ||
    ballot.judgeAssignment.judge.tournamentIdentity?.claimedByUserId !== userId ||
    ballot.judgeAssignment.judge.tournamentIdentity.type !== "JUDGE"
  ) {
    throw new Error("FORBIDDEN");
  }
  const membership = await transaction.tournamentMembership.findUnique({
    where: {
      userId_tournamentId: {
        userId,
        tournamentId: ballot.pairing.tournamentId,
      },
    },
  });
  if (membership?.role !== "JUDGE") throw new Error("FORBIDDEN");
  return ballot;
}

export async function submitJudgeBallot(
  database: Database,
  input: {
    ballotId: string;
    userId: string;
    expectedRevisionNumber: number;
    prosecutionTotal: number;
    defenseTotal: number;
  }
) {
  return database.$transaction(async (transaction) => {
    const ballot = await requireJudgeBallot(
      transaction,
      input.ballotId,
      input.userId
    );
    if (ballot.lifecycleStatus === "SUBMITTED") {
      throw new Error("INVALID_TRANSITION");
    }
    const revisionNumber = await requireLatestRevision(
      transaction,
      ballot.id,
      input.expectedRevisionNumber
    );
    const winnerTeamId =
      input.prosecutionTotal > input.defenseTotal
        ? ballot.pairing.prosecutionId
        : input.defenseTotal > input.prosecutionTotal
          ? ballot.pairing.defenseId
          : null;
    const updated = await transaction.ballot.update({
      where: { id: ballot.id },
      data: {
        prosecutionTotal: input.prosecutionTotal,
        defenseTotal: input.defenseTotal,
        winnerTeamId,
        margin: Math.abs(input.prosecutionTotal - input.defenseTotal),
        lifecycleStatus: "SUBMITTED",
        submitted: true,
      },
    });
    await transaction.judgeAssignment.update({
      where: { id: ballot.judgeAssignment!.id },
      data: { status: "submitted" },
    });
    await transaction.ballotRevision.create({
      data: {
        id: operationId("revision"),
        ballotId: ballot.id,
        revisionNumber,
        actorUserId: input.userId,
        actorRole: "JUDGE",
        action: "SUBMITTED",
        lifecycleStatus: "SUBMITTED",
        snapshotVersion: 1,
        snapshotJson: JSON.stringify({
          ballot: updated,
          scores: [],
          awardNominations: [],
        }),
      },
    });
    return {
      revisionNumber,
      prosecutionTotal: updated.prosecutionTotal,
      defenseTotal: updated.defenseTotal,
    };
  });
}

async function requireAdmin(
  transaction: Prisma.TransactionClient,
  userId: string,
  tournamentId: string
) {
  const membership = await transaction.tournamentMembership.findUnique({
    where: { userId_tournamentId: { userId, tournamentId } },
  });
  if (membership?.role !== "ADMIN") throw new Error("FORBIDDEN");
}

async function updateSubmittedBallot(
  transaction: Prisma.TransactionClient,
  input: {
    ballotId: string;
    adminUserId: string;
    prosecutionTotal: number;
    defenseTotal: number;
  }
) {
  const ballot = await transaction.ballot.findUnique({
    where: { id: input.ballotId },
    include: { pairing: true },
  });
  if (!ballot || ballot.lifecycleStatus !== "SUBMITTED" || !ballot.submitted) {
    throw new Error("INVALID_TRANSITION");
  }
  await requireAdmin(
    transaction,
    input.adminUserId,
    ballot.pairing.tournamentId
  );
  const winnerTeamId =
    input.prosecutionTotal > input.defenseTotal
      ? ballot.pairing.prosecutionId
      : input.defenseTotal > input.prosecutionTotal
        ? ballot.pairing.defenseId
        : null;
  const updated = await transaction.ballot.update({
    where: { id: ballot.id },
    data: {
      prosecutionTotal: input.prosecutionTotal,
      defenseTotal: input.defenseTotal,
      winnerTeamId,
      margin: Math.abs(input.prosecutionTotal - input.defenseTotal),
    },
  });
  return { before: ballot, updated };
}

export async function correctSubmittedBallot(
  database: Database,
  input: {
    ballotId: string;
    adminUserId: string;
    expectedRevisionNumber: number;
    prosecutionTotal: number;
    defenseTotal: number;
    reason: string;
  }
) {
  return database.$transaction(async (transaction) => {
    if (!input.reason.trim()) throw new Error("REASON_REQUIRED");
    const revisionNumber = await requireLatestRevision(
      transaction,
      input.ballotId,
      input.expectedRevisionNumber
    );
    const { before, updated } = await updateSubmittedBallot(transaction, input);
    await transaction.ballotRevision.create({
      data: {
        id: operationId("revision"),
        ballotId: input.ballotId,
        revisionNumber,
        actorUserId: input.adminUserId,
        actorRole: "ADMIN",
        action: "CORRECTED",
        lifecycleStatus: "SUBMITTED",
        reason: input.reason.trim(),
        snapshotVersion: 1,
        snapshotJson: JSON.stringify({ before, after: updated }),
      },
    });
    return {
      revisionNumber,
      prosecutionTotal: updated.prosecutionTotal,
      defenseTotal: updated.defenseTotal,
    };
  });
}

export async function correctWithForcedRevisionFailure(
  database: Database,
  input: {
    ballotId: string;
    adminUserId: string;
    prosecutionTotal: number;
    defenseTotal: number;
    reason: string;
  }
) {
  return database.$transaction(async (transaction) => {
    const latest = await transaction.ballotRevision.findFirstOrThrow({
      where: { ballotId: input.ballotId },
      orderBy: { revisionNumber: "desc" },
    });
    const { before, updated } = await updateSubmittedBallot(transaction, input);
    return transaction.ballotRevision.create({
      data: {
        id: operationId("revision"),
        ballotId: input.ballotId,
        revisionNumber: latest.revisionNumber,
        actorUserId: input.adminUserId,
        actorRole: "ADMIN",
        action: "CORRECTED",
        lifecycleStatus: "SUBMITTED",
        reason: input.reason,
        snapshotVersion: 1,
        snapshotJson: JSON.stringify({ before, after: updated }),
      },
    });
  });
}

export async function consumeChallengeAndCreateSession(
  database: Database,
  input: {
    challengeId: string;
    userId: string;
    tokenVerifier: Uint8Array;
    now: Date;
  }
) {
  return database.$transaction(async (transaction) => {
    const consumed = await transaction.authenticationChallenge.updateMany({
      where: {
        id: input.challengeId,
        userId: input.userId,
        status: "ACTIVE",
        failedAttempts: { lt: 5 },
        expiresAt: { gt: input.now },
      },
      data: { status: "CONSUMED", consumedAt: input.now },
    });
    if (consumed.count !== 1) throw new Error("CHALLENGE_ALREADY_CONSUMED");
    return transaction.session.create({
      data: {
        id: operationId("session"),
        userId: input.userId,
        tokenVerifier: new Uint8Array(input.tokenVerifier),
        createdAt: input.now,
        lastSeenAt: input.now,
        idleExpiresAt: new Date(input.now.getTime() + 3_600_000),
        absoluteExpiresAt: new Date(input.now.getTime() + 86_400_000),
      },
    });
  });
}

export async function claimActivationCredential(
  database: Database,
  input: {
    credentialId: string;
    identityId: string;
    userId: string;
    tournamentId: string;
    now: Date;
  }
) {
  return database.$transaction(async (transaction) => {
    const consumed = await transaction.activationCredential.updateMany({
      where: {
        id: input.credentialId,
        tournamentIdentityId: input.identityId,
        status: "ACTIVE",
        expiresAt: { gt: input.now },
      },
      data: {
        status: "CONSUMED",
        consumedAt: input.now,
        encryptedCiphertext: null,
        encryptionIv: null,
        authenticationTag: null,
      },
    });
    if (consumed.count !== 1) throw new Error("CREDENTIAL_ALREADY_CONSUMED");

    const claimed = await transaction.tournamentIdentity.updateMany({
      where: {
        id: input.identityId,
        tournamentId: input.tournamentId,
        claimedByUserId: null,
      },
      data: { claimedByUserId: input.userId, claimedAt: input.now },
    });
    if (claimed.count !== 1) throw new Error("IDENTITY_ALREADY_CLAIMED");

    await transaction.tournamentMembership.create({
      data: {
        id: operationId("membership"),
        userId: input.userId,
        tournamentId: input.tournamentId,
        role: "JUDGE",
        createdAt: input.now,
        updatedAt: input.now,
      },
    });
    return { userId: input.userId, tournamentId: input.tournamentId };
  });
}
