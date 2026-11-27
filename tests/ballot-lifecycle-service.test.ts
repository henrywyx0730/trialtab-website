import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { Prisma, PrismaClient } from "../app/generated/prisma/client";
import {
  BallotLifecycleError,
  createBallotLifecycleService,
  type BallotScoreInput,
} from "../lib/ballots/ballot-lifecycle";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

function completeScores(offset = 0): BallotScoreInput[] {
  const scores: BallotScoreInput[] = [
    { side: "P", category: "opening", slot: null, value: 8 + offset },
    { side: "D", category: "opening", slot: null, value: 7 },
    { side: "P", category: "closing", slot: null, value: 9 },
    { side: "D", category: "closing", slot: null, value: 8 },
  ];
  for (let slot = 1; slot <= 2; slot += 1) {
    scores.push(
      { side: "P", category: "direct_exam", slot, value: 8 },
      { side: "P", category: "witness_direct", slot, value: 8 },
      { side: "P", category: "witness_cross", slot, value: 7 },
      { side: "D", category: "cross_exam", slot, value: 7 },
      { side: "D", category: "direct_exam", slot, value: 8 },
      { side: "D", category: "witness_direct", slot, value: 8 },
      { side: "D", category: "witness_cross", slot, value: 7 },
      { side: "P", category: "cross_exam", slot, value: 7 }
    );
  }
  return scores;
}

function commentedScores(prefix: string, offset = 0): BallotScoreInput[] {
  return completeScores(offset).map((score) => ({
    ...score,
    comment: `${prefix} ${score.side} ${score.category} ${score.slot ?? "none"}`,
  }));
}

