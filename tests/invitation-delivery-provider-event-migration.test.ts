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

function providerEventMigrationDirectory() {
  const directory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_invitation_delivery_provider_events")
  );
  assert.ok(directory, "InvitationDeliveryProviderEvent migration was not created");
  return directory;
}

function providerEventMigrationSql() {
  return readFileSync(
    join(migrationsRoot, providerEventMigrationDirectory(), "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeProviderEvents(database: TestSqliteDatabase) {
  const providerEventDirectory = providerEventMigrationDirectory();
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === providerEventDirectory) break;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function insertHistoricalFixture(database: TestSqliteDatabase) {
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
    .prepare(
      `INSERT INTO "TeamMember" (id, teamId, name)
       VALUES ('member-x', 'team-x', 'Member X')`
    )
    .run();
  database.prepare(`INSERT INTO "User" (id, updatedAt) VALUES ('user-x', ?)`).run(createdAt);
  database
    .prepare(
      `INSERT INTO "TournamentMembership" (
        id, userId, tournamentId, role, updatedAt
      ) VALUES ('membership-x', 'user-x', 'tournament-x', 'ADMIN', ?)`
    )
    .run(createdAt);
  database
    .prepare(
      `INSERT INTO "TournamentIdentity" (
        id, tournamentId, type, teamMemberId, contactEmail, updatedAt
      ) VALUES (
        'identity-x', 'tournament-x', 'PARTICIPANT', 'member-x',
        'member@example.test', ?
      )`
    )
    .run(createdAt);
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
  database
    .prepare(
      `INSERT INTO "InvitationDeliveryAttempt" (
        id, activationCredentialId, recipientEmail, status, createdAt, updatedAt,
        acceptedAt, providerName, providerMessageId
      ) VALUES (
        'attempt-x', 'credential-x', 'member@example.test', 'ACCEPTED', ?, ?, ?,
        'resend', 'email-x'
      )`
    )
    .run(createdAt, createdAt, createdAt);
}

function snapshotExistingTables(database: TestSqliteDatabase) {
  const tables = database
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`
    )
    .all() as { name: string }[];

  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      database.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(),
    ])
  );
}

function insertProviderEvent(
  database: TestSqliteDatabase,
  values: {
    id: string;
    providerEventId: string;
    outcome?: string;
    providerName?: string;
    providerEventType?: string;
    attemptId?: string | null;
  }
) {
  database
    .prepare(
      `INSERT INTO "InvitationDeliveryProviderEvent" (
        id, providerName, providerEventId, providerEventType,
        invitationDeliveryAttemptId, receivedAt, processedAt, processingOutcome
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      values.id,
      values.providerName ?? "resend",
      values.providerEventId,
      values.providerEventType ?? "email.sent",
      values.attemptId === undefined ? "attempt-x" : values.attemptId,
      createdAt,
      createdAt,
      values.outcome ?? "APPLIED"
    );
}

test("provider-event migration deploys with durable replay and restrictive history invariants", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-provider-event-fresh-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    assert.equal(deployCommittedMigrations(repositoryRoot, testDatabase).status, 0);
    insertHistoricalFixture(database);

    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    assert.ok(
      tables.some(({ name }) => name === "InvitationDeliveryProviderEvent")
    );

    for (const [index, outcome] of [
      "APPLIED",
      "IGNORED",
      "UNMATCHED",
      "CONFLICT",
    ].entries()) {
      insertProviderEvent(database, {
        id: `event-${index}`,
        providerEventId: `svix-${index}`,
        outcome,
        attemptId: outcome === "UNMATCHED" ? null : "attempt-x",
      });
    }

    assert.throws(
      () =>
        insertProviderEvent(database, {
          id: "duplicate-event",
          providerEventId: "svix-0",
        }),
      /UNIQUE constraint failed/
    );
    assert.throws(
      () =>
        insertProviderEvent(database, {
          id: "invalid-outcome",
          providerEventId: "svix-invalid-outcome",
          outcome: "PENDING",
        }),
      /CHECK constraint failed/
    );
    for (const values of [
      { providerName: "   ", providerEventId: "svix-empty-provider" },
      { providerEventId: "   " },
      { providerEventId: "svix-empty-type", providerEventType: "   " },
    ]) {
      assert.throws(
        () => insertProviderEvent(database, { id: crypto.randomUUID(), ...values }),
        /CHECK constraint failed/
      );
    }
    assert.throws(
      () =>
        database
          .prepare(`DELETE FROM "InvitationDeliveryAttempt" WHERE id = 'attempt-x'`)
          .run(),
      /FOREIGN KEY constraint failed/
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("provider-event migration is additive and does not backfill or mutate history", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-provider-event-upgrade-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    applyMigrationsBeforeProviderEvents(database);
    insertHistoricalFixture(database);
    const before = snapshotExistingTables(database);
    const sql = providerEventMigrationSql();

    assert.doesNotMatch(sql, /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|ALTER\s+TABLE)\b/im);
    database.exec(sql);

    for (const [table, rows] of Object.entries(before)) {
      assert.deepEqual(
        database.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
        rows,
        `${table} changed during additive provider-event migration`
      );
    }
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM "InvitationDeliveryProviderEvent"`
          )
          .get() as { count: number }
      ).count,
      0
    );
    assert.equal(
      (
        database
          .prepare(`SELECT rankingFormulaVersion FROM "Tournament"`)
          .get() as { rankingFormulaVersion: string }
      ).rankingFormulaVersion,
      "legacy_v1"
    );
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});
