import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  ACTIVATION_TOKEN_FORMAT_VERSION,
  computeActivationVerifier,
  decryptActivationCredential,
  encryptActivationCredential,
  generateActivationId,
  parseActivationEncryptionKeyring,
} from "../lib/identity/activation-credential";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
  type TestSqliteDatabase,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const migrationsRoot = join(repositoryRoot, "prisma", "migrations");
const createdAt = "2026-08-26T00:00:00.000Z";
const expiresAt = "2026-08-27T00:00:00.000Z";
let verifierSeed = 1;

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
] as const;

function activationMigrationDirectory() {
  const directory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_activation_credential_foundation")
  );
  assert.ok(directory, "ActivationCredential migration was not created");
  return directory;
}

function activationMigrationSql() {
  return readFileSync(
    join(migrationsRoot, activationMigrationDirectory(), "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeActivation(database: TestSqliteDatabase) {
  const activationDirectory = activationMigrationDirectory();

  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === activationDirectory) break;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function insertTournament(database: TestSqliteDatabase, id = "tournament-x") {
  database
    .prepare(
      `INSERT INTO "Tournament" (
        id, name, rounds, format, rankingFormulaVersion
      ) VALUES (?, ?, 4, '4v4', 'legacy_v1')`
    )
    .run(id, id === "legacy-tournament" ? "NUMT 2026 Summer" : "Tournament X");
}

function insertIdentityFixture(database: TestSqliteDatabase) {
  insertTournament(database);
  database
    .prepare(
      `INSERT INTO "Team" (id, tournamentId, teamNumber)
       VALUES ('team-x', 'tournament-x', '1')`
    )
    .run();

  for (let index = 1; index <= 3; index += 1) {
    database
      .prepare(
        `INSERT INTO "TeamMember" (id, teamId, name)
         VALUES (?, 'team-x', ?)`
      )
      .run(`member-${index}`, `Member ${index}`);
    database
      .prepare(
        `INSERT INTO "TournamentIdentity" (
          id, tournamentId, type, teamMemberId, updatedAt
        ) VALUES (?, 'tournament-x', 'PARTICIPANT', ?, CURRENT_TIMESTAMP)`
      )
      .run(`identity-${index}`, `member-${index}`);
  }
}

type CredentialValues = {
  id: string;
  tournamentIdentityId: string;
  verifier: Buffer;
  encryptedCiphertext: Buffer | null;
  encryptionIv: Buffer | null;
  authenticationTag: Buffer | null;
  encryptionKeyVersion: string;
  status: "ACTIVE" | "CONSUMED" | "REVOKED" | "EXPIRED" | "INVALID";
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  expiredAt: string | null;
  revocationReason: string | null;
};

function credentialValues(
  id: string,
  overrides: Partial<CredentialValues> = {}
): CredentialValues {
  const seed = verifierSeed++ % 255;
  return {
    id,
    tournamentIdentityId: "identity-1",
    verifier: Buffer.alloc(32, seed),
    encryptedCiphertext: Buffer.alloc(28, seed),
    encryptionIv: Buffer.alloc(12, seed),
    authenticationTag: Buffer.alloc(16, seed),
    encryptionKeyVersion: "test-v1",
    status: "ACTIVE",
    createdAt,
    expiresAt,
    consumedAt: null,
    revokedAt: null,
    expiredAt: null,
    revocationReason: null,
    ...overrides,
  };
}

function insertCredential(database: TestSqliteDatabase, values: CredentialValues) {
  database
    .prepare(
      `INSERT INTO "ActivationCredential" (
        id, tournamentIdentityId, tokenFormatVersion, verifier,
        encryptedCiphertext, encryptionIv, authenticationTag,
        encryptionKeyVersion, status, createdAt, updatedAt, expiresAt,
        consumedAt, revokedAt, expiredAt, revocationReason
      ) VALUES (?, ?, 'N1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      values.id,
      values.tournamentIdentityId,
      values.verifier,
      values.encryptedCiphertext,
      values.encryptionIv,
      values.authenticationTag,
      values.encryptionKeyVersion,
      values.status,
      values.createdAt,
      values.createdAt,
      values.expiresAt,
      values.consumedAt,
      values.revokedAt,
      values.expiredAt,
      values.revocationReason
    );
}

function terminalValues(
  id: string,
  status: "CONSUMED" | "REVOKED" | "EXPIRED"
) {
  return credentialValues(id, {
    status,
    encryptedCiphertext: null,
    encryptionIv: null,
    authenticationTag: null,
    consumedAt: status === "CONSUMED" ? expiresAt : null,
    revokedAt: status === "REVOKED" ? expiresAt : null,
    expiredAt: status === "EXPIRED" ? expiresAt : null,
    revocationReason: status === "REVOKED" ? "Replaced by administrator" : null,
  });
}

function snapshotHistoricalData(database: TestSqliteDatabase) {
  return Object.fromEntries(
    historicalTables.map((table) => [
      table,
      database.prepare(`SELECT * FROM "${table}" ORDER BY id`).all(),
    ])
  );
}

test("fresh migration deploys and enforces credential lifecycle invariants", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-activation-credential-fresh-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    assert.equal(deployCommittedMigrations(repositoryRoot, testDatabase).status, 0);
    insertIdentityFixture(database);

    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    assert.ok(tables.some(({ name }) => name === "ActivationCredential"));

    insertCredential(database, credentialValues("active-1"));
    assert.throws(
      () => insertCredential(database, credentialValues("active-duplicate")),
      /UNIQUE constraint failed/
    );

    database
      .prepare(
        `UPDATE "ActivationCredential" SET
          status = 'REVOKED', encryptedCiphertext = NULL, encryptionIv = NULL,
          authenticationTag = NULL, revokedAt = ?,
          revocationReason = 'Replaced by administrator'
         WHERE id = 'active-1'`
      )
      .run(expiresAt);
    insertCredential(database, credentialValues("active-replacement"));
    insertCredential(database, terminalValues("consumed-history", "CONSUMED"));
    insertCredential(database, terminalValues("revoked-history", "REVOKED"));
    insertCredential(database, terminalValues("expired-history", "EXPIRED"));

    const activeVerifier = database
      .prepare(`SELECT verifier FROM "ActivationCredential" WHERE id = 'active-replacement'`)
      .get() as { verifier: Buffer };
    assert.throws(
      () =>
        insertCredential(
          database,
          {
            ...terminalValues("duplicate-verifier-terminal", "EXPIRED"),
            tournamentIdentityId: "identity-2",
            verifier: activeVerifier.verifier,
          }
        ),
      /UNIQUE constraint failed/
    );
    assert.equal(activeVerifier.verifier.length, 32);

    const invalidRows = [
      credentialValues("invalid-status", {
        tournamentIdentityId: "identity-2",
        status: "INVALID",
      }),
      credentialValues("missing-ciphertext", {
        tournamentIdentityId: "identity-2",
        encryptedCiphertext: null,
      }),
      credentialValues("expired-too-early", {
        tournamentIdentityId: "identity-2",
        expiresAt: createdAt,
      }),
      credentialValues("consumed-with-secret", {
        tournamentIdentityId: "identity-2",
        status: "CONSUMED",
        consumedAt: expiresAt,
      }),
      terminalValues("consumed-without-time", "CONSUMED"),
      terminalValues("revoked-without-time", "REVOKED"),
      terminalValues("revoked-without-reason", "REVOKED"),
      terminalValues("expired-without-time", "EXPIRED"),
    ];
    invalidRows[4].consumedAt = null;
    invalidRows[5].revokedAt = null;
    invalidRows[6].revocationReason = "   ";
    invalidRows[7].expiredAt = null;

    for (const invalidRow of invalidRows) {
      invalidRow.tournamentIdentityId = "identity-2";
      assert.throws(() => insertCredential(database, invalidRow), /CHECK constraint failed/);
    }

    assert.throws(
      () =>
        database.prepare(`DELETE FROM "TournamentIdentity" WHERE id = 'identity-1'`).run(),
      /FOREIGN KEY constraint failed/
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("stored ACTIVE credentials contain no plaintext and recover identically without mutation", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-activation-credential-storage-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    deployCommittedMigrations(repositoryRoot, testDatabase);
    insertIdentityFixture(database);

    const keyring = parseActivationEncryptionKeyring({
      activeKeyVersion: "test-v1",
      encodedKeys: `test-v1:${Buffer.alloc(32, 7).toString("base64")}`,
    });
    const activationId = generateActivationId();
    const verifier = computeActivationVerifier(activationId);
    const context = {
      credentialId: "stored-credential",
      tournamentIdentityId: "identity-1",
      tokenFormatVersion: ACTIVATION_TOKEN_FORMAT_VERSION,
      verifier,
      expiresAt: new Date(expiresAt),
    } as const;
    const encrypted = encryptActivationCredential(activationId, context, keyring);

    insertCredential(
      database,
      credentialValues("stored-credential", {
        verifier,
        encryptedCiphertext: encrypted.encryptedCiphertext,
        encryptionIv: encrypted.encryptionIv,
        authenticationTag: encrypted.authenticationTag,
        encryptionKeyVersion: encrypted.encryptionKeyVersion,
      })
    );

    const storedBefore = database
      .prepare(`SELECT * FROM "ActivationCredential" WHERE id = 'stored-credential'`)
      .get() as Record<string, unknown>;
    const tokenBody = activationId.slice(3).replaceAll("-", "");

    for (const value of Object.values(storedBefore)) {
      if (typeof value === "string") {
        assert.ok(!value.includes(activationId));
        assert.ok(!value.includes(tokenBody));
      } else if (Buffer.isBuffer(value)) {
        const decoded = value.toString("utf8");
        assert.ok(!decoded.includes(activationId));
        assert.ok(!decoded.includes(tokenBody));
      }
    }

    const material = {
      encryptedCiphertext: storedBefore.encryptedCiphertext as Buffer,
      encryptionIv: storedBefore.encryptionIv as Buffer,
      authenticationTag: storedBefore.authenticationTag as Buffer,
      encryptionKeyVersion: storedBefore.encryptionKeyVersion as string,
    };
    assert.ok(
      decryptActivationCredential(material, context, keyring) === activationId,
      "first recovery did not reproduce the issued Activation ID"
    );
    assert.ok(
      decryptActivationCredential(material, context, keyring) === activationId,
      "second recovery did not reproduce the issued Activation ID"
    );
    const storedAfter = database
      .prepare(`SELECT * FROM "ActivationCredential" WHERE id = 'stored-credential'`)
      .get();
    assert.deepEqual(storedAfter, storedBefore);

    database
      .prepare(
        `UPDATE "ActivationCredential" SET
          status = 'CONSUMED', encryptedCiphertext = NULL, encryptionIv = NULL,
          authenticationTag = NULL, consumedAt = ?
         WHERE id = 'stored-credential'`
      )
      .run(expiresAt);
    const terminal = database
      .prepare(
        `SELECT verifier, encryptedCiphertext, encryptionIv, authenticationTag,
                status, consumedAt
         FROM "ActivationCredential" WHERE id = 'stored-credential'`
      )
      .get() as Record<string, unknown>;
    assert.ok(Buffer.isBuffer(terminal.verifier));
    assert.equal(terminal.encryptedCiphertext, null);
    assert.equal(terminal.encryptionIv, null);
    assert.equal(terminal.authenticationTag, null);
    assert.equal(terminal.status, "CONSUMED");
    assert.ok(terminal.consumedAt);
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});

test("generated Prisma Client persists the constrained ACTIVE storage shape", async () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-activation-credential-prisma-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();
  let prisma:
    | InstanceType<
        typeof import("../app/generated/prisma/client").PrismaClient
      >
    | undefined;

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    deployCommittedMigrations(repositoryRoot, testDatabase);
    insertIdentityFixture(database);
    database.close();

    const [{ PrismaClient }, { PrismaBetterSqlite3 }] = await Promise.all([
      import("../app/generated/prisma/client"),
      import("@prisma/adapter-better-sqlite3"),
    ]);
    prisma = new PrismaClient({
      adapter: new PrismaBetterSqlite3({ url: testDatabase.databaseUrl }),
    });

    const activationId = generateActivationId();
    const verifier = computeActivationVerifier(activationId);
    const keyring = parseActivationEncryptionKeyring({
      activeKeyVersion: "test-v1",
      encodedKeys: `test-v1:${Buffer.alloc(32, 8).toString("base64")}`,
    });
    const expiration = new Date("2030-01-02T03:04:05.000Z");
    const context = {
      credentialId: "prisma-credential",
      tournamentIdentityId: "identity-1",
      tokenFormatVersion: ACTIVATION_TOKEN_FORMAT_VERSION,
      verifier,
      expiresAt: expiration,
    } as const;
    const encrypted = encryptActivationCredential(activationId, context, keyring);

    const stored = await prisma.activationCredential.create({
      data: {
        id: context.credentialId,
        tournamentIdentityId: context.tournamentIdentityId,
        tokenFormatVersion: context.tokenFormatVersion,
        verifier: Uint8Array.from(verifier),
        encryptedCiphertext: Uint8Array.from(encrypted.encryptedCiphertext),
        encryptionIv: Uint8Array.from(encrypted.encryptionIv),
        authenticationTag: Uint8Array.from(encrypted.authenticationTag),
        encryptionKeyVersion: encrypted.encryptionKeyVersion,
        expiresAt: expiration,
      },
    });

    assert.equal(stored.status, "ACTIVE");
    assert.equal(stored.tokenFormatVersion, "N1");
    assert.equal(stored.encryptedCiphertext?.byteLength, 28);
    assert.equal(stored.encryptionIv?.byteLength, 12);
    assert.equal(stored.authenticationTag?.byteLength, 16);
  } finally {
    await prisma?.$disconnect();
    if (database.open) database.close();
    testDatabase.cleanup();
  }
});

test("activation migration is additive and preserves representative historical data", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-activation-credential-upgrade-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    applyMigrationsBeforeActivation(database);

    insertTournament(database, "legacy-tournament");
    database
      .prepare(
        `INSERT INTO "Team" (id, tournamentId, teamNumber, name)
         VALUES ('legacy-team', 'legacy-tournament', '1', 'Legacy Team')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "TeamMember" (id, teamId, name)
         VALUES ('legacy-member', 'legacy-team', 'Legacy Member')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "Judge" (id, tournamentId, name, accessCode)
         VALUES ('legacy-judge', 'legacy-tournament', 'Legacy Judge', 'legacy-code')`
      )
      .run();
    database
      .prepare(`INSERT INTO "User" (id, updatedAt) VALUES ('legacy-user', CURRENT_TIMESTAMP)`)
      .run();
    database
      .prepare(
        `INSERT INTO "TournamentMembership" (
          id, userId, tournamentId, role, updatedAt
        ) VALUES (
          'legacy-membership', 'legacy-user', 'legacy-tournament',
          'PARTICIPANT', CURRENT_TIMESTAMP
        )`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "TournamentIdentity" (
          id, tournamentId, type, teamMemberId, updatedAt
        ) VALUES (
          'legacy-identity', 'legacy-tournament', 'PARTICIPANT',
          'legacy-member', CURRENT_TIMESTAMP
        )`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "UserAccount" (
          id, tournamentId, role, name, accessCode, teamId, judgeId
        ) VALUES (
          'legacy-account', 'legacy-tournament', 'TEAM', 'Legacy Account',
          'legacy-account-code', 'legacy-team', 'legacy-judge'
        )`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "Pairing" (
          id, tournamentId, roundNumber, prosecutionId, defenseId
        ) VALUES (
          'legacy-pairing', 'legacy-tournament', 1, 'legacy-team', 'legacy-team'
        )`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "Ballot" (id, pairingId, judgeName, submitted)
         VALUES ('legacy-ballot', 'legacy-pairing', 'Legacy Judge', true)`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "Score" (id, ballotId, side, category, value)
         VALUES ('legacy-score', 'legacy-ballot', 'P', 'opening', 8)`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "JudgeConflict" (id, judgeId, teamId, note)
         VALUES ('legacy-conflict', 'legacy-judge', 'legacy-team', 'Legacy conflict')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "JudgeAssignment" (id, pairingId, judgeId)
         VALUES ('legacy-assignment', 'legacy-pairing', 'legacy-judge')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "RoundRoleAssignment" (
          id, pairingId, teamId, memberId, side, role
        ) VALUES (
          'legacy-role', 'legacy-pairing', 'legacy-team', 'legacy-member',
          'P', 'opening'
        )`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "AwardNomination" (
          id, ballotId, teamId, studentName, category, side, rank, points
        ) VALUES (
          'legacy-award', 'legacy-ballot', 'legacy-team', 'Legacy Member',
          'attorney', 'P', 1, 4
        )`
      )
      .run();

    const before = snapshotHistoricalData(database);
    const sql = activationMigrationSql();
    assert.doesNotMatch(sql, /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|ALTER\s+TABLE)\b/im);
    database.exec(sql);

    assert.deepEqual(snapshotHistoricalData(database), before);
    const credentialCount = database
      .prepare(`SELECT COUNT(*) AS count FROM "ActivationCredential"`)
      .get() as { count: number };
    assert.equal(credentialCount.count, 0);
    const tournament = database
      .prepare(
        `SELECT rankingFormulaVersion FROM "Tournament"
         WHERE id = 'legacy-tournament'`
      )
      .get() as { rankingFormulaVersion: string };
    assert.equal(tournament.rankingFormulaVersion, "legacy_v1");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});

test("ActivationCredential remains separate from authentication storage", () => {
  const schema = readFileSync(join(repositoryRoot, "prisma", "schema.prisma"), "utf8");
  const sql = activationMigrationSql();
  const credentialModel =
    schema.match(/model ActivationCredential \{[\s\S]*?\n\}/)?.[0] ?? "";

  assert.match(
    schema,
    /enum ActivationCredentialStatus\s*{\s*ACTIVE\s*CONSUMED\s*REVOKED\s*EXPIRED\s*}/
  );
  assert.match(schema, /model ActivationCredential\s*{/);
  assert.doesNotMatch(credentialModel, /password|session/i);
  assert.match(sql, /WHERE\s+"status"\s*=\s*'ACTIVE'/);
  assert.doesNotMatch(
    sql,
    /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|ALTER\s+TABLE)\b/im
  );
});