async function revokeJudgeAccess(database: PrismaClient) {
  await database.$transaction(
    async (transaction) => {
      await transaction.judgeAssignment.updateMany({
        where: { judgeId: "judge-a", status: "assigned" },
        data: { status: "membership_revoked" },
      });
      await transaction.tournamentMembership.deleteMany({
        where: {
          userId: "judge-user",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
  );
}

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-ballot-lifecycle-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
      { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({
    data: [
      { id: "judge-user" },
      { id: "other-judge-user" },
      { id: "admin-user" },
      { id: "foreign-admin-user" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      {
        id: "judge-membership",
        userId: "judge-user",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "other-judge-membership",
        userId: "other-judge-user",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "admin-membership",
        userId: "admin-user",
        tournamentId: "tournament-a",
        role: "ADMIN",
      },
      {
        id: "foreign-admin-membership",
        userId: "foreign-admin-user",
        tournamentId: "tournament-b",
        role: "ADMIN",
      },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
      { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202" },
    ],
  });
  await database.pairing.createMany({
    data: [
      {
        id: "pairing-a",
        tournamentId: "tournament-a",
        roundNumber: 1,
        prosecutionId: "team-a1",
        defenseId: "team-a2",
      },
      {
        id: "pairing-b",
        tournamentId: "tournament-b",
        roundNumber: 1,
        prosecutionId: "team-b1",
        defenseId: "team-b2",
      },
    ],
  });
  await database.judge.createMany({
    data: [
      {
        id: "judge-a",
        tournamentId: "tournament-a",
        name: "Judge A",
        accessCode: "legacy-a",
      },
      {
        id: "judge-a-other",
        tournamentId: "tournament-a",
        name: "Judge Other",
        accessCode: "legacy-other",
      },
    ],
  });
  const claimedAt = new Date("2032-01-02T03:04:05.000Z");
  await database.tournamentIdentity.createMany({
    data: [
      {
        id: "judge-identity",
        tournamentId: "tournament-a",
        type: "JUDGE",
        claimedByUserId: "judge-user",
        judgeId: "judge-a",
        claimedAt,
      },
      {
        id: "other-judge-identity",
        tournamentId: "tournament-a",
        type: "JUDGE",
        claimedByUserId: "other-judge-user",
        judgeId: "judge-a-other",
        claimedAt,
      },
    ],
  });
  await database.judgeAssignment.createMany({
    data: [
      {
        id: "assignment-a",
        pairingId: "pairing-a",
        judgeId: "judge-a",
        position: "SCORING",
        status: "assigned",
      },
      {
        id: "assignment-other",
        pairingId: "pairing-a",
        judgeId: "judge-a-other",
        position: "PRESIDING",
        status: "assigned",
      },
    ],
  });

  return {
    temporary,
    database,
    lifecycle: createBallotLifecycleService({ database }),
  };
}

async function fixture(run: (value: Fixture) => Promise<void>) {
  const value = await makeFixture();
  try {
    await run(value);
  } finally {
    await value.database.$disconnect();
    value.temporary.cleanup();
  }
}

async function rejectsWithCode(
  operation: Promise<unknown>,
  code: BallotLifecycleError["code"]
) {
  await assert.rejects(operation, (error) => {
    assert.ok(error instanceof BallotLifecycleError);
    assert.equal(error.code, code);
    return true;
  });
}

test("Judge draft, save, and submit use live assignment ownership and durable revisions", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: completeScores().slice(0, 2),
      awardNominations: [],
    });
    assert.equal(draft.ballot.lifecycleStatus, "DRAFT");
    assert.equal(draft.ballot.submitted, false);
    assert.equal(draft.ballot.provenance, "JUDGE_ONLINE");
    assert.equal(draft.ballot.judgeAssignmentId, "assignment-a");
    assert.equal(draft.revision.revisionNumber, 1);
    assert.equal(draft.revision.action, "DRAFT_SAVED");

    const saved = await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    assert.equal(saved.ballot.lifecycleStatus, "DRAFT");
    assert.equal(saved.revision.revisionNumber, 2);
    assert.equal(saved.revision.action, "DRAFT_SAVED");

    const submitted = await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 2,
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    assert.equal(submitted.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(submitted.ballot.submitted, true);
    assert.equal(submitted.revision.revisionNumber, 3);
    assert.equal(submitted.revision.action, "SUBMITTED");
    assert.equal(
      (await database.judgeAssignment.findUniqueOrThrow({
        where: { id: "assignment-a" },
      })).status,
      "submitted"
    );

    const snapshots = await database.ballotRevision.findMany({
      where: { ballotId: draft.ballot.id },
      orderBy: { revisionNumber: "asc" },
    });
    assert.equal(snapshots.length, 3);
    for (const revision of snapshots) {
      const snapshot = JSON.parse(revision.snapshotJson);
      assert.equal(typeof snapshot.ballot, "object");
      assert.ok(Array.isArray(snapshot.scores));
      assert.ok(Array.isArray(snapshot.awardNominations));
    }

    await rejectsWithCode(
      lifecycle.saveJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 3,
        judgeName: "Judge A",
        scores: completeScores(1),
        awardNominations: [],
      }),
      "INVALID_TRANSITION"
    );
  }));

test("per-score comments remain ballot-owned through draft, reopen, and resubmission", () =>
  fixture(async ({ database, lifecycle }) => {
    const judgeA = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: commentedScores("Judge A draft"),
      awardNominations: [],
    });
    const judgeB = await lifecycle.createJudgeDraft({
      userId: "other-judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge Other",
      scores: commentedScores("Judge B draft"),
      awardNominations: [],
    });
    await lifecycle.submitJudgeBallot({
      userId: "other-judge-user",
      ballotId: judgeB.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge Other",
      scores: commentedScores("Judge B draft"),
      awardNominations: [],
    });

    await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: judgeA.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: commentedScores("Judge A submitted"),
      awardNominations: [],
    });
    await lifecycle.reopenSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: judgeA.ballot.id,
      expectedRevisionNumber: 2,
      reason: "Judge requested a comment correction",
    });
    await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: judgeA.ballot.id,
      expectedRevisionNumber: 3,
      judgeName: "Judge A",
      scores: commentedScores("Judge A reopened"),
      awardNominations: [],
    });
    await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: judgeA.ballot.id,
      expectedRevisionNumber: 4,
      judgeName: "Judge A",
      scores: commentedScores("Judge A final"),
      awardNominations: [],
    });

    const [storedA, storedB, latestARevision] = await Promise.all([
      database.ballot.findUniqueOrThrow({
        where: { id: judgeA.ballot.id },
        include: { scores: true },
      }),
      database.ballot.findUniqueOrThrow({
        where: { id: judgeB.ballot.id },
        include: { scores: true },
      }),
      database.ballotRevision.findFirstOrThrow({
        where: { ballotId: judgeA.ballot.id },
        orderBy: { revisionNumber: "desc" },
      }),
    ]);

    assert.equal(storedA.lifecycleStatus, "SUBMITTED");
    assert.ok(
      storedA.scores.every((score) => score.comment?.startsWith("Judge A final"))
    );
    assert.ok(
      storedB.scores.every((score) => score.comment?.startsWith("Judge B draft"))
    );
    const snapshot = JSON.parse(latestARevision.snapshotJson);
    assert.ok(
      snapshot.scores.every((score: { comment: string | null }) =>
        score.comment?.startsWith("Judge A final")
      )
    );
    assert.equal(storedA.prosecutionTotal, storedB.prosecutionTotal);
    assert.equal(storedA.defenseTotal, storedB.defenseTotal);
  }));

test("Judge submission requires a complete valid score structure", () =>
  fixture(async ({ lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: [],
      awardNominations: [],
    });
    await rejectsWithCode(
      lifecycle.submitJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "Judge A",
        scores: completeScores().slice(0, -1),
        awardNominations: [],
      }),
      "INVALID_SCORING"
    );
  }));

