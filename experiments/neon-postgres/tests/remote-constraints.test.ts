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

let database: PrismaClient;

before(() => {
  database = createPocClient();
});

after(async () => {
  await database.$disconnect();
});

test("the runtime client uses the pooled connection after direct migration deployment", async () => {
  const result = await database.$queryRaw<Array<{ database: string }>>`
    SELECT current_database()::text AS database
  `;
  assert.match(result[0]?.database ?? "", /^trialtab_poc_/);

  const migrationCount = await database.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*)::bigint AS count
    FROM "_prisma_migrations"
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
  `;
  assert.equal(Number(migrationCount[0]?.count), 2);
});

test("partial unique indexes reject duplicate active or primary records", async () => {
  const challenge = await createChallengeFixture(database);
  const now = new Date();

  await database.userEmail.create({
    data: {
      userId: challenge.userId,
      displayEmail: `primary-${randomUUID()}@example.test`,
      normalizedEmail: `primary-${randomUUID()}@example.test`,
      verifiedAt: now,
      isPrimary: true,
      createdAt: now,
      updatedAt: now,
    },
  });
  await assert.rejects(
    database.userEmail.create({
      data: {
        userId: challenge.userId,
        displayEmail: `second-${randomUUID()}@example.test`,
        normalizedEmail: `second-${randomUUID()}@example.test`,
        verifiedAt: now,
        isPrimary: true,
        createdAt: now,
        updatedAt: now,
      },
    })
  );

  await assert.rejects(
    database.authenticationChallenge.create({
      data: {
        selector: randomBytes(16).toString("base64url"),
        purpose: "SIGN_IN",
        normalizedEmail: challenge.normalizedEmail,
        userId: challenge.userId,
        verifier: randomBytes(32),
        verifierKeyVersion: "poc-v1",
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 600_000),
      },
    })
  );

  const activation = await createActivationFixture(database);
  await assert.rejects(
    database.activationCredential.create({
      data: {
        tournamentIdentityId: activation.identityId,
        verifier: randomBytes(32),
        encryptedCiphertext: randomBytes(28),
        encryptionIv: randomBytes(12),
        authenticationTag: randomBytes(16),
        encryptionKeyVersion: "poc-v1",
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 600_000),
      },
    })
  );
});

test("lifecycle and snapshot CHECK constraints reject invalid states", async () => {
  const now = new Date();
  await assert.rejects(
    database.user.create({
      data: {
        id: `disabled_${randomUUID()}`,
        status: "DISABLED",
        disabledAt: null,
        createdAt: now,
        updatedAt: now,
      },
    })
  );

  const fixture = await createBallotFixture(database);
  await assert.rejects(
    database.ballot.update({
      where: { id: fixture.ballotId },
      data: { lifecycleStatus: "SUBMITTED", submitted: false },
    })
  );
  await assert.rejects(
    database.ballotRevision.create({
      data: {
        ballotId: fixture.ballotId,
        revisionNumber: 2,
        actorUserId: fixture.judgeUserId,
        actorRole: "JUDGE",
        action: "REOPENED",
        lifecycleStatus: "REOPENED",
        reason: null,
        snapshotVersion: 1,
        snapshotJson: "{}",
      },
    })
  );
  await assert.rejects(
    database.ballotRevision.create({
      data: {
        ballotId: fixture.ballotId,
        revisionNumber: 2,
        actorUserId: fixture.judgeUserId,
        actorRole: "JUDGE",
        action: "REOPENED_SAVED",
        lifecycleStatus: "REOPENED",
        snapshotVersion: 1,
        snapshotJson: "{}",
      },
    })
  );
});

test("composite ownership prevents cross-Pairing Ballots", async () => {
  const fixture = await createBallotFixture(database);
  const otherPairing = await database.pairing.create({
    data: {
      tournamentId: fixture.tournamentId,
      roundNumber: 2,
      prosecutionId: fixture.prosecutionId,
      defenseId: fixture.defenseId,
      room: "202",
    },
  });

  await assert.rejects(
    database.ballot.create({
      data: {
        pairingId: otherPairing.id,
        judgeAssignmentId: fixture.assignmentId,
        judgeName: "Wrong Pairing",
        provenance: "JUDGE_ONLINE",
        lifecycleStatus: "DRAFT",
        submitted: false,
      },
    })
  );
});

test("restrictive ownership and history foreign keys prevent destructive deletes", async () => {
  const fixture = await createBallotFixture(database);
  await assert.rejects(
    database.judgeAssignment.delete({ where: { id: fixture.assignmentId } })
  );
  await assert.rejects(
    database.ballot.delete({ where: { id: fixture.ballotId } })
  );
  await assert.rejects(
    database.user.delete({ where: { id: fixture.judgeUserId } })
  );
});
