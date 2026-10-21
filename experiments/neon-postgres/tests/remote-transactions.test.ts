import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { PrismaClient } from "../generated/client/client";
import { createPocClient } from "../src/client";
import {
  createActivationFixture,
  createBallotFixture,
  createChallengeFixture,
} from "../src/fixtures";
import {
  claimActivationCredential,
  consumeChallengeAndCreateSession,
  correctSubmittedBallot,
  correctWithForcedRevisionFailure,
  submitJudgeBallot,
} from "../src/operations";

let database: PrismaClient;

before(() => {
  database = createPocClient();
});

after(async () => {
  await database.$disconnect();
});

test("interactive transactions commit and roll back", async () => {
  const committedId = `commit_${randomUUID()}`;
  const rolledBackId = `rollback_${randomUUID()}`;
  const now = new Date();

  await database.$transaction((transaction) =>
    transaction.user.create({
      data: { id: committedId, createdAt: now, updatedAt: now },
    })
  );
  assert.ok(await database.user.findUnique({ where: { id: committedId } }));

  await assert.rejects(
    database.$transaction(async (transaction) => {
      await transaction.user.create({
        data: { id: rolledBackId, createdAt: now, updatedAt: now },
      });
      throw new Error("intentional rollback");
    }),
    /intentional rollback/
  );
  assert.equal(
    await database.user.findUnique({ where: { id: rolledBackId } }),
    null
  );
});

test("concurrent Judge submissions commit exactly one Ballot revision", async () => {
  const fixture = await createBallotFixture(database);
  const submissions = await Promise.allSettled([
    submitJudgeBallot(database, {
      ballotId: fixture.ballotId,
      userId: fixture.judgeUserId,
      expectedRevisionNumber: 1,
      prosecutionTotal: 101,
      defenseTotal: 98,
    }),
    submitJudgeBallot(database, {
      ballotId: fixture.ballotId,
      userId: fixture.judgeUserId,
      expectedRevisionNumber: 1,
      prosecutionTotal: 97,
      defenseTotal: 103,
    }),
  ]);

  assert.equal(submissions.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(submissions.filter(({ status }) => status === "rejected").length, 1);

  const ballot = await database.ballot.findUniqueOrThrow({
    where: { id: fixture.ballotId },
  });
  const revisions = await database.ballotRevision.findMany({
    where: { ballotId: fixture.ballotId },
    orderBy: { revisionNumber: "asc" },
  });
  assert.equal(ballot.lifecycleStatus, "SUBMITTED");
  assert.equal(ballot.submitted, true);
  assert.deepEqual(
    revisions.map(({ revisionNumber }) => revisionNumber),
    [1, 2]
  );
  assert.equal(revisions[1]?.action, "SUBMITTED");
});

test("concurrent ADMIN corrections preserve one revision sequence and one matching Ballot", async () => {
  const fixture = await createBallotFixture(database);
  await submitJudgeBallot(database, {
    ballotId: fixture.ballotId,
    userId: fixture.judgeUserId,
    expectedRevisionNumber: 1,
    prosecutionTotal: 100,
    defenseTotal: 90,
  });

  const corrections = await Promise.allSettled([
    correctSubmittedBallot(database, {
      ballotId: fixture.ballotId,
      adminUserId: fixture.adminUserId,
      expectedRevisionNumber: 2,
      prosecutionTotal: 105,
      defenseTotal: 90,
      reason: "Correct arithmetic A",
    }),
    correctSubmittedBallot(database, {
      ballotId: fixture.ballotId,
      adminUserId: fixture.adminUserId,
      expectedRevisionNumber: 2,
      prosecutionTotal: 100,
      defenseTotal: 95,
      reason: "Correct arithmetic B",
    }),
  ]);

  const fulfilled = corrections.find(
    (value): value is PromiseFulfilledResult<Awaited<ReturnType<typeof correctSubmittedBallot>>> =>
      value.status === "fulfilled"
  );
  assert.ok(fulfilled);
  assert.equal(corrections.filter(({ status }) => status === "rejected").length, 1);

  const ballot = await database.ballot.findUniqueOrThrow({
    where: { id: fixture.ballotId },
  });
  assert.equal(ballot.prosecutionTotal, fulfilled.value.prosecutionTotal);
  assert.equal(ballot.defenseTotal, fulfilled.value.defenseTotal);
  assert.equal(
    await database.ballotRevision.count({ where: { ballotId: fixture.ballotId } }),
    3
  );
});

test("a failed revision insert rolls back the ADMIN scoring correction", async () => {
  const fixture = await createBallotFixture(database);
  await submitJudgeBallot(database, {
    ballotId: fixture.ballotId,
    userId: fixture.judgeUserId,
    expectedRevisionNumber: 1,
    prosecutionTotal: 100,
    defenseTotal: 90,
  });
  const before = await database.ballot.findUniqueOrThrow({
    where: { id: fixture.ballotId },
  });

  await assert.rejects(
    correctWithForcedRevisionFailure(database, {
      ballotId: fixture.ballotId,
      adminUserId: fixture.adminUserId,
      prosecutionTotal: 50,
      defenseTotal: 120,
      reason: "This must roll back",
    })
  );

  const afterFailure = await database.ballot.findUniqueOrThrow({
    where: { id: fixture.ballotId },
  });
  assert.equal(afterFailure.prosecutionTotal, before.prosecutionTotal);
  assert.equal(afterFailure.defenseTotal, before.defenseTotal);
  assert.equal(
    await database.ballotRevision.count({ where: { ballotId: fixture.ballotId } }),
    2
  );
});

test("concurrent OTP consumption creates exactly one Session", async () => {
  const fixture = await createChallengeFixture(database);
  const now = new Date();
  const outcomes = await Promise.allSettled([
    consumeChallengeAndCreateSession(database, {
      challengeId: fixture.challengeId,
      userId: fixture.userId,
      tokenVerifier: randomBytes(32),
      now,
    }),
    consumeChallengeAndCreateSession(database, {
      challengeId: fixture.challengeId,
      userId: fixture.userId,
      tokenVerifier: randomBytes(32),
      now,
    }),
  ]);

  assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(outcomes.filter(({ status }) => status === "rejected").length, 1);
  assert.equal(
    await database.session.count({ where: { userId: fixture.userId } }),
    1
  );
  assert.equal(
    (
      await database.authenticationChallenge.findUniqueOrThrow({
        where: { id: fixture.challengeId },
      })
    ).status,
    "CONSUMED"
  );
});

test("concurrent activation claims consume one credential and create one membership", async () => {
  const fixture = await createActivationFixture(database);
  const now = new Date();
  const outcomes = await Promise.allSettled([
    claimActivationCredential(database, { ...fixture, now }),
    claimActivationCredential(database, { ...fixture, now }),
  ]);

  assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(outcomes.filter(({ status }) => status === "rejected").length, 1);
  assert.equal(
    await database.tournamentMembership.count({
      where: { userId: fixture.userId, tournamentId: fixture.tournamentId },
    }),
    1
  );
  const credential = await database.activationCredential.findUniqueOrThrow({
    where: { id: fixture.credentialId },
  });
  assert.equal(credential.status, "CONSUMED");
  assert.equal(credential.encryptedCiphertext, null);
});