test("award nominations allow one student per rank and one rank per student", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: [],
      awardNominations: [],
    });
    const nomination = (
      category: "attorney" | "witness",
      rank: number,
      studentName: string,
      side: "P" | "D" = "P"
    ) => ({ category, rank, studentName, side });
    const rejected = [
      // The same rank twice in one category.
      [nomination("attorney", 1, "Alice"), nomination("attorney", 1, "Bea", "D")],
      // Six copies of one nomination.
      Array.from({ length: 6 }, () => nomination("attorney", 1, "Alice")),
      // The same student at two ranks of one category (names are trimmed).
      [nomination("attorney", 1, "Alice"), nomination("attorney", 2, " Alice ")],
    ];
    for (const awardNominations of rejected) {
      await rejectsWithCode(
        lifecycle.submitJudgeBallot({
          userId: "judge-user",
          ballotId: draft.ballot.id,
          expectedRevisionNumber: 1,
          judgeName: "Judge A",
          scores: completeScores(),
          awardNominations,
        }),
        "INVALID_INPUT"
      );
    }
    assert.equal(await database.awardNomination.count({ where: { ballotId: draft.ballot.id } }), 0);

    // One student may hold an attorney and a witness nomination.
    const submitted = await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [
        nomination("attorney", 1, "Alice"),
        nomination("attorney", 2, "Bea", "D"),
        nomination("witness", 1, "Alice"),
      ],
    });
    assert.equal(submitted.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(await database.awardNomination.count({ where: { ballotId: draft.ballot.id } }), 3);
  }));

test("concurrent Judge draft creation cannot create duplicate online Ballots", () =>
  fixture(async ({ database, lifecycle }) => {
    const attempts = await Promise.allSettled([
      lifecycle.createJudgeDraft({
        userId: "judge-user",
        pairingId: "pairing-a",
        judgeName: "Judge A",
        scores: [],
        awardNominations: [],
      }),
      lifecycle.createJudgeDraft({
        userId: "judge-user",
        pairingId: "pairing-a",
        judgeName: "Judge A",
        scores: [],
        awardNominations: [],
      }),
    ]);

    assert.equal(attempts.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(attempts.filter(({ status }) => status === "rejected").length, 1);
    assert.equal(
      await database.ballot.count({
        where: { judgeAssignmentId: "assignment-a", pairingId: "pairing-a" },
      }),
      1
    );
  }));

test("ADMIN reopening excludes the Ballot until its owning Judge resubmits", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });

    const reopened = await lifecycle.reopenSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 2,
      reason: "Judge reported a transcription issue",
    });
    assert.equal(reopened.ballot.lifecycleStatus, "REOPENED");
    assert.equal(reopened.ballot.submitted, false);
    assert.equal(reopened.revision.action, "REOPENED");
    const reopenedEnvelope = JSON.parse(reopened.revision.snapshotJson);
    assert.equal(reopenedEnvelope.before.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(reopenedEnvelope.after.ballot.lifecycleStatus, "REOPENED");

    const saved = await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 3,
      judgeName: "Judge A",
      scores: completeScores(1),
      awardNominations: [],
    });
    assert.equal(saved.revision.action, "REOPENED_SAVED");
    assert.equal(saved.ballot.lifecycleStatus, "REOPENED");

    const resubmitted = await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 4,
      judgeName: "Judge A",
      scores: completeScores(1),
      awardNominations: [],
    });
    assert.equal(resubmitted.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(resubmitted.revision.revisionNumber, 5);
    assert.equal(await database.ballotRevision.count({ where: { ballotId: draft.ballot.id } }), 5);
  }));

test("ADMIN reopening retries the complete Serializable transaction after P2034", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "ignored",
      scores: [],
      awardNominations: [],
    });
    const submitted = await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "ignored",
      scores: completeScores(),
      awardNominations: [],
    });

    let serializableAttempts = 0;
    const retryingDatabase = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== "$transaction") {
          return Reflect.get(target, property, receiver);
        }
        return async (
          operation: Parameters<PrismaClient["$transaction"]>[0],
          options?: { isolationLevel?: Prisma.TransactionIsolationLevel }
        ) => {
          if (options?.isolationLevel === "Serializable") {
            serializableAttempts += 1;
            if (serializableAttempts === 1) {
              throw Object.assign(new Error("serialization conflict"), {
                code: "P2034",
              });
            }
          }
          return database.$transaction(operation as never, options as never);
        };
      },
    });
    const retryingLifecycle = createBallotLifecycleService({
      database: retryingDatabase,
    });

    const reopened = await retryingLifecycle.reopenSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: submitted.ballot.id,
      expectedRevisionNumber: 2,
      reason: "Retry the full reopen transaction",
    });
    assert.equal(serializableAttempts, 2);
    assert.equal(reopened.ballot.lifecycleStatus, "REOPENED");
    assert.equal(reopened.revision.revisionNumber, 3);
  }));

test("nested PostgreSQL serialization failures map to CONCURRENT_MODIFICATION", () =>
  fixture(async ({ database }) => {
    const nestedConflict = Object.assign(new Error("serialization failure"), {
      name: "DriverAdapterError",
      cause: { kind: "TransactionWriteConflict", originalCode: "40001" },
    });
    const failingDatabase = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== "$transaction") {
          return Reflect.get(target, property, receiver);
        }
        return async () => {
          throw nestedConflict;
        };
      },
    });
    const failingLifecycle = createBallotLifecycleService({
      database: failingDatabase,
    });
    await rejectsWithCode(
      failingLifecycle.deleteBallotAsAdmin({
        userId: "admin-user",
        ballotId: "unused-because-transaction-throws",
      }),
      "CONCURRENT_MODIFICATION"
    );
  }));

