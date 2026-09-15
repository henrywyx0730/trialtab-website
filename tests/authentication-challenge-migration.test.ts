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
const createdAt = "2026-09-14T00:00:00.000Z";
const beforeExpiresAt = "2026-09-14T00:09:59.000Z";
const expiresAt = "2026-09-14T00:10:00.000Z";
let verifierSeed = 1;

function challengeMigrationDirectory() {
  const directory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_authentication_challenges")
  );
  assert.ok(directory, "AuthenticationChallenge migration was not created");
  return directory;
}

function challengeMigrationSql() {
  return readFileSync(
    join(migrationsRoot, challengeMigrationDirectory(), "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeChallenge(database: TestSqliteDatabase) {
  const challengeDirectory = challengeMigrationDirectory();
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === challengeDirectory) break;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

type ChallengeValues = {
  id: string;
  selector: string;
  purpose: string;
  normalizedEmail: string;
  userId: string | null;
  verifier: Buffer;
  verifierKeyVersion: string;
  failedAttempts: number;
  status: string;
  consumedAt: string | null;
  invalidatedAt: string | null;
  invalidationReason: string | null;
  createdAt: string;
  expiresAt: string;
};

function challengeValues(
  id: string,
  overrides: Partial<ChallengeValues> = {}
): ChallengeValues {
  const seed = verifierSeed++ % 255;
  return {
    id,
    selector: Buffer.alloc(16, seed).toString("base64url"),
    purpose: "SIGN_IN",
    normalizedEmail: "active@example.com",
    userId: "user-active",
    verifier: Buffer.alloc(32, seed),
    verifierKeyVersion: "test-v1",
    failedAttempts: 0,
    status: "ACTIVE",
    consumedAt: null,
    invalidatedAt: null,
    invalidationReason: null,
    createdAt,
    expiresAt,
    ...overrides,
  };
}

function insertChallenge(database: TestSqliteDatabase, values: ChallengeValues) {
  database
    .prepare(
      `INSERT INTO "AuthenticationChallenge" (
        id, selector, purpose, normalizedEmail, userId, verifier,
        verifierKeyVersion, failedAttempts, status, createdAt, updatedAt,
        expiresAt, consumedAt, invalidatedAt, invalidationReason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      values.id,
      values.selector,
      values.purpose,
      values.normalizedEmail,
      values.userId,
      values.verifier,
      values.verifierKeyVersion,
      values.failedAttempts,
      values.status,
      values.createdAt,
      values.createdAt,
      values.expiresAt,
      values.consumedAt,
      values.invalidatedAt,
      values.invalidationReason
    );
}

function seedUsers(database: TestSqliteDatabase) {
  database
    .prepare(
      `INSERT INTO "User" (id, status, createdAt, updatedAt)
       VALUES ('user-active', 'ACTIVE', ?, ?), ('user-other', 'ACTIVE', ?, ?)`
    )
    .run(createdAt, createdAt, createdAt, createdAt);
}

test("fresh migrations create AuthenticationChallenge and enforce static invariants", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-auth-challenge-fresh-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    assert.equal(deployCommittedMigrations(repositoryRoot, testDatabase).status, 0);
    seedUsers(database);

    insertChallenge(database, challengeValues("active"));
    assert.throws(
      () =>
        insertChallenge(
          database,
          challengeValues("duplicate-active", {
            selector: Buffer.alloc(16, 90).toString("base64url"),
            purpose: "ACCOUNT_ESTABLISHMENT",
            userId: null,
          })
        ),
      /UNIQUE constraint failed/
    );

    database
      .prepare(
        `UPDATE "AuthenticationChallenge"
         SET status = 'INVALIDATED', invalidatedAt = ?, invalidationReason = 'REPLACED'
         WHERE id = 'active'`
      )
      .run(createdAt);
    insertChallenge(database, challengeValues("replacement"));
    insertChallenge(
      database,
      challengeValues("other-email", {
        normalizedEmail: "other@example.com",
        userId: "user-other",
      })
    );
    insertChallenge(
      database,
      challengeValues("consumed-history", {
        normalizedEmail: "history@example.com",
        status: "CONSUMED",
        consumedAt: beforeExpiresAt,
      })
    );
    insertChallenge(
      database,
      challengeValues("max-attempt-history", {
        normalizedEmail: "max@example.com",
        failedAttempts: 5,
        status: "INVALIDATED",
        invalidatedAt: expiresAt,
        invalidationReason: "MAX_ATTEMPTS",
      })
    );
    insertChallenge(
      database,
      challengeValues("expired-history", {
        normalizedEmail: "expired@example.com",
        status: "EXPIRED",
      })
    );

    const invalidRows = [
      challengeValues("bad-purpose", { purpose: "RECOVERY" }),
      challengeValues("bad-status", { status: "VERIFIED" }),
      challengeValues("negative-attempts", { failedAttempts: -1 }),
      challengeValues("too-many-attempts", { failedAttempts: 6 }),
      challengeValues("active-at-max", { failedAttempts: 5 }),
      challengeValues("bad-expiry", { expiresAt: createdAt }),
      challengeValues("short-verifier", { verifier: Buffer.alloc(31) }),
      challengeValues("empty-selector", { selector: "" }),
      challengeValues("bad-selector", { selector: "not+a+base64url-value" }),
      challengeValues("empty-email", { normalizedEmail: "" }),
      challengeValues("mixed-case-email", { normalizedEmail: "User@example.com" }),
      challengeValues("empty-key-version", { verifierKeyVersion: "" }),
      challengeValues("signin-without-user", { userId: null }),
      challengeValues("establishment-with-user", {
        purpose: "ACCOUNT_ESTABLISHMENT",
      }),
      challengeValues("consumed-without-time", { status: "CONSUMED" }),
      challengeValues("consumed-at-expiry", {
        status: "CONSUMED",
        consumedAt: expiresAt,
      }),
      challengeValues("active-with-consumed-time", { consumedAt: expiresAt }),
      challengeValues("invalidated-without-reason", {
        status: "INVALIDATED",
        invalidatedAt: expiresAt,
      }),
      challengeValues("replaced-with-five-attempts", {
        failedAttempts: 5,
        status: "INVALIDATED",
        invalidatedAt: expiresAt,
        invalidationReason: "REPLACED",
      }),
      challengeValues("max-reason-before-five", {
        failedAttempts: 4,
        status: "INVALIDATED",
        invalidatedAt: expiresAt,
        invalidationReason: "MAX_ATTEMPTS",
      }),
      challengeValues("expired-with-invalidation", {
        status: "EXPIRED",
        invalidatedAt: expiresAt,
        invalidationReason: "REPLACED",
      }),
      challengeValues("missing-user", { userId: "not-a-user" }),
    ];

    for (const values of invalidRows) {
      assert.throws(
        () => insertChallenge(database, values),
        `${values.id} should violate a database invariant`
      );
    }

    assert.throws(
      () => database.prepare(`DELETE FROM "User" WHERE id = 'user-active'`).run(),
      /FOREIGN KEY constraint failed/
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

function seedHistoricalFixture(database: TestSqliteDatabase) {
  database
    .prepare(
      `INSERT INTO "Tournament" (id, name, rounds, format, rankingFormulaVersion)
       VALUES ('tournament-x', 'NUMT 2026 Summer', 4, '4v4', 'legacy_v1')`
    )
    .run();
  database
    .prepare(
      `INSERT INTO "Team" (id, tournamentId, teamNumber, name)
       VALUES ('team-x', 'tournament-x', '1', 'Legacy Team')`
    )
    .run();
  database
    .prepare(
      `INSERT INTO "TeamMember" (id, teamId, name)
       VALUES ('member-x', 'team-x', 'Legacy Member')`
    )
    .run();
  database
    .prepare(
      `INSERT INTO "UserAccount" (
        id, tournamentId, role, name, email, accessCode, teamId
      ) VALUES (
        'legacy-account', 'tournament-x', 'TEAM', 'Legacy Account',
        'legacy@example.test', 'legacy-code', 'team-x'
      )`
    )
    .run();
  database
    .prepare(
      `INSERT INTO "User" (id, status, createdAt, updatedAt)
       VALUES ('user-x', 'ACTIVE', ?, ?)`
    )
    .run(createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "UserEmail" (
        id, userId, displayEmail, normalizedEmail, verifiedAt, isPrimary,
        createdAt, updatedAt
      ) VALUES (
        'email-x', 'user-x', 'User@Example.test', 'user@example.test', ?, 1, ?, ?
      )`
    )
    .run(createdAt, createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "TournamentMembership" (
        id, userId, tournamentId, role, createdAt, updatedAt
      ) VALUES ('membership-x', 'user-x', 'tournament-x', 'ADMIN', ?, ?)`
    )
    .run(createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "TournamentIdentity" (
        id, tournamentId, type, teamMemberId, contactEmail, createdAt, updatedAt
      ) VALUES (
        'identity-x', 'tournament-x', 'PARTICIPANT', 'member-x',
        'invitation@example.test', ?, ?
      )`
    )
    .run(createdAt, createdAt);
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
      "2026-09-15T00:00:00.000Z"
    );
  database
    .prepare(
      `INSERT INTO "InvitationDeliveryAttempt" (
        id, activationCredentialId, recipientEmail, status, createdAt, updatedAt,
        acceptedAt, providerName, providerMessageId
      ) VALUES (
        'attempt-x', 'credential-x', 'delivery@example.test', 'ACCEPTED', ?, ?, ?,
        'resend', 'email-x'
      )`
    )
    .run(createdAt, createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "InvitationDeliveryProviderEvent" (
        id, providerName, providerEventId, providerEventType,
        invitationDeliveryAttemptId, receivedAt, processedAt, processingOutcome
      ) VALUES (
        'event-x', 'resend', 'svix-x', 'email.sent', 'attempt-x', ?, ?, 'APPLIED'
      )`
    )
    .run(createdAt, createdAt);
}

function snapshotExistingTables(database: TestSqliteDatabase) {
  const tables = database
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name <> '_prisma_migrations'
         AND name <> 'AuthenticationChallenge'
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

test("challenge migration is additive and preserves all representative history", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-auth-challenge-upgrade-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    applyMigrationsBeforeChallenge(database);
    seedHistoricalFixture(database);
    const before = snapshotExistingTables(database);
    const migrationSql = challengeMigrationSql();

    assert.doesNotMatch(
      migrationSql,
      /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|INSERT\s+INTO|ALTER\s+TABLE|RENAME)\b/im
    );
    database.exec(migrationSql);

    for (const [table, rows] of Object.entries(before)) {
      assert.deepEqual(
        database.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
        rows,
        `${table} changed during AuthenticationChallenge migration`
      );
    }
    assert.equal(
      (
        database
          .prepare(`SELECT COUNT(*) AS count FROM "AuthenticationChallenge"`)
          .get() as { count: number }
      ).count,
      0
    );
    assert.equal(
      (
        database
          .prepare(`SELECT rankingFormulaVersion FROM "Tournament" WHERE id = 'tournament-x'`)
          .get() as { rankingFormulaVersion: string }
      ).rankingFormulaVersion,
      "legacy_v1"
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});
