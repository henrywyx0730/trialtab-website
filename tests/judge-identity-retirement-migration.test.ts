import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  createDisposableTestDatabase,
  type TestSqliteDatabase,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const migrationsRoot = join(repositoryRoot, "prisma", "migrations");
const retirementMigration = "20261116000000_add_judge_identity_retirement";
const postgresqlMigration = join(
  repositoryRoot,
  "prisma",
  "postgresql",
  "migrations",
  "0003_add_judge_identity_retirement",
  "migration.sql"
);

function sql(directory: string) {
  return readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8");
}

function applyMigrationsBeforeRetirement(database: TestSqliteDatabase) {
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === retirementMigration) break;
    if (!/^\d/.test(directory)) continue;
    database.exec(sql(directory));
  }
}

function seedPreRetirementState(database: TestSqliteDatabase) {
  database.exec(`
    INSERT INTO "Tournament" (id, name, rounds, format) VALUES ('t', 'T', 4, '4v4');
    INSERT INTO "Team" (id, tournamentId, teamNumber) VALUES ('team', 't', '1');
    INSERT INTO "TeamMember" (id, teamId, name) VALUES ('member', 'team', 'Member');
    INSERT INTO "User" (id, createdAt, updatedAt)
    VALUES ('user', '2032-01-02 03:04:05', '2032-01-02 03:04:05');
    INSERT INTO "Judge" (id, tournamentId, name, accessCode)
    VALUES ('judge-claimed', 't', 'Claimed', 'a'), ('judge-pending', 't', 'Pending', 'b');
    INSERT INTO "TournamentIdentity" (
      id, tournamentId, type, claimedByUserId, judgeId, teamMemberId,
      contactEmail, claimedAt, createdAt, updatedAt
    ) VALUES
      ('identity-claimed', 't', 'JUDGE', 'user', 'judge-claimed', NULL,
       'claimed@example.test', '2032-01-02 03:04:05', '2032-01-01 00:00:00', '2032-01-02 03:04:05'),
      ('identity-pending', 't', 'JUDGE', NULL, 'judge-pending', NULL,
       'pending@example.test', NULL, '2032-01-01 00:00:00', '2032-01-01 00:00:00'),
      ('identity-member', 't', 'PARTICIPANT', NULL, NULL, 'member',
       'member@example.test', NULL, '2032-01-01 00:00:00', '2032-01-01 00:00:00');
    INSERT INTO "ActivationCredential" (
      id, tournamentIdentityId, verifier, encryptionKeyVersion, status,
      createdAt, updatedAt, expiresAt, revokedAt, revocationReason
    ) VALUES (
      'credential-pending', 'identity-pending', zeroblob(32), 'v1', 'REVOKED',
      '2032-01-01 00:00:00', '2032-01-01 00:00:00', '2032-01-08 00:00:00',
      '2032-01-01 01:00:00', 'Duplicate'
    );
    INSERT INTO "InvitationDeliveryAttempt" (
      id, activationCredentialId, recipientEmail, status, createdAt, updatedAt,
      acceptedAt, deliveredAt, providerName, providerMessageId
    ) VALUES (
      'attempt-pending', 'credential-pending', 'pending@example.test', 'DELIVERED',
      '2032-01-01 00:00:00', '2032-01-01 00:00:00', '2032-01-01 00:00:01',
      '2032-01-01 00:00:02', 'resend', 'msg-1'
    );
  `);
}

const selectIdentities = `
  SELECT id, tournamentId, type, claimedByUserId, judgeId, teamMemberId,
         contactEmail, claimedAt, createdAt, updatedAt
  FROM "TournamentIdentity" ORDER BY id
`;