test("ADMIN cannot reopen a submitted Ballot for a Judge without live access", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: commentedScores("Judge draft before revocation"),
      awardNominations: [],
    });
    await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: commentedScores("Judge submitted before revocation"),
      awardNominations: [],
    });
    await database.tournamentMembership.delete({
      where: { id: "judge-membership" },
    });

    await rejectsWithCode(
      lifecycle.reopenSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 2,
        reason: "Must not restore revoked Judge authority",
      }),
      "INVALID_TRANSITION"
    );

    const [ballot, assignment, revisionCount] = await Promise.all([
      database.ballot.findUniqueOrThrow({ where: { id: draft.ballot.id } }),
      database.judgeAssignment.findUniqueOrThrow({
        where: { id: "assignment-a" },
      }),
      database.ballotRevision.count({ where: { ballotId: draft.ballot.id } }),
    ]);
    assert.equal(ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(ballot.submitted, true);
    assert.equal(assignment.status, "submitted");
    assert.equal(revisionCount, 2);
  }));

test("reopen racing access revocation never restores editable Judge authority", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: commentedScores("Reopen race draft"),
      awardNominations: [],
    });
    await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: commentedScores("Reopen race submitted"),
      awardNominations: [],
    });

    await Promise.allSettled([
      lifecycle.reopenSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 2,
        reason: "Race access revocation",
      }),
      revokeJudgeAccess(database),
    ]);

    const [membershipCount, assignment, ballot, revisions] = await Promise.all([
      database.tournamentMembership.count({
        where: {
          userId: "judge-user",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
      }),
      database.judgeAssignment.findUniqueOrThrow({
        where: { id: "assignment-a" },
      }),
      database.ballot.findUniqueOrThrow({ where: { id: draft.ballot.id } }),
      database.ballotRevision.count({ where: { ballotId: draft.ballot.id } }),
    ]);
    if (membershipCount === 0) {
      assert.notEqual(assignment.status, "assigned");
    }
    assert.ok(["SUBMITTED", "REOPENED"].includes(ballot.lifecycleStatus));
    assert.ok(revisions === 2 || revisions === 3);
  }));

test("submit racing access revocation preserves a linearized Ballot state", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: commentedScores("Submit race draft"),
      awardNominations: [],
    });

    await Promise.allSettled([
      lifecycle.submitJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "Judge A",
        scores: commentedScores("Submit race final"),
        awardNominations: [],
      }),
      revokeJudgeAccess(database),
    ]);

    const [membershipCount, assignment, ballot, revisions] = await Promise.all([
      database.tournamentMembership.count({
        where: {
          userId: "judge-user",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
      }),
      database.judgeAssignment.findUniqueOrThrow({
        where: { id: "assignment-a" },
      }),
      database.ballot.findUniqueOrThrow({ where: { id: draft.ballot.id } }),
      database.ballotRevision.count({ where: { ballotId: draft.ballot.id } }),
    ]);
    if (membershipCount === 0) {
      assert.notEqual(assignment.status, "assigned");
    }
    if (ballot.lifecycleStatus === "SUBMITTED") {
      assert.equal(ballot.submitted, true);
      assert.equal(assignment.status, "submitted");
      assert.equal(revisions, 2);
    } else {
      assert.equal(ballot.lifecycleStatus, "DRAFT");
      assert.equal(ballot.submitted, false);
      assert.equal(assignment.status, "membership_revoked");
      assert.equal(revisions, 1);
    }
  }));

test("ADMIN direct correction requires a reason and records complete before and after snapshots", () =>
  fixture(async ({ database, lifecycle }) => {
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: commentedScores("Paper original"),
      awardNominations: [],
    });
    assert.equal(created.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(created.revision.action, "SUBMITTED");

    await rejectsWithCode(
      lifecycle.correctSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: created.ballot.id,
        expectedRevisionNumber: 1,
        reason: "   ",
        judgeName: "Paper Judge",
        scores: commentedScores("Rejected correction", 1),
        awardNominations: [],
      }),
      "REASON_REQUIRED"
    );

    const corrected = await lifecycle.correctSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: created.ballot.id,
      expectedRevisionNumber: 1,
      reason: "Correct score copied from the signed paper ballot",
      judgeName: "Paper Judge",
      scores: commentedScores("Paper corrected", 1),
      awardNominations: [],
    });
    assert.equal(corrected.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(corrected.ballot.submitted, true);
    assert.equal(corrected.revision.action, "CORRECTED");
    const envelope = JSON.parse(corrected.revision.snapshotJson);
    assert.equal(envelope.before.ballot.prosecutionTotal + 1, envelope.after.ballot.prosecutionTotal);
    assert.equal(envelope.before.scores.length, completeScores().length);
    assert.equal(envelope.after.scores.length, completeScores().length);
    assert.ok(
      envelope.before.scores.every((score: { comment: string | null }) =>
        score.comment?.startsWith("Paper original")
      )
    );
    assert.ok(
      envelope.after.scores.every((score: { comment: string | null }) =>
        score.comment?.startsWith("Paper corrected")
      )
    );
    assert.equal(await database.ballotRevision.count({ where: { ballotId: created.ballot.id } }), 2);
  }));

