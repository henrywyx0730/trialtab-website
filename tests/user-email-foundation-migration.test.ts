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
const createdAt = "2026-09-13T00:00:00.000Z";
const disabledAt = "2026-09-13T01:00:00.000Z";
const expiresAt = "2026-09-14T00:00:00.000Z";

function userEmailMigrationDirectory() {
  const directory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_user_status_and_user_emails")
  );
  assert.ok(directory, "UserStatus/UserEmail migration was not created");
  return directory;
}

function userEmailMigrationSql() {
  return readFileSync(
    join(migrationsRoot, userEmailMigrationDirectory(), "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeUserEmail(database: TestSqliteDatabase) {
  const userEmailDirectory = userEmailMigrationDirectory();
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === userEmailDirectory) break;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function insertUser(
  database: TestSqliteDatabase,
  values: {
    id: string;
    status?: string;
    disabledAt?: string | null;
  }
) {
  database
    .prepare(
      `INSERT INTO "User" (id, status, disabledAt, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      values.id,
      values.status ?? "ACTIVE",
      values.disabledAt ?? null,
      createdAt,
      createdAt
    );
}

function insertUserEmail(
  database: TestSqliteDatabase,
  values: {
    id: string;
    userId: string;
    displayEmail: string;
    normalizedEmail: string;
    isPrimary?: number;
    verifiedAt?: string | null;
  }
) {
  database
    .prepare(
      `INSERT INTO "UserEmail" (
        id, userId, displayEmail, normalizedEmail, verifiedAt, isPrimary,
        createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      values.id,
      values.userId,
      values.displayEmail,
      values.normalizedEmail,
      values.verifiedAt === undefined ? createdAt : values.verifiedAt,
      values.isPrimary ?? 0,
      createdAt,
      createdAt
    );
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
      `INSERT INTO "User" (id, createdAt, updatedAt)
       VALUES ('user-x', ?, ?)`
    )
    .run(createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "TournamentMembership" (
        id, userId, tournamentId, role, createdAt, updatedAt
      ) VALUES (
        'membership-x', 'user-x', 'tournament-x', 'ADMIN', ?, ?
      )`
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
      expiresAt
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
         AND name <> 'User'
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

test("fresh migrations enforce User status and disabledAt consistency", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-user-email-status-fresh-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    assert.equal(deployCommittedMigrations(repositoryRoot, testDatabase).status, 0);

    database
      .prepare(
        `INSERT INTO "User" (id, createdAt, updatedAt)
         VALUES ('default-active', ?, ?)`
      )
      .run(createdAt, createdAt);
    assert.deepEqual(
      database
        .prepare(`SELECT status, disabledAt FROM "User" WHERE id = 'default-active'`)
        .get(),
      { status: "ACTIVE", disabledAt: null }
    );

    assert.throws(
      () => insertUser(database, { id: "invalid-status", status: "PENDING" }),
      /CHECK constraint failed/
    );
    assert.throws(
      () => insertUser(database, { id: "disabled-without-time", status: "DISABLED" }),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        insertUser(database, {
          id: "active-with-time",
          status: "ACTIVE",
          disabledAt,
        }),
      /CHECK constraint failed/
    );

    insertUser(database, {
      id: "disabled-valid",
      status: "DISABLED",
      disabledAt,
    });
    assert.deepEqual(
      database
        .prepare(`SELECT status, disabledAt FROM "User" WHERE id = 'disabled-valid'`)
        .get(),
      { status: "DISABLED", disabledAt }
    );
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("UserEmail enforces verified identifiers, uniqueness, and restrictive deletion", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-user-email-constraints-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    assert.equal(deployCommittedMigrations(repositoryRoot, testDatabase).status, 0);
    insertUser(database, { id: "user-a" });
    insertUser(database, { id: "user-b" });

    insertUserEmail(database, {
      id: "email-a-primary",
      userId: "user-a",
      displayEmail: "User@Example.com",
      normalizedEmail: "user@example.com",
      isPrimary: 1,
    });
    insertUserEmail(database, {
      id: "email-a-secondary-one",
      userId: "user-a",
      displayEmail: "user+one@example.com",
      normalizedEmail: "user+one@example.com",
    });
    insertUserEmail(database, {
      id: "email-a-secondary-two",
      userId: "user-a",
      displayEmail: "user+two@example.com",
      normalizedEmail: "user+two@example.com",
    });
    insertUserEmail(database, {
      id: "email-b-primary",
      userId: "user-b",
      displayEmail: "other@example.com",
      normalizedEmail: "other@example.com",
      isPrimary: 1,
    });

    database
      .prepare(
        `INSERT INTO "UserEmail" (
          id, userId, displayEmail, normalizedEmail, verifiedAt, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        "email-b-default-secondary",
        "user-b",
        "default@example.com",
        "default@example.com",
        createdAt,
        createdAt,
        createdAt
      );
    assert.equal(
      (
        database
          .prepare(
            `SELECT isPrimary FROM "UserEmail" WHERE id = 'email-b-default-secondary'`
          )
          .get() as { isPrimary: number }
      ).isPrimary,
      0
    );

    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "email-a-second-primary",
          userId: "user-a",
          displayEmail: "another@example.com",
          normalizedEmail: "another@example.com",
          isPrimary: 1,
        }),
      /UNIQUE constraint failed: UserEmail\.userId/
    );
    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "duplicate-for-same-user",
          userId: "user-a",
          displayEmail: "USER@example.com",
          normalizedEmail: "user@example.com",
        }),
      /UNIQUE constraint failed: UserEmail\.normalizedEmail/
    );
    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "duplicate-across-users",
          userId: "user-b",
          displayEmail: "USER@example.com",
          normalizedEmail: "user@example.com",
        }),
      /UNIQUE constraint failed: UserEmail\.normalizedEmail/
    );
    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "missing-verification",
          userId: "user-b",
          displayEmail: "missing@example.com",
          normalizedEmail: "missing@example.com",
          verifiedAt: null,
        }),
      /NOT NULL constraint failed: UserEmail\.verifiedAt/
    );
    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "invalid-boolean",
          userId: "user-b",
          displayEmail: "invalid@example.com",
          normalizedEmail: "invalid@example.com",
          isPrimary: 2,
        }),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "missing-user",
          userId: "not-a-user",
          displayEmail: "missing-user@example.com",
          normalizedEmail: "missing-user@example.com",
        }),
      /FOREIGN KEY constraint failed/
    );
    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "empty-display",
          userId: "user-b",
          displayEmail: " \t ",
          normalizedEmail: "empty-display@example.com",
        }),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        insertUserEmail(database, {
          id: "empty-normalized",
          userId: "user-b",
          displayEmail: "empty-normalized@example.com",
          normalizedEmail: " \t ",
        }),
      /CHECK constraint failed/
    );
    assert.throws(
      () => database.prepare(`DELETE FROM "User" WHERE id = 'user-a'`).run(),
      /FOREIGN KEY constraint failed/
    );
    assert.equal(
      (
        database
          .prepare(`SELECT COUNT(*) AS count FROM "UserEmail" WHERE userId = 'user-a'`)
          .get() as { count: number }
      ).count,
      3
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});

