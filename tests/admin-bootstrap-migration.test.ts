import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
  type TestSqliteDatabase,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const migrationsRoot = join(repositoryRoot, "prisma", "migrations");
const migration = "20260918000000_add_first_admin_bootstrap";
const createdAt = "2030-01-02T03:04:05.000Z";
const expiresAt = "2030-01-02T03:34:05.000Z";
const sessionIdle = "2030-01-02T15:04:05.000Z";
const sessionAbsolute = "2030-01-16T03:04:05.000Z";

function migrationSql() {
  return readFileSync(join(migrationsRoot, migration, "migration.sql"), "utf8");
}

function applyMigrationsBeforeBootstrap(database: TestSqliteDatabase) {
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === migration) break;
    if (!/^\d/.test(directory)) continue;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function insertGrant(
  database: TestSqliteDatabase,
  input: {
    id: string;
    tournamentId?: string;
    normalizedEmail?: string;
    selectorVerifier?: Buffer;
    status?: string;
    consumedAt?: string | null;
    resultingUserId?: string | null;
    createdAt?: string;
    expiresAt?: string;
  }
) {
  database
    .prepare(
      `INSERT INTO "AdminBootstrapGrant" (
        id, tournamentId, normalizedEmail, selectorVerifier, status,
        createdAt, updatedAt, expiresAt, consumedAt, resultingUserId
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.id,
      input.tournamentId ?? "tournament-1",
      input.normalizedEmail ?? "admin@example.test",
      input.selectorVerifier ?? Buffer.alloc(32, input.id.length),
      input.status ?? "ACTIVE",
      input.createdAt ?? createdAt,
      input.createdAt ?? createdAt,
      input.expiresAt ?? expiresAt,
      input.consumedAt ?? null,
      input.resultingUserId ?? null
    );
}

function insertChallenge(
  database: TestSqliteDatabase,
  input: { id: string; purpose: string; email: string; userId: string | null }
) {
  database
    .prepare(
      `INSERT INTO "AuthenticationChallenge" (
        id, selector, purpose, normalizedEmail, userId, verifier,
        verifierKeyVersion, createdAt, updatedAt, expiresAt
      ) VALUES (?, ?, ?, ?, ?, ?, 'test-v1', ?, ?, ?)`
    )
    .run(
      input.id,
      Buffer.alloc(16, input.id.length).toString("base64url"),
      input.purpose,
      input.email,
      input.userId,
      Buffer.alloc(32, input.id.length),
      createdAt,
      createdAt,
      expiresAt
    );
}

test("fresh bootstrap migration enforces grant and challenge invariants", () => {
  const temporary = createDisposableTestDatabase("numt-admin-bootstrap-fresh-");
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    assert.equal(deployCommittedMigrations(repositoryRoot, temporary).status, 0);
    assert.equal(
      readdirSync(migrationsRoot).filter((entry) => /^\d/.test(entry)).length,
      26
    );
    database
      .prepare(
        `INSERT INTO "Tournament" (id, name, rounds, format)
         VALUES ('tournament-1', 'Tournament 1', 4, '4v4'),
                ('tournament-2', 'Tournament 2', 4, '4v4')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "User" (id, createdAt, updatedAt)
         VALUES ('user-1', ?, ?), ('user-2', ?, ?)`
      )
      .run(createdAt, createdAt, createdAt, createdAt);

    insertGrant(database, { id: "active-1" });
    assert.throws(
      () =>
        insertGrant(database, {
          id: "active-duplicate",
          normalizedEmail: "other@example.test",
          selectorVerifier: Buffer.alloc(32, 90),
        }),
      /UNIQUE constraint failed/
    );
    insertGrant(database, {
      id: "active-other-tournament",
      tournamentId: "tournament-2",
      selectorVerifier: Buffer.alloc(32, 91),
    });
    database
      .prepare(
        `UPDATE "AdminBootstrapGrant" SET status = 'EXPIRED', updatedAt = ?
         WHERE id = 'active-1'`
      )
      .run(expiresAt);
    insertGrant(database, {
      id: "active-replacement",
      selectorVerifier: Buffer.alloc(32, 92),
    });
    database
      .prepare(
        `UPDATE "AdminBootstrapGrant"
         SET status = 'CONSUMED', consumedAt = ?, resultingUserId = 'user-1', updatedAt = ?
         WHERE id = 'active-replacement'`
      )
      .run(createdAt, createdAt);

    for (const invalid of [
      { id: "bad-status", status: "REVOKED" },
      { id: "bad-verifier", selectorVerifier: Buffer.alloc(31) },
      { id: "empty-email", normalizedEmail: "" },
      { id: "mixed-email", normalizedEmail: "Admin@example.test" },
      { id: "bad-expiry", expiresAt: createdAt },
      { id: "active-consumed", consumedAt: createdAt },
      { id: "consumed-no-user", status: "CONSUMED", consumedAt: createdAt },
      { id: "expired-user", status: "EXPIRED", resultingUserId: "user-1" },
      { id: "missing-tournament", tournamentId: "missing" },
    ]) {
      assert.throws(() =>
        insertGrant(database, {
          tournamentId: "tournament-1",
          selectorVerifier: Buffer.alloc(32, invalid.id.length + 120),
          ...invalid,
        })
      );
    }

    insertChallenge(database, {
      id: "bootstrap-new",
      purpose: "ADMIN_BOOTSTRAP",
      email: "new@example.test",
      userId: null,
    });
    insertChallenge(database, {
      id: "bootstrap-existing",
      purpose: "ADMIN_BOOTSTRAP",
      email: "existing@example.test",
      userId: "user-1",
    });
    assert.throws(() =>
      insertChallenge(database, {
        id: "unsupported-purpose",
        purpose: "RECOVERY",
        email: "recovery@example.test",
        userId: null,
      })
    );

    assert.throws(
      () =>
        database
          .prepare(`DELETE FROM "Tournament" WHERE id = 'tournament-1'`)
          .run(),
      /FOREIGN KEY constraint failed/
    );
    assert.throws(
      () => database.prepare(`DELETE FROM "User" WHERE id = 'user-1'`).run(),
      /FOREIGN KEY constraint failed/
    );
    assert.deepEqual(database.prepare("PRAGMA integrity_check").all(), [
      { integrity_check: "ok" },
    ]);
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    temporary.cleanup();
  }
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
        'legacy-x', 'tournament-x', 'TEAM', 'Legacy',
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
      ) VALUES ('email-x', 'user-x', 'User@Example.test',
        'user@example.test', ?, 1, ?, ?)`
    )
    .run(createdAt, createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "TournamentMembership" (
        id, userId, tournamentId, role, createdAt, updatedAt
      ) VALUES ('membership-x', 'user-x', 'tournament-x', 'PARTICIPANT', ?, ?)`
    )
    .run(createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "TournamentIdentity" (
        id, tournamentId, type, claimedByUserId, teamMemberId, contactEmail,
        claimedAt, createdAt, updatedAt
      ) VALUES ('identity-x', 'tournament-x', 'PARTICIPANT', 'user-x',
        'member-x', 'invite@example.test', ?, ?, ?)`
    )
    .run(createdAt, createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "ActivationCredential" (
        id, tournamentIdentityId, verifier, encryptedCiphertext, encryptionIv,
        authenticationTag, encryptionKeyVersion, createdAt, updatedAt, expiresAt
      ) VALUES ('credential-x', 'identity-x', ?, ?, ?, ?, 'test', ?, ?, ?)`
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
        id, activationCredentialId, recipientEmail, createdAt, updatedAt
      ) VALUES ('attempt-x', 'credential-x', 'delivery@example.test', ?, ?)`
    )
    .run(createdAt, createdAt);
  database
    .prepare(
      `INSERT INTO "InvitationDeliveryProviderEvent" (
        id, providerName, providerEventId, providerEventType,
        invitationDeliveryAttemptId, receivedAt, processedAt, processingOutcome
      ) VALUES ('event-x', 'resend', 'event-x', 'email.sent', 'attempt-x',
        ?, ?, 'IGNORED')`
    )
    .run(createdAt, createdAt);
  insertChallenge(database, {
    id: "challenge-sign-in",
    purpose: "SIGN_IN",
    email: "user@example.test",
    userId: "user-x",
  });
  insertChallenge(database, {
    id: "challenge-establish",
    purpose: "ACCOUNT_ESTABLISHMENT",
    email: "new@example.test",
    userId: null,
  });
  database
    .prepare(
      `INSERT INTO "Session" (
        id, userId, tokenVerifier, createdAt, lastSeenAt, idleExpiresAt,
        absoluteExpiresAt
      ) VALUES ('session-x', 'user-x', ?, ?, ?, ?, ?)`
    )
    .run(Buffer.alloc(32, 7), createdAt, createdAt, sessionIdle, sessionAbsolute);
}