test("ADMIN paper Ballots use correction rather than an unowned reopen path", () =>
  fixture(async ({ lifecycle }) => {
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });

    await rejectsWithCode(
      lifecycle.reopenSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: created.ballot.id,
        expectedRevisionNumber: 1,
        reason: "Cannot delegate this paper ballot to an unproven owner",
      }),
      "INVALID_TRANSITION"
    );
  }));

test("ADMIN can audit-correct a historical submitted Ballot without fabricating ownership", () =>
  fixture(async ({ database, lifecycle }) => {
    await database.ballot.create({
      data: {
        id: "historical-ballot",
        pairingId: "pairing-a",
        judgeName: "Historical Judge",
        provenance: "HISTORICAL_UNATTRIBUTED",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
        prosecutionTotal: 1,
        defenseTotal: 0,
        winnerTeamId: "team-a1",
        margin: 1,
      },
    });

    const corrected = await lifecycle.correctSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: "historical-ballot",
      expectedRevisionNumber: 0,
      reason: "Corrected from the signed historical paper ballot",
      judgeName: "Historical Judge",
      scores: completeScores(),
      awardNominations: [],
    });

    assert.equal(corrected.ballot.provenance, "HISTORICAL_UNATTRIBUTED");
    assert.equal(corrected.ballot.judgeAssignmentId, null);
    assert.equal(corrected.revision.revisionNumber, 1);
    assert.equal(corrected.revision.action, "CORRECTED");
  }));

test("revision insertion failure rolls back every scoring change", () =>
  fixture(async ({ database, lifecycle }) => {
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });
    const before = await database.ballot.findUniqueOrThrow({
      where: { id: created.ballot.id },
      include: { scores: { orderBy: { id: "asc" } }, awardNominations: true },
    });
    await database.$executeRawUnsafe(`
      CREATE TRIGGER reject_ballot_revision
      BEFORE INSERT ON BallotRevision
      BEGIN
        SELECT RAISE(ABORT, 'revision unavailable');
      END
    `);

    await assert.rejects(
      lifecycle.correctSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: created.ballot.id,
        expectedRevisionNumber: 1,
        reason: "Must roll back",
        judgeName: "Changed",
        scores: completeScores(1),
        awardNominations: [],
      })
    );
    const after = await database.ballot.findUniqueOrThrow({
      where: { id: created.ballot.id },
      include: { scores: { orderBy: { id: "asc" } }, awardNominations: true },
    });
    assert.deepEqual(after, before);
    assert.equal(await database.ballotRevision.count({ where: { ballotId: created.ballot.id } }), 1);
  }));

test("optimistic revision sequencing prevents stale and concurrent overwrites", () =>
  fixture(async ({ database, lifecycle }) => {
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });
    const attempts = await Promise.allSettled([
      lifecycle.correctSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: created.ballot.id,
        expectedRevisionNumber: 1,
        reason: "Correction A",
        judgeName: "Paper Judge",
        scores: completeScores(1),
        awardNominations: [],
      }),
      lifecycle.correctSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: created.ballot.id,
        expectedRevisionNumber: 1,
        reason: "Correction B",
        judgeName: "Paper Judge",
        scores: completeScores(2),
        awardNominations: [],
      }),
    ]);
    assert.equal(attempts.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(attempts.filter(({ status }) => status === "rejected").length, 1);
    assert.equal(await database.ballotRevision.count({ where: { ballotId: created.ballot.id } }), 2);
  }));

test("live assignment, identity, membership, and tournament ownership are revalidated", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: [],
      awardNominations: [],
    });

    await rejectsWithCode(
      lifecycle.saveJudgeBallot({
        userId: "other-judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "Other Judge",
        scores: [],
        awardNominations: [],
      }),
      "BALLOT_NOT_FOUND"
    );
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "cancelled" },
    });
    await rejectsWithCode(
      lifecycle.saveJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "Judge A",
        scores: [],
        awardNominations: [],
      }),
      "FORBIDDEN"
    );

    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "assigned" },
    });
    await database.tournamentRoleGrant.delete({
      where: { membershipId_role: { membershipId: "judge-membership", role: "JUDGE" } },
    });
    await rejectsWithCode(
      lifecycle.saveJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "Judge A",
        scores: [],
        awardNominations: [],
      }),
      "FORBIDDEN"
    );

    await database.tournamentRoleGrant.create({
      data: { membershipId: "judge-membership", role: "JUDGE" },
    });
    await database.tournamentIdentity.update({
      where: { id: "judge-identity" },
      data: { claimedByUserId: null, claimedAt: null },
    });
    await rejectsWithCode(
      lifecycle.saveJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "Judge A",
        scores: [],
        awardNominations: [],
      }),
      "FORBIDDEN"
    );

    await rejectsWithCode(
      lifecycle.createAdminPaperBallot({
        userId: "admin-user",
        pairingId: "pairing-b",
        judgeName: "Foreign",
        scores: completeScores(),
        awardNominations: [],
      }),
      "BALLOT_NOT_FOUND"
    );
  }));

