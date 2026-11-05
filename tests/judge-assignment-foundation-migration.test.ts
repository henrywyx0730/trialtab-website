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
const migration = "20260920000000_add_judge_assignment_uniqueness";

function migrationSql() {
  return readFileSync(join(migrationsRoot, migration, "migration.sql"), "utf8");
}

function applyMigrationsBeforeJudgeAssignment(database: TestSqliteDatabase) {
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === migration) break;
    if (!/^\d/.test(directory)) continue;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function seedHistoricalFixture(database: TestSqliteDatabase) {
  database.exec(`
    INSERT INTO "Tournament" (id, name, rounds, format, rankingFormulaVersion)
    VALUES ('tournament-x', 'NUMT 2026 Summer', 4, '4v4', 'legacy_v1');

    INSERT INTO "Team" (id, tournamentId, teamNumber, name)
    VALUES
      ('team-p', 'tournament-x', '1', 'Prosecution'),
      ('team-d', 'tournament-x', '2', 'Defense');

    INSERT INTO "Pairing" (
      id, tournamentId, roundNumber, prosecutionId, defenseId,
      presidingJudgeName, scoringJudgeNames
    ) VALUES (
      'pairing-x', 'tournament-x', 1, 'team-p', 'team-d',
      'Legacy Presiding', 'Legacy Scoring'
    );

    INSERT INTO "Judge" (id, tournamentId, name, accessCode)
    VALUES ('judge-x', 'tournament-x', 'Legacy Judge', 'legacy-code');

    INSERT INTO "JudgeConflict" (id, judgeId, teamId, note)
    VALUES ('conflict-x', 'judge-x', 'team-p', 'Legacy conflict');

    INSERT INTO "JudgeAssignment" (id, pairingId, judgeId, status)
    VALUES ('assignment-x', 'pairing-x', 'judge-x', 'submitted');

    INSERT INTO "Ballot" (id, pairingId, judgeName, submitted)
    VALUES ('ballot-x', 'pairing-x', 'Legacy Ballot Judge', 1);
  `);
}

test("fresh migrations enforce one JudgeAssignment per Judge and Pairing", () => {
  const temporary = createDisposableTestDatabase(
    "numt-judge-assignment-fresh-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    assert.equal(deployCommittedMigrations(repositoryRoot, temporary).status, 0);
    assert.equal(
      readdirSync(migrationsRoot).filter((entry) => /^\d/.test(entry)).length,
      21
    );
    database.exec(`
      INSERT INTO "Tournament" (id, name, rounds, format)
      VALUES ('tournament-x', 'Tournament X', 4, '4v4');
      INSERT INTO "Team" (id, tournamentId, teamNumber)
      VALUES
        ('team-p', 'tournament-x', '1'),
        ('team-d', 'tournament-x', '2');
      INSERT INTO "Pairing" (
        id, tournamentId, roundNumber, prosecutionId, defenseId
      ) VALUES ('pairing-x', 'tournament-x', 1, 'team-p', 'team-d');
      INSERT INTO "Judge" (id, tournamentId, name, accessCode)
      VALUES
        ('judge-x', 'tournament-x', 'Judge X', 'code-x'),
        ('judge-y', 'tournament-x', 'Judge Y', 'code-y');
      INSERT INTO "JudgeAssignment" (id, pairingId, judgeId)
      VALUES ('assignment-x', 'pairing-x', 'judge-x');
    `);

    assert.throws(
      () =>
        database
          .prepare(
            `INSERT INTO "JudgeAssignment" (id, pairingId, judgeId)
             VALUES ('assignment-duplicate', 'pairing-x', 'judge-x')`
          )
          .run(),
      /UNIQUE constraint failed/
    );
    database
      .prepare(
        `INSERT INTO "JudgeAssignment" (id, pairingId, judgeId)
         VALUES ('assignment-other-judge', 'pairing-x', 'judge-y')`
      )
      .run();
    const assignmentCount = database
      .prepare(`SELECT COUNT(*) AS count FROM "JudgeAssignment"`)
      .get() as { count: number };
    assert.equal(assignmentCount.count, 2);
  } finally {
    database.close();
    temporary.cleanup();
  }
});

test("migration preserves JudgeAssignment and legacy free-text judge history", () => {
  const temporary = createDisposableTestDatabase(
    "numt-judge-assignment-upgrade-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    applyMigrationsBeforeJudgeAssignment(database);
    seedHistoricalFixture(database);
    const before = {
      assignment: database.prepare(`SELECT * FROM "JudgeAssignment"`).get(),
      pairing: database.prepare(`SELECT * FROM "Pairing"`).get(),
      ballot: database.prepare(`SELECT * FROM "Ballot"`).get(),
      conflict: database.prepare(`SELECT * FROM "JudgeConflict"`).get(),
      ranking: database
        .prepare(`SELECT rankingFormulaVersion FROM "Tournament"`)
        .get(),
    };

    database.exec(migrationSql());

    assert.deepEqual(database.prepare(`SELECT * FROM "JudgeAssignment"`).get(), before.assignment);
    assert.deepEqual(database.prepare(`SELECT * FROM "Pairing"`).get(), before.pairing);
    assert.deepEqual(database.prepare(`SELECT * FROM "Ballot"`).get(), before.ballot);
    assert.deepEqual(database.prepare(`SELECT * FROM "JudgeConflict"`).get(), before.conflict);
    assert.deepEqual(
      database.prepare(`SELECT rankingFormulaVersion FROM "Tournament"`).get(),
      before.ranking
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

test("migration refuses legacy duplicates without deleting or merging them", () => {
  const temporary = createDisposableTestDatabase(
    "numt-judge-assignment-duplicates-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    applyMigrationsBeforeJudgeAssignment(database);
    seedHistoricalFixture(database);
    database
      .prepare(
        `INSERT INTO "JudgeAssignment" (id, pairingId, judgeId)
         VALUES ('assignment-duplicate', 'pairing-x', 'judge-x')`
      )
      .run();

    assert.throws(() => database.exec(migrationSql()), /UNIQUE constraint failed/);
    assert.deepEqual(
      database
        .prepare(
          `SELECT id FROM "JudgeAssignment"
           WHERE pairingId = 'pairing-x' AND judgeId = 'judge-x'
           ORDER BY id`
        )
        .all(),
      [{ id: "assignment-duplicate" }, { id: "assignment-x" }]
    );
  } finally {
    database.close();
    temporary.cleanup();
  }
});