test("bootstrap migration preserves authentication and tournament history without backfill", () => {
  const temporary = createDisposableTestDatabase("numt-admin-bootstrap-upgrade-");
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    applyMigrationsBeforeBootstrap(database);
    seedHistoricalFixture(database);
    const tables = database
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         ORDER BY name`
      )
      .all() as { name: string }[];
    const before = Object.fromEntries(
      tables.map(({ name }) => [
        name,
        database.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(),
      ])
    );
    const sql = migrationSql();

    assert.doesNotMatch(sql, /INSERT INTO "AdminBootstrapGrant"/i);
    assert.doesNotMatch(sql, /UPDATE "TournamentMembership"/i);
    assert.doesNotMatch(sql, /ActivationCredential.*(?:UPDATE|DELETE)/i);
    database.exec(sql);

    for (const [name, rows] of Object.entries(before)) {
      assert.deepEqual(
        database.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(),
        rows,
        `${name} changed during admin bootstrap migration`
      );
    }
    assert.deepEqual(
      database.prepare(`SELECT COUNT(*) AS count FROM "AdminBootstrapGrant"`).get(),
      { count: 0 }
    );
    assert.deepEqual(
      database
        .prepare(
          `SELECT COUNT(*) AS count FROM "TournamentMembership" WHERE role = 'ADMIN'`
        )
        .get(),
      { count: 0 }
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT rankingFormulaVersion FROM "Tournament" WHERE id = 'tournament-x'`
          )
          .get() as { rankingFormulaVersion: string }
      ).rankingFormulaVersion,
      "legacy_v1"
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    temporary.cleanup();
  }
});