test("committed Ballots cannot be deleted through lifecycle operations", () =>
  fixture(async ({ database, lifecycle }) => {
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });
    await rejectsWithCode(
      lifecycle.deleteBallotAsAdmin({
        userId: "admin-user",
        ballotId: created.ballot.id,
      }),
      "COMMITTED_HISTORY"
    );
    assert.equal(await database.ballot.count({ where: { id: created.ballot.id } }), 1);
  }));

// Independent Comments persistence: a draft keeps Comments whose scores are not
// entered yet (value NULL, never zero); submission still requires every score.
function commentOnlyDraft(): BallotScoreInput[] {
  return [
    { side: "P", category: "opening", slot: null, value: null, comment: "  Opening feedback before scoring.  " },
    { side: "D", category: "closing", slot: null, value: 6, comment: null },
    // Neither a score nor a Comment: nothing to store.
    { side: "D", category: "opening", slot: null, value: null, comment: "   " },
  ];
}

test("a draft saves Comments without scores and scores without Comments, never counting a blank as zero", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: commentOnlyDraft(),
      awardNominations: [],
    });
    const stored = await database.ballot.findUniqueOrThrow({
      where: { id: draft.ballot.id },
      include: { scores: { orderBy: { side: "asc" } } },
    });
    assert.deepEqual(
      stored.scores.map(({ side, category, value, comment }) => ({ side, category, value, comment })),
      [
        { side: "D", category: "closing", value: 6, comment: null },
        { side: "P", category: "opening", value: null, comment: "Opening feedback before scoring." },
      ]
    );
    // Draft totals are never stored, so a missing score cannot become zero.
    assert.equal(stored.prosecutionTotal, null);
    assert.equal(stored.defenseTotal, null);
    assert.equal(stored.winnerTeamId, null);
    const snapshot = JSON.parse(
      (await database.ballotRevision.findFirstOrThrow({ where: { ballotId: draft.ballot.id } })).snapshotJson
    );
    assert.deepEqual(
      snapshot.scores.find((score: { category: string; side: string }) => score.side === "P" && score.category === "opening"),
      { side: "P", category: "opening", slot: null, value: null, comment: "Opening feedback before scoring." }
    );

    // Scoring the item later keeps the saved Comment; editing a Comment keeps the score.
    await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: [
        { side: "P", category: "opening", slot: null, value: 9, comment: "Opening feedback before scoring." },
        { side: "D", category: "closing", slot: null, value: 6, comment: "Closing comment added later." },
      ],
      awardNominations: [],
    });
    const rescored = await database.score.findMany({ where: { ballotId: draft.ballot.id }, orderBy: { side: "asc" } });
    assert.deepEqual(
      rescored.map(({ side, value, comment }) => ({ side, value, comment })),
      [
        { side: "D", value: 6, comment: "Closing comment added later." },
        { side: "P", value: 9, comment: "Opening feedback before scoring." },
      ]
    );

    // Submission rejects any missing score, and the draft is left untouched.
    await rejectsWithCode(
      lifecycle.submitJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 2,
        judgeName: "Judge A",
        scores: completeScores().map((score, index) =>
          index === 0 ? { ...score, value: null, comment: "Still unscored" } : score
        ),
        awardNominations: [],
      }),
      "INVALID_SCORING"
    );
    const afterRejected = await database.ballot.findUniqueOrThrow({
      where: { id: draft.ballot.id },
      include: { scores: true },
    });
    assert.equal(afterRejected.lifecycleStatus, "DRAFT");
    assert.equal(afterRejected.scores.length, 2);

    const submitted = await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 2,
      judgeName: "Judge A",
      scores: commentedScores("Final"),
      awardNominations: [],
    });
    assert.equal(submitted.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(submitted.ballot.prosecutionTotal, 77);
    assert.equal(submitted.ballot.defenseTotal, 75);
    assert.ok(submitted.ballot.scores.every((score) => score.value !== null));
  }));

