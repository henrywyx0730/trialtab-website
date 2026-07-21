import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { createDisposableTestDatabase } from "./database-test-utils";

const repositoryRoot = process.cwd();
const migrationsRoot = join(repositoryRoot, "prisma", "migrations");

function rankingMigrationSql() {
  const migrationDirectory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_ranking_formula_version")
  );

  assert.ok(migrationDirectory, "ranking formula migration was not created");
  return readFileSync(
    join(migrationsRoot, migrationDirectory, "migration.sql"),
    "utf8"
  );
}

test("ranking migration preserves relationships and versions historical and future rows", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-ranking-migration-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE Tournament (
        id TEXT NOT NULL PRIMARY KEY,
        name TEXT NOT NULL,
        rounds INTEGER NOT NULL,
        format TEXT NOT NULL,
        createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE Team (
        id TEXT NOT NULL PRIMARY KEY,
        tournamentId TEXT NOT NULL,
        FOREIGN KEY (tournamentId) REFERENCES Tournament(id)
          ON DELETE RESTRICT ON UPDATE CASCADE
      );
      CREATE TABLE Pairing (
        id TEXT NOT NULL PRIMARY KEY,
        tournamentId TEXT NOT NULL,
        FOREIGN KEY (tournamentId) REFERENCES Tournament(id)
          ON DELETE RESTRICT ON UPDATE CASCADE
      );
      CREATE TABLE Judge (
        id TEXT NOT NULL PRIMARY KEY,
        tournamentId TEXT NOT NULL,
        FOREIGN KEY (tournamentId) REFERENCES Tournament(id)
          ON DELETE RESTRICT ON UPDATE CASCADE
      );
      CREATE TABLE UserAccount (
        id TEXT NOT NULL PRIMARY KEY,
        tournamentId TEXT NOT NULL,
        FOREIGN KEY (tournamentId) REFERENCES Tournament(id)
          ON DELETE RESTRICT ON UPDATE CASCADE
      );
      INSERT INTO Tournament (id, name, rounds, format)
        VALUES ('historical', 'Historical', 4, '4v4');
      INSERT INTO Team VALUES ('team', 'historical');
      INSERT INTO Pairing VALUES ('pairing', 'historical');
      INSERT INTO Judge VALUES ('judge', 'historical');
      INSERT INTO UserAccount VALUES ('user', 'historical');
    `);

    database.exec(rankingMigrationSql());
    database
      .prepare(
        "INSERT INTO Tournament (id, name, rounds, format) VALUES (?, ?, ?, ?)"
      )
      .run("future", "Future", 4, "4v4");

    const historical = database
      .prepare(
        "SELECT rankingFormulaVersion FROM Tournament WHERE id = ?"
      )
      .get("historical") as { rankingFormulaVersion: string };
    const future = database
      .prepare(
        "SELECT rankingFormulaVersion FROM Tournament WHERE id = ?"
      )
      .get("future") as { rankingFormulaVersion: string };
    const relationships = database
      .prepare(
        `SELECT COUNT(*) AS count FROM (
          SELECT tournamentId FROM Team
          UNION ALL SELECT tournamentId FROM Pairing
          UNION ALL SELECT tournamentId FROM Judge
          UNION ALL SELECT tournamentId FROM UserAccount
        ) WHERE tournamentId = ?`
      )
      .get("historical") as { count: number };
    const integrity = database.prepare("PRAGMA integrity_check").get() as {
      integrity_check: string;
    };

    assert.equal(historical.rankingFormulaVersion, "legacy_v1");
    assert.equal(future.rankingFormulaVersion, "opponent_adjusted_v2");
    assert.equal(relationships.count, 4);
    assert.equal(integrity.integrity_check, "ok");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("schema uses the required Prisma enum and future default", () => {
  const schema = readFileSync(
    join(repositoryRoot, "prisma", "schema.prisma"),
    "utf8"
  );

  assert.match(schema, /enum RankingFormulaVersion\s*{/);
  assert.match(schema, /legacy_v1/);
  assert.match(schema, /opponent_adjusted_v2/);
  assert.match(
    schema,
    /rankingFormulaVersion\s+RankingFormulaVersion\s+@default\(opponent_adjusted_v2\)/
  );
});