test("the SQLite retirement migration preserves every identity, credential, and delivery row", () => {
  const temporary = createDisposableTestDatabase("trialtab-identity-retirement-");
  try {
    const database = temporary.openDatabase();
    database.exec("PRAGMA foreign_keys = ON");
    applyMigrationsBeforeRetirement(database);
    seedPreRetirementState(database);
    const identitiesBefore = database.prepare(selectIdentities).all();
    const credentialsBefore = database
      .prepare('SELECT * FROM "ActivationCredential" ORDER BY id')
      .all();
    const attemptsBefore = database
      .prepare('SELECT * FROM "InvitationDeliveryAttempt" ORDER BY id')
      .all();

    database.exec(sql(retirementMigration));

    assert.deepEqual(database.prepare(selectIdentities).all(), identitiesBefore);
    assert.deepEqual(
      database
        .prepare('SELECT retiredAt, retiredJudgeName FROM "TournamentIdentity"')
        .all(),
      identitiesBefore.map(() => ({ retiredAt: null, retiredJudgeName: null }))
    );
    assert.deepEqual(
      database.prepare('SELECT * FROM "ActivationCredential" ORDER BY id').all(),
      credentialsBefore
    );
    assert.deepEqual(
      database.prepare('SELECT * FROM "InvitationDeliveryAttempt" ORDER BY id').all(),
      attemptsBefore
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      (database.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number })
        .foreign_keys,
      1
    );
    assert.deepEqual(
      database
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'index' AND tbl_name = 'TournamentIdentity' AND name NOT LIKE 'sqlite_%'
           ORDER BY name`
        )
        .all()
        .map((row) => (row as { name: string }).name),
      [
        "TournamentIdentity_claimedByUserId_tournamentId_type_key",
        "TournamentIdentity_judgeId_key",
        "TournamentIdentity_teamMemberId_key",
      ]
    );

    // The credential still references its identity; RESTRICT still applies.
    assert.throws(() =>
      database.exec(`DELETE FROM "TournamentIdentity" WHERE id = 'identity-pending'`)
    );
    assert.throws(() =>
      database.exec(`DELETE FROM "Judge" WHERE id = 'judge-pending'`)
    );

    // Retiring the unclaimed identity detaches it; the Judge can then go.
    database.exec(`
      UPDATE "TournamentIdentity"
      SET judgeId = NULL, retiredAt = '2032-02-01 00:00:00', retiredJudgeName = 'Pending'
      WHERE id = 'identity-pending';
      DELETE FROM "Judge" WHERE id = 'judge-pending';
    `);
    assert.equal(
      (
        database
          .prepare(`SELECT count(*) AS count FROM "ActivationCredential" WHERE tournamentIdentityId = 'identity-pending'`)
          .get() as { count: number }
      ).count,
      1
    );

    // A claimed identity cannot be retired, and a retired one cannot be claimed.
    assert.throws(() =>
      database.exec(`
        UPDATE "TournamentIdentity"
        SET judgeId = NULL, retiredAt = '2032-02-01 00:00:00', retiredJudgeName = 'Claimed'
        WHERE id = 'identity-claimed'
      `)
    );
    assert.throws(() =>
      database.exec(`
        UPDATE "TournamentIdentity"
        SET claimedByUserId = 'user', claimedAt = '2032-02-02 00:00:00'
        WHERE id = 'identity-pending'
      `)
    );
    assert.throws(() =>
      database.exec(`
        UPDATE "TournamentIdentity" SET retiredJudgeName = ' ' WHERE id = 'identity-pending'
      `)
    );
    assert.throws(() =>
      database.exec(`
        UPDATE "TournamentIdentity" SET retiredAt = '2032-02-01 00:00:00', retiredJudgeName = 'x'
        WHERE id = 'identity-member'
      `)
    );
    database.close();
  } finally {
    temporary.cleanup();
  }
});

test("the SQLite and PostgreSQL retirement CHECKs encode the same rule", () => {
  const sqlite = sql(retirementMigration);
  const postgresql = readFileSync(postgresqlMigration, "utf8");
  for (const source of [sqlite, postgresql]) {
    assert.match(source, /"TournamentIdentity_type_target_check"/);
    assert.match(source, /"retiredAt"/);
    assert.match(source, /"retiredJudgeName"/);
    // The retired branch requires an unclaimed, Judge-less JUDGE identity.
    assert.match(
      source,
      /"type" = 'JUDGE'\s+AND "judgeId" IS NULL\s+AND "teamMemberId" IS NULL\s+AND "claimedByUserId" IS NULL\s+AND "claimedAt" IS NULL\s+AND "retiredAt" IS NOT NULL\s+AND "retiredJudgeName" IS NOT NULL/
    );
    assert.doesNotMatch(source, /ON DELETE CASCADE|DELETE FROM|DROP TABLE "(?!TournamentIdentity")/);
  }
  assert.match(postgresql, /DROP CONSTRAINT "TournamentIdentity_type_target_check"/);
  assert.doesNotMatch(postgresql, /DROP TABLE/);
});