test("clearing or replacing a Comment never changes a score, and Comment-only rows never change award nominations", () =>
  fixture(async ({ database, lifecycle }) => {
    const awards = [
      { category: "attorney" as const, rank: 1, studentName: "Alice", side: "P" as const },
      { category: "witness" as const, rank: 1, studentName: "Bea", side: "D" as const },
    ];
    const awardRows = async (ballotId: string) =>
      (
        await database.awardNomination.findMany({
          where: { ballotId },
          orderBy: [{ category: "asc" }, { rank: "asc" }],
        })
      ).map(({ teamId, studentName, category, side, rank, points }) => ({
        teamId,
        studentName,
        category,
        side,
        rank,
        points,
      }));
    const scoreRows = async (ballotId: string) =>
      (
        await database.score.findMany({
          where: { ballotId },
          orderBy: [{ side: "asc" }, { category: "asc" }, { slot: "asc" }],
        })
      ).map(({ side, category, slot, value, comment }) => ({ side, category, slot, value, comment }));

    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: commentOnlyDraft(),
      awardNominations: awards,
    });
    // Compare draft saves with draft saves: a new draft stores award points
    // without a winner bonus, while a later draft save derives one from the
    // partial scores (unchanged behavior; submission recalculates points).
    await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: commentOnlyDraft(),
      awardNominations: awards,
    });
    const awardsWithCommentOnlyRow = await awardRows(draft.ballot.id);
    assert.equal(awardsWithCommentOnlyRow.length, 2);

    // Replace the scored item's Comment and clear the unscored item's Comment.
    // The score is kept; the Comment-only row has nothing left and is removed.
    await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 2,
      judgeName: "Judge A",
      scores: [
        { side: "P", category: "opening", slot: null, value: null, comment: "" },
        { side: "D", category: "closing", slot: null, value: 6, comment: "Replaced closing comment." },
      ],
      awardNominations: awards,
    });
    assert.deepEqual(await scoreRows(draft.ballot.id), [
      { side: "D", category: "closing", slot: null, value: 6, comment: "Replaced closing comment." },
    ]);
    // Award nominations are identical with or without the Comment-only row.
    assert.deepEqual(await awardRows(draft.ballot.id), awardsWithCommentOnlyRow);

    // Clearing the scored item's Comment keeps its score.
    await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 3,
      judgeName: "Judge A",
      scores: [{ side: "D", category: "closing", slot: null, value: 6, comment: "   " }],
      awardNominations: awards,
    });
    assert.deepEqual(await scoreRows(draft.ballot.id), [
      { side: "D", category: "closing", slot: null, value: 6, comment: null },
    ]);
    const stored = await database.ballot.findUniqueOrThrow({ where: { id: draft.ballot.id } });
    assert.equal(stored.lifecycleStatus, "DRAFT");
    assert.equal(stored.prosecutionTotal, null);
    assert.equal(stored.defenseTotal, null);
  }));

test("a reopened Ballot may hold unscored Comments while editing but resubmits only when complete", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    await lifecycle.reopenSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 2,
      reason: "Judge wants to rescore the opening",
    });
    const partial = completeScores().map((score, index) =>
      index === 0 ? { ...score, value: null, comment: "Rethinking this score." } : score
    );
    const saved = await lifecycle.saveJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 3,
      judgeName: "Judge A",
      scores: partial,
      awardNominations: [],
    });
    assert.equal(saved.ballot.lifecycleStatus, "REOPENED");
    assert.equal(saved.ballot.prosecutionTotal, null);
    assert.equal(
      (await database.score.findFirstOrThrow({ where: { ballotId: draft.ballot.id, side: "P", category: "opening" } })).value,
      null
    );
    await rejectsWithCode(
      lifecycle.submitJudgeBallot({
        userId: "judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 4,
        judgeName: "Judge A",
        scores: partial,
        awardNominations: [],
      }),
      "INVALID_SCORING"
    );
    const resubmitted = await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 4,
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    assert.equal(resubmitted.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(resubmitted.ballot.prosecutionTotal, 77);
  }));

test("ADMIN paper entry and corrections never accept a missing score", () =>
  fixture(async ({ lifecycle }) => {
    const withBlank = completeScores().map((score, index) =>
      index === 0 ? { ...score, value: null, comment: "No score" } : score
    );
    await rejectsWithCode(
      lifecycle.createAdminPaperBallot({
        userId: "admin-user",
        pairingId: "pairing-a",
        judgeName: "Paper Judge",
        scores: withBlank,
        awardNominations: [],
      }),
      "INVALID_SCORING"
    );
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });
    await rejectsWithCode(
      lifecycle.correctSubmittedBallotAsAdmin({
        userId: "admin-user",
        ballotId: created.ballot.id,
        expectedRevisionNumber: 1,
        reason: "Typo",
        judgeName: "Paper Judge",
        scores: withBlank,
        awardNominations: [],
      }),
      "INVALID_SCORING"
    );
    // undefined is not an explicit "no score" and is rejected everywhere.
    await rejectsWithCode(
      lifecycle.createJudgeDraft({
        userId: "judge-user",
        pairingId: "pairing-a",
        judgeName: "Judge A",
        scores: [{ side: "P", category: "opening", slot: null, value: undefined as unknown as null }],
        awardNominations: [],
      }),
      "INVALID_SCORING"
    );
  }));

function scoresWithoutComments(offset = 0): BallotScoreInput[] {
  return completeScores(offset).map(({ side, category, slot, value }) => ({
    side,
    category,
    slot,
    value,
  }));
}

