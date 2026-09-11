import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
  type TestSqliteDatabase,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const migrationsRoot = join(repositoryRoot, "prisma", "migrations");
const createdAt = "2026-08-26T00:00:00.000Z";
const expiresAt = "2026-08-27T00:00:00.000Z";
const historicalTables = [
  "Tournament",
  "Team",
  "Pairing",
  "Ballot",
  "Score",
  "Judge",
  "JudgeConflict",
  "TeamMember",
  "RoundRoleAssignment",
  "JudgeAssignment",
  "AwardNomination",
  "UserAccount",
  "User",
  "TournamentMembership",
  "TournamentIdentity",
  "ActivationCredential",
] as const;

function deliveryMigrationDirectory() {
  const directory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_invitation_delivery_tracking_foundation")
  );
  assert.ok(directory, "InvitationDeliveryAttempt migration was not created");
  return directory;
}

function deliveryMigrationSql() {
  return readFileSync(
    join(migrationsRoot, deliveryMigrationDirectory(), "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeDelivery(database: TestSqliteDatabase) {
  const deliveryDirectory = deliveryMigrationDirectory();
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === deliveryDirectory) break;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function insertActivationFixture(database: TestSqliteDatabase) {
  database
    .prepare(
      `INSERT INTO "Tournament" (id, name, rounds, format, rankingFormulaVersion)
       VALUES ('tournament-x', 'NUMT 2026 Summer', 4, '4v4', 'legacy_v1')`
    )
    .run();
  database
    .prepare(
      `INSERT INTO "Team" (id, tournamentId, teamNumber)
       VALUES ('team-x', 'tournament-x', '1')`
    )
    .run();
  database
    .prepare(`INSERT INTO "TeamMember" (id, teamId, name) VALUES ('member-x', 'team-x', 'Member X')`)
    .run();
  database
    .prepare(
      `INSERT INTO "TournamentIdentity" (
        id, tournamentId, type, teamMemberId, contactEmail, updatedAt
      ) VALUES ('identity-x', 'tournament-x', 'PARTICIPANT', 'member-x', 'old@example.test', CURRENT_TIMESTAMP)`
    )
    .run();
  database
    .prepare(
      `INSERT INTO "ActivationCredential" (
        id, tournamentIdentityId, tokenFormatVersion, verifier,
        encryptedCiphertext, encryptionIv, authenticationTag,
        encryptionKeyVersion, status, createdAt, updatedAt, expiresAt
      ) VALUES (
        'credential-x', 'identity-x', 'N1', ?, ?, ?, ?, 'test-v1',
        'ACTIVE', ?, ?, ?
      )`
    )
    .run(
      Buffer.alloc(32, 1),
      Buffer.alloc(28, 2),
      Buffer.alloc(12, 3),
      Buffer.alloc(16, 4),
      createdAt,
      createdAt,
      expiresAt
    );
}

function insertAttempt(
  database: TestSqliteDatabase,
  values: {
    id: string;
    status?: string;
    recipientEmail?: string;
    acceptedAt?: string | null;
    deliveredAt?: string | null;
    failedAt?: string | null;
  }
) {
  database
    .prepare(
      `INSERT INTO "InvitationDeliveryAttempt" (
        id, activationCredentialId, recipientEmail, status, createdAt, updatedAt,
        acceptedAt, deliveredAt, failedAt
      ) VALUES (?, 'credential-x', ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      values.id,
      values.recipientEmail ?? "recipient@example.test",
      values.status ?? "PENDING",
      createdAt,
      createdAt,
      values.acceptedAt ?? null,
      values.deliveredAt ?? null,
      values.failedAt ?? null
    );
}

function snapshotHistoricalData(database: TestSqliteDatabase) {
  return Object.fromEntries(
    historicalTables.map((table) => [
      table,
      database.prepare(`SELECT * FROM "${table}" ORDER BY id`).all(),
    ])
  );
}

test("fresh delivery migration deploys and enforces independent attempt storage", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-invitation-delivery-fresh-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    assert.equal(deployCommittedMigrations(repositoryRoot, testDatabase).status, 0);
    insertActivationFixture(database);

    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    assert.ok(tables.some(({ name }) => name === "InvitationDeliveryAttempt"));

    insertAttempt(database, { id: "pending-1" });
    insertAttempt(database, { id: "pending-2" });
    insertAttempt(database, {
      id: "accepted-1",
      status: "ACCEPTED",
      acceptedAt: expiresAt,
    });
    insertAttempt(database, {
      id: "delivered-1",
      status: "DELIVERED",
      acceptedAt: expiresAt,
      deliveredAt: expiresAt,
    });
    insertAttempt(database, {
      id: "failed-1",
      status: "FAILED",
      failedAt: expiresAt,
    });

    const invalidRows = [
      { id: "empty-recipient", recipientEmail: "   " },
      { id: "invalid-status", status: "BOUNCED" },
      { id: "accepted-without-time", status: "ACCEPTED" },
      {
        id: "delivered-without-accepted",
        status: "DELIVERED",
        deliveredAt: expiresAt,
      },
      { id: "failed-without-time", status: "FAILED" },
      {
        id: "pending-with-time",
        status: "PENDING",
        acceptedAt: expiresAt,
      },
      {
        id: "delivered-and-failed",
        status: "DELIVERED",
        acceptedAt: expiresAt,
        deliveredAt: expiresAt,
        failedAt: expiresAt,
      },
    ];
    for (const invalidRow of invalidRows) {
      assert.throws(() => insertAttempt(database, invalidRow), /CHECK constraint failed/);
    }

    assert.throws(
      () => database.prepare(`DELETE FROM "ActivationCredential" WHERE id = 'credential-x'`).run(),
      /FOREIGN KEY constraint failed/
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("delivery migration is additive and does not backfill historical attempts", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-invitation-delivery-upgrade-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    applyMigrationsBeforeDelivery(database);
    insertActivationFixture(database);
    const before = snapshotHistoricalData(database);
    const sql = deliveryMigrationSql();
    assert.doesNotMatch(sql, /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|ALTER\s+TABLE)\b/im);
    database.exec(sql);

    assert.deepEqual(snapshotHistoricalData(database), before);
    assert.equal(
      (database.prepare(`SELECT COUNT(*) AS count FROM "InvitationDeliveryAttempt"`).get() as {
        count: number;
      }).count,
      0
    );
    assert.equal(
      (database.prepare(`SELECT rankingFormulaVersion FROM "Tournament"`).get() as {
        rankingFormulaVersion: string;
      }).rankingFormulaVersion,
      "legacy_v1"
    );
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});