test("UserEmail permits historical users with no email or no primary email", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-user-email-optional-primary-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    assert.equal(deployCommittedMigrations(repositoryRoot, testDatabase).status, 0);
    insertUser(database, { id: "user-without-email" });
    insertUser(database, { id: "user-without-primary" });
    insertUserEmail(database, {
      id: "non-primary-one",
      userId: "user-without-primary",
      displayEmail: "one@example.com",
      normalizedEmail: "one@example.com",
    });
    insertUserEmail(database, {
      id: "non-primary-two",
      userId: "user-without-primary",
      displayEmail: "two@example.com",
      normalizedEmail: "two@example.com",
    });

    assert.equal(
      (database.prepare(`SELECT COUNT(*) AS count FROM "UserEmail"`).get() as {
        count: number;
      }).count,
      2
    );
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});

test("migration preserves history, defaults existing Users to ACTIVE, and performs no email backfill", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-user-email-upgrade-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    applyMigrationsBeforeUserEmail(database);
    insertHistoricalFixture(database);

    const beforeTables = snapshotExistingTables(database);
    const beforeUsers = database
      .prepare(`SELECT id, createdAt, updatedAt FROM "User" ORDER BY id`)
      .all();
    const migrationSql = userEmailMigrationSql();

    assert.doesNotMatch(
      migrationSql,
      /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|INSERT\s+INTO|ALTER\s+TABLE\s+"User"\s+RENAME)\b/im
    );
    assert.equal(
      [...migrationSql.matchAll(/ALTER\s+TABLE\s+"User"\s+ADD\s+COLUMN/gi)].length,
      2
    );
    database.exec(migrationSql);

    for (const [table, rows] of Object.entries(beforeTables)) {
      assert.deepEqual(
        database.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
        rows,
        `${table} changed during the UserEmail migration`
      );
    }
    assert.deepEqual(
      database
        .prepare(`SELECT id, createdAt, updatedAt FROM "User" ORDER BY id`)
        .all(),
      beforeUsers
    );
    assert.deepEqual(
      database.prepare(`SELECT id, status, disabledAt FROM "User" ORDER BY id`).all(),
      [{ id: "user-x", status: "ACTIVE", disabledAt: null }]
    );
    assert.equal(
      (database.prepare(`SELECT COUNT(*) AS count FROM "UserEmail"`).get() as {
        count: number;
      }).count,
      0
    );
    assert.equal(
      (
        database
          .prepare(`SELECT email, accessCode FROM "UserAccount" WHERE id = 'legacy-account'`)
          .get() as { email: string; accessCode: string }
      ).email,
      "legacy@example.test"
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT contactEmail FROM "TournamentIdentity" WHERE id = 'identity-x'`
          )
          .get() as { contactEmail: string }
      ).contactEmail,
      "invitation@example.test"
    );
    assert.equal(
      (
        database
          .prepare(`SELECT recipientEmail FROM "InvitationDeliveryAttempt" WHERE id = 'attempt-x'`)
          .get() as { recipientEmail: string }
      ).recipientEmail,
      "delivery@example.test"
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

  assert.equal(existsSync(testDatabase.directory), false);
});
