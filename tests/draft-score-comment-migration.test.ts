import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  createDisposableTestDatabase,
  type TestSqliteDatabase,
} from "./database-test-utils";

// Score.value becomes nullable so a Judge's draft can keep a Comment before
// its score is entered. Both migrations must keep every existing row intact.
const repositoryRoot = process.cwd();
const migrationsRoot = join(repositoryRoot, "prisma", "migrations");
const draftScoreMigration = "20261121000000_allow_draft_score_without_value";
const postgresqlMigration = join(
  repositoryRoot,
  "prisma",
  "postgresql",
  "migrations",
  "0004_allow_draft_score_without_value",
  "migration.sql"
);

function sql(directory: string) {
  return readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8");
}

function applyMigrationsBefore(database: TestSqliteDatabase, stop: string) {
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === stop) break;
    if (!/^\d/.test(directory)) continue;
    database.exec(sql(directory));
  }
}

function seedLegacyScores(database: TestSqliteDatabase) {
  database.exec(`
    INSERT INTO "Tournament" (id, name, rounds, format) VALUES ('t', 'T', 4, '4v4');
    INSERT INTO "Team" (id, tournamentId, teamNumber) VALUES ('p', 't', '1'), ('d', 't', '2');
    INSERT INTO "Pairing" (id, tournamentId, roundNumber, prosecutionId, defenseId)
    VALUES ('pairing', 't', 1, 'p', 'd');
    INSERT INTO "Ballot" (
      id, pairingId, judgeName, prosecutionTotal, defenseTotal, winnerTeamId,
      margin, submitted, provenance, lifecycleStatus
    ) VALUES (
      'paper', 'pairing', 'Paper Judge', 18, 15, 'p', 3, 1, 'ADMIN_PAPER', 'SUBMITTED'
    );
    INSERT INTO "Score" (id, ballotId, side, category, slot, value, comment) VALUES
      ('s1', 'paper', 'P', 'opening', NULL, 9, 'Clear roadmap.'),
      ('s2', 'paper', 'D', 'opening', NULL, 7, NULL),
      ('s3', 'paper', 'P', 'direct_exam', 1, 9, '总体表现很好。'),
      ('s4', 'paper', 'D', 'cross_exam', 1, 8, '');
  `);
}

const selectScores = 'SELECT * FROM "Score" ORDER BY id';
const selectBallots = 'SELECT * FROM "Ballot" ORDER BY id';

test("the SQLite migration keeps every Score and Ballot unchanged and allows a draft row without a value", () => {
  const temporary = createDisposableTestDatabase("trialtab-draft-score-");
  try {
    const database = temporary.openDatabase();
    database.exec("PRAGMA foreign_keys = ON");
    applyMigrationsBefore(database, draftScoreMigration);
    seedLegacyScores(database);
    assert.throws(() =>
      database.exec(
        `INSERT INTO "Score" (id, ballotId, side, category, value) VALUES ('blank', 'paper', 'P', 'closing', NULL)`
      )
    );
    const scoresBefore = database.prepare(selectScores).all();
    const ballotsBefore = database.prepare(selectBallots).all();

    database.exec(sql(draftScoreMigration));

    assert.deepEqual(database.prepare(selectScores).all(), scoresBefore);
    assert.deepEqual(database.prepare(selectBallots).all(), ballotsBefore);
    const columns = database.prepare(`PRAGMA table_info("Score")`).all() as Array<{
      name: string;
      notnull: number;
    }>;
    assert.deepEqual(
      columns.map(({ name, notnull }) => [name, notnull]),
      [
        ["id", 1],
        ["ballotId", 1],
        ["side", 1],
        ["category", 1],
        ["slot", 0],
        ["value", 0],
        ["comment", 0],
      ]
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      (database.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys,
      1
    );

    // A draft Comment without a score is now storable; the foreign key holds.
    database.exec(
      `INSERT INTO "Score" (id, ballotId, side, category, value, comment)
       VALUES ('draft', 'paper', 'P', 'closing', NULL, 'Comment before score')`
    );
    assert.throws(() =>
      database.exec(
        `INSERT INTO "Score" (id, ballotId, side, category, value) VALUES ('orphan', 'missing', 'P', 'closing', 5)`
      )
    );
    assert.throws(() => database.exec(`DELETE FROM "Ballot" WHERE id = 'paper'`));
  } finally {
    temporary.cleanup();
  }
});

test("the PostgreSQL migration only drops NOT NULL on Score.value", () => {
  const statements = readFileSync(postgresqlMigration, "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("--"))
    .join("\n")
    .trim();
  assert.equal(statements, 'ALTER TABLE "Score" ALTER COLUMN "value" DROP NOT NULL;');
});
