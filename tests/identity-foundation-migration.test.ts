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

const existingTables = [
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
] as const;

function identityMigrationDirectory() {
  const migrationDirectory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_global_user_and_tournament_memberships")
  );

  assert.ok(
    migrationDirectory,
    "global user and membership migration was not created"
  );

  return migrationDirectory;
}

function identityMigrationSql() {
  return readFileSync(
    join(migrationsRoot, identityMigrationDirectory(), "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeIdentity(database: TestSqliteDatabase) {
  const directories = readdirSync(migrationsRoot).sort();
  const identityDirectory = identityMigrationDirectory();

  for (const directory of directories) {
    if (directory === identityDirectory) break;

    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function insertUser(database: TestSqliteDatabase, id: string) {
  database
    .prepare('INSERT INTO "User" (id, updatedAt) VALUES (?, CURRENT_TIMESTAMP)')
    .run(id);
}

function insertMembership(
  database: TestSqliteDatabase,
  values: {
    id: string;
    userId: string;
    tournamentId: string;
    role: "ADMIN" | "JUDGE" | "PARTICIPANT" | "TEAM";
  }
) {
  database
    .prepare(
      `INSERT INTO "TournamentMembership" (
        id, userId, tournamentId, role, updatedAt
      ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`
    )
    .run(values.id, values.userId, values.tournamentId, values.role);
}

function insertTournament(
  database: TestSqliteDatabase,
  id: string,
  name: string,
  rankingFormulaVersion = "opponent_adjusted_v2"
) {
  database
    .prepare(
      `INSERT INTO "Tournament" (
        id, name, rounds, format, rankingFormulaVersion
      ) VALUES (?, ?, 4, '4v4', ?)`
    )
    .run(id, name, rankingFormulaVersion);
}

function snapshotExistingData(database: TestSqliteDatabase) {
  return Object.fromEntries(
    existingTables.map((table) => [
      table,
      database.prepare(`SELECT * FROM "${table}" ORDER BY id`).all(),
    ])
  );
}

test("fresh migrations create the global user and membership foundation", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-identity-foundation-fresh-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    const deployment = deployCommittedMigrations(repositoryRoot, testDatabase);
    assert.equal(deployment.status, 0);

    const tables = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
      )
      .all() as { name: string }[];

    assert.ok(tables.some((table) => table.name === "User"));
    assert.ok(tables.some((table) => table.name === "TournamentMembership"));

    insertTournament(database, "tournament-x", "Tournament X");
    insertTournament(database, "tournament-y", "Tournament Y");
    insertUser(database, "user-a");
    insertUser(database, "user-b");

    insertMembership(database, {
      id: "membership-a-x",
      userId: "user-a",
      tournamentId: "tournament-x",
      role: "PARTICIPANT",
    });
    insertMembership(database, {
      id: "membership-a-y",
      userId: "user-a",
      tournamentId: "tournament-y",
      role: "JUDGE",
    });
    insertMembership(database, {
      id: "membership-b-x",
      userId: "user-b",
      tournamentId: "tournament-x",
      role: "ADMIN",
    });

    assert.throws(
      () =>
        insertMembership(database, {
          id: "membership-a-x-duplicate",
          userId: "user-a",
          tournamentId: "tournament-x",
          role: "ADMIN",
        }),
      /UNIQUE constraint failed/
    );

    assert.throws(
      () =>
        insertMembership(database, {
          id: "membership-legacy-team",
          userId: "user-b",
          tournamentId: "tournament-y",
          role: "TEAM",
        }),
      /CHECK constraint failed/
    );

    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("identity migration preserves representative historical data without backfill", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-identity-foundation-upgrade-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    applyMigrationsBeforeIdentity(database);

    insertTournament(database, "legacy-tournament", "NUMT 2026 Summer", "legacy_v1");
    database
      .prepare(
        `INSERT INTO "Team" (id, tournamentId, teamNumber, name)
         VALUES ('legacy-team', 'legacy-tournament', '1', 'Legacy Team')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO "Judge" (id, tournamentId, name, accessCode)
         VALUES ('legacy-judge', 'legacy-tournament', 'Legacy Judge', 'legacy-code')`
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
          'legacy-role', 'legacy-pairing', 'legacy-team', 'legacy-member', 'P', 'opening'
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

    const before = snapshotExistingData(database);

    const migrationSql = identityMigrationSql();
    assert.doesNotMatch(migrationSql, /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|ALTER\s+TABLE)\b/im);
    database.exec(migrationSql);

    assert.deepEqual(snapshotExistingData(database), before);
    const userCount = database.prepare('SELECT COUNT(*) AS count FROM "User"').get() as {
      count: number;
    };
    assert.equal(userCount.count, 0);
    const membershipCount = database
      .prepare('SELECT COUNT(*) AS count FROM "TournamentMembership"')
      .get() as { count: number };
    assert.equal(
      membershipCount.count,
      0
    );
    const historicalTournament = database
      .prepare(
        `SELECT rankingFormulaVersion FROM "Tournament" WHERE id = 'legacy-tournament'`
      )
      .get() as { rankingFormulaVersion: string };
    assert.equal(
      historicalTournament.rankingFormulaVersion,
      "legacy_v1"
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }
});

test("schema retains the Phase 1B.6 global user and membership foundation", () => {
  const schema = readFileSync(join(repositoryRoot, "prisma", "schema.prisma"), "utf8");

  assert.match(
    schema,
    /enum TournamentMembershipRole\s*{\s*ADMIN\s*JUDGE\s*PARTICIPANT\s*}/
  );
  assert.match(schema, /model User\s*{/);
  assert.match(schema, /model TournamentMembership\s*{/);
  assert.match(schema, /@@unique\(\[userId, tournamentId\]\)/);
});