test("ADMIN correction keeps General Comments, score Comments and awards it was not sent", () =>
  fixture(async ({ database, lifecycle }) => {
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: commentedScores("Judge wrote"),
      awardNominations: [
        { category: "attorney", side: "P", rank: 1, studentName: "Alice" },
        { category: "witness", side: "D", rank: 2, studentName: "Bob" },
      ],
      generalComments: "Both teams were well prepared.",
    });
    assert.equal(created.ballot.winnerTeamId, "team-a1");

    // Scores without a comment key and no awards or General Comments, as the
    // Championship page and the Paper Ballot correction send them. The new
    // scores flip the winner to the defense.
    const corrected = await lifecycle.correctSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: created.ballot.id,
      expectedRevisionNumber: 1,
      reason: "Prosecution opening was copied wrong",
      judgeName: "Paper Judge",
      scores: scoresWithoutComments(-3),
    });

    assert.equal(corrected.ballot.generalComments, "Both teams were well prepared.");
    assert.equal(corrected.ballot.winnerTeamId, "team-a2");
    assert.equal(corrected.ballot.scores.length, completeScores().length);
    for (const score of corrected.ballot.scores) {
      assert.equal(
        score.comment,
        `Judge wrote ${score.side} ${score.category} ${score.slot ?? "none"}`
      );
    }
    const awards = await database.awardNomination.findMany({
      where: { ballotId: created.ballot.id },
      orderBy: { category: "asc" },
    });
    assert.deepEqual(
      awards.map(({ category, side, rank, studentName, points }) => ({
        category,
        side,
        rank,
        studentName,
        points,
      })),
      [
        // Rank points stay; the winner bonus follows the corrected winner.
        { category: "attorney", side: "P", rank: 1, studentName: "Alice", points: 4 },
        { category: "witness", side: "D", rank: 2, studentName: "Bob", points: 4 },
      ]
    );
  }));

test("ADMIN correction still clears General Comments, score Comments and awards sent empty", () =>
  fixture(async ({ lifecycle }) => {
    const created = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: commentedScores("Judge wrote"),
      awardNominations: [
        { category: "attorney", side: "P", rank: 1, studentName: "Alice" },
      ],
      generalComments: "Remove me",
    });

    const corrected = await lifecycle.correctSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: created.ballot.id,
      expectedRevisionNumber: 1,
      reason: "Clear feedback entered on the wrong ballot",
      judgeName: "Paper Judge",
      scores: completeScores().map((score) => ({ ...score, comment: null })),
      awardNominations: [],
      generalComments: null,
    });

    assert.equal(corrected.ballot.generalComments, null);
    assert.ok(corrected.ballot.scores.every((score) => score.comment === null));
    assert.equal(corrected.ballot.awardNominations.length, 0);
  }));

test("a second submitted paper Ballot from the same Judge on one pairing is refused", () =>
  fixture(async ({ database, lifecycle }) => {
    await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });

    await rejectsWithCode(
      lifecycle.createAdminPaperBallot({
        userId: "admin-user",
        pairingId: "pairing-a",
        judgeName: "  paper   JUDGE ",
        scores: completeScores(1),
        awardNominations: [],
      }),
      "DUPLICATE_JUDGE_BALLOT"
    );

    // Other Judges on the same pairing and the same Judge elsewhere still work.
    await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Second Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });
    await database.pairing.create({
      data: {
        id: "pairing-a-round-2",
        tournamentId: "tournament-a",
        roundNumber: 2,
        prosecutionId: "team-a2",
        defenseId: "team-a1",
      },
    });
    await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a-round-2",
      judgeName: "Paper Judge",
      scores: completeScores(),
      awardNominations: [],
    });
    assert.equal(await database.ballot.count({ where: { pairingId: "pairing-a" } }), 2);
  }));

test("a paper Ballot cannot double count a Judge's submitted online Ballot but may replace a reopened one", () =>
  fixture(async ({ database, lifecycle }) => {
    const draft = await lifecycle.createJudgeDraft({
      userId: "judge-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    await lifecycle.submitJudgeBallot({
      userId: "judge-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });

    await rejectsWithCode(
      lifecycle.createAdminPaperBallot({
        userId: "admin-user",
        pairingId: "pairing-a",
        judgeName: "Judge A",
        scores: completeScores(),
        awardNominations: [],
      }),
      "DUPLICATE_JUDGE_BALLOT"
    );

    await lifecycle.reopenSubmittedBallotAsAdmin({
      userId: "admin-user",
      ballotId: draft.ballot.id,
      expectedRevisionNumber: 2,
      reason: "Judge left before resubmitting",
    });
    const replacement = await lifecycle.createAdminPaperBallot({
      userId: "admin-user",
      pairingId: "pairing-a",
      judgeName: "Judge A",
      scores: completeScores(),
      awardNominations: [],
    });
    assert.equal(replacement.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(
      await database.ballot.count({
        where: { pairingId: "pairing-a", lifecycleStatus: "SUBMITTED" },
      }),
      1
    );
  }));

test("a double-submitted paper Ballot is stored once", () =>
  fixture(async ({ database, lifecycle }) => {
    const submit = () =>
      lifecycle.createAdminPaperBallot({
        userId: "admin-user",
        pairingId: "pairing-a",
        judgeName: "Paper Judge",
        scores: completeScores(),
        awardNominations: [],
      });
    const results = await Promise.allSettled([submit(), submit()]);

    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = results.find((result) => result.status === "rejected");
    assert.ok(rejected && rejected.status === "rejected");
    assert.ok(rejected.reason instanceof BallotLifecycleError);
    assert.equal(rejected.reason.code, "DUPLICATE_JUDGE_BALLOT");
    assert.equal(await database.ballot.count({ where: { pairingId: "pairing-a" } }), 1);
  }));
