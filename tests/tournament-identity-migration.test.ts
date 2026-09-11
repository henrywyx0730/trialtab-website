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
] as const;

function tournamentIdentityMigrationDirectory() {
  const migrationDirectory = readdirSync(migrationsRoot).find((entry) =>
    entry.endsWith("_add_tournament_identity_foundation")
  );

  assert.ok(
    migrationDirectory,
    "TournamentIdentity migration was not created"
  );

  return migrationDirectory;
}

function tournamentIdentityMigrationSql() {
  return readFileSync(
    join(migrationsRoot, tournamentIdentityMigrationDirectory(), "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeTournamentIdentity(database: TestSqliteDatabase) {
  const identityDirectory = tournamentIdentityMigrationDirectory();

  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === identityDirectory) break;

    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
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

function insertTeam(database: TestSqliteDatabase, id: string, tournamentId: string) {
  database
    .prepare(
      `INSERT INTO "Team" (id, tournamentId, teamNumber)
       VALUES (?, ?, ?)`
    )
    .run(id, tournamentId, id);
}

function insertTeamMember(database: TestSqliteDatabase, id: string, teamId: string) {
  database
    .prepare(`INSERT INTO "TeamMember" (id, teamId, name) VALUES (?, ?, ?)`)
    .run(id, teamId, id);
}

function insertJudge(database: TestSqliteDatabase, id: string, tournamentId: string) {
  database
    .prepare(
      `INSERT INTO "Judge" (id, tournamentId, name, accessCode)
       VALUES (?, ?, ?, ?)`
    )
    .run(id, tournamentId, id, `${id}-code`);
}

function insertUser(database: TestSqliteDatabase, id: string) {
  database
    .prepare('INSERT INTO "User" (id, updatedAt) VALUES (?, CURRENT_TIMESTAMP)')
    .run(id);
}

function insertMembership(
  database: TestSqliteDatabase,
  id: string,
  userId: string,
  tournamentId: string,
  role: "ADMIN" | "JUDGE" | "PARTICIPANT"
) {
  database
    .prepare(
      `INSERT INTO "TournamentMembership" (
        id, userId, tournamentId, role, updatedAt
      ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`
    )
    .run(id, userId, tournamentId, role);
}

function insertTournamentIdentity(
  database: TestSqliteDatabase,
  values: {
    id: string;
    tournamentId: string;
    type: "PARTICIPANT" | "JUDGE";
    claimedByUserId?: string | null;
    judgeId?: string | null;
    teamMemberId?: string | null;
  }
) {
  database
    .prepare(
      `INSERT INTO "TournamentIdentity" (
        id, tournamentId, type, claimedByUserId, judgeId, teamMemberId,
        claimedAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
    )
    .run(
      values.id,
      values.tournamentId,
      values.type,
      values.claimedByUserId ?? null,
      values.judgeId ?? null,
      values.teamMemberId ?? null,
      values.claimedByUserId ? new Date().toISOString() : null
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

test("fresh migrations deploy the TournamentIdentity foundation and enforce its invariants", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-tournament-identity-fresh-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    const deployment = deployCommittedMigrations(repositoryRoot, testDatabase);
    assert.equal(deployment.status, 0);

    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    assert.ok(tables.some((table) => table.name === "TournamentIdentity"));

    insertTournament(database, "tournament-x", "Tournament X");
    insertTournament(database, "tournament-y", "Tournament Y");
    insertTeam(database, "team-x", "tournament-x");
    insertTeamMember(database, "member-x-1", "team-x");
    insertTeamMember(database, "member-x-2", "team-x");
    insertTeamMember(database, "member-x-3", "team-x");
    insertJudge(database, "judge-x-1", "tournament-x");
    insertJudge(database, "judge-x-2", "tournament-x");
    insertJudge(database, "judge-x-3", "tournament-x");
    insertUser(database, "user-a");
    insertUser(database, "user-b");

    insertTournamentIdentity(database, {
      id: "participant-unclaimed",
      tournamentId: "tournament-x",
      type: "PARTICIPANT",
      teamMemberId: "member-x-1",
    });
    insertTournamentIdentity(database, {
      id: "judge-unclaimed",
      tournamentId: "tournament-x",
      type: "JUDGE",
      judgeId: "judge-x-1",
    });

    assert.throws(
      () =>
        database
          .prepare(
            `INSERT INTO "TournamentIdentity" (
              id, tournamentId, type, judgeId, updatedAt
            ) VALUES (?, ?, 'ADMIN', ?, CURRENT_TIMESTAMP)`
          )
          .run("admin-identity-type", "tournament-x", "judge-x-2"),
      /CHECK constraint failed/
    );

    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "no-target",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
        }),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "dual-target",
          tournamentId: "tournament-x",
          type: "JUDGE",
          judgeId: "judge-x-2",
          teamMemberId: "member-x-2",
        }),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "participant-with-judge",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          judgeId: "judge-x-2",
        }),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "judge-with-member",
          tournamentId: "tournament-x",
          type: "JUDGE",
          teamMemberId: "member-x-2",
        }),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "duplicate-judge-target",
          tournamentId: "tournament-x",
          type: "JUDGE",
          judgeId: "judge-x-1",
        }),
      /UNIQUE constraint failed/
    );
    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "duplicate-member-target",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-x-1",
        }),
      /UNIQUE constraint failed/
    );

    insertTournamentIdentity(database, {
      id: "participant-claimed",
      tournamentId: "tournament-x",
      type: "PARTICIPANT",
      teamMemberId: "member-x-2",
      claimedByUserId: "user-a",
    });
    const claimedIdentity = database
      .prepare(
        `SELECT claimedByUserId, claimedAt FROM "TournamentIdentity"
         WHERE id = 'participant-claimed'`
      )
      .get() as { claimedByUserId: string; claimedAt: string | null };
    assert.equal(claimedIdentity.claimedByUserId, "user-a");
    assert.ok(claimedIdentity.claimedAt);

    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "participant-same-user-type",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-x-3",
          claimedByUserId: "user-a",
        }),
      /UNIQUE constraint failed/
    );
    insertTournamentIdentity(database, {
      id: "judge-same-user-different-type",
      tournamentId: "tournament-x",
      type: "JUDGE",
      judgeId: "judge-x-2",
      claimedByUserId: "user-a",
    });
    assert.throws(
      () =>
        insertTournamentIdentity(database, {
          id: "judge-same-user-type",
          tournamentId: "tournament-x",
          type: "JUDGE",
          judgeId: "judge-x-3",
          claimedByUserId: "user-a",
        }),
      /UNIQUE constraint failed/
    );

    insertMembership(
      database,
      "membership-admin",
      "user-b",
      "tournament-y",
      "ADMIN"
    );
    insertJudge(database, "judge-y-1", "tournament-y");
    insertTournamentIdentity(database, {
      id: "admin-judge-identity",
      tournamentId: "tournament-y",
      type: "JUDGE",
      judgeId: "judge-y-1",
      claimedByUserId: "user-b",
    });
    const adminRole = database
      .prepare(
        `SELECT role FROM "TournamentMembership" WHERE id = 'membership-admin'`
      )
      .get() as { role: string };
    assert.equal(adminRole.role, "ADMIN");

    insertTeam(database, "team-y", "tournament-y");
    insertTeamMember(database, "member-y-1", "team-y");
    insertTeamMember(database, "member-y-2", "team-y");
    insertTournamentIdentity(database, {
      id: "participant-y-unclaimed-1",
      tournamentId: "tournament-y",
      type: "PARTICIPANT",
      teamMemberId: "member-y-1",
    });
    insertTournamentIdentity(database, {
      id: "participant-y-unclaimed-2",
      tournamentId: "tournament-y",
      type: "PARTICIPANT",
      teamMemberId: "member-y-2",
    });

    assert.throws(
      () => database.prepare('DELETE FROM "User" WHERE id = ?').run("user-a"),
      /FOREIGN KEY constraint failed/
    );

    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("TournamentIdentity migration preserves historical data without a backfill", () => {
  const testDatabase = createDisposableTestDatabase(
    "numt-tournament-identity-upgrade-",
    repositoryRoot
  );
  const database = testDatabase.openDatabase();

  try {
    database.exec("PRAGMA foreign_keys=ON;");
    applyMigrationsBeforeTournamentIdentity(database);

    insertTournament(database, "legacy-tournament", "NUMT 2026 Summer", "legacy_v1");
    insertTeam(database, "legacy-team", "legacy-tournament");
    insertTeamMember(database, "legacy-member", "legacy-team");
    insertJudge(database, "legacy-judge", "legacy-tournament");
    insertUser(database, "legacy-user");
    insertMembership(
      database,
      "legacy-membership",
      "legacy-user",
      "legacy-tournament",
      "PARTICIPANT"
    );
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

    const before = snapshotHistoricalData(database);
    const migrationSql = tournamentIdentityMigrationSql();
    assert.doesNotMatch(
      migrationSql,
      /^\s*(?:UPDATE|DELETE|DROP\s+TABLE|ALTER\s+TABLE)\b/im
    );
    database.exec(migrationSql);

    assert.deepEqual(snapshotHistoricalData(database), before);
    const identityCount = database
      .prepare('SELECT COUNT(*) AS count FROM "TournamentIdentity"')
      .get() as { count: number };
    assert.equal(identityCount.count, 0);
    const historicalTournament = database
      .prepare(
        `SELECT rankingFormulaVersion FROM "Tournament" WHERE id = 'legacy-tournament'`
      )
      .get() as { rankingFormulaVersion: string };
    assert.equal(historicalTournament.rankingFormulaVersion, "legacy_v1");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});

test("schema declares the exact TournamentIdentity foundation", () => {
  const schema = readFileSync(join(repositoryRoot, "prisma", "schema.prisma"), "utf8");

  assert.match(
    schema,
    /enum TournamentIdentityType\s*{\s*PARTICIPANT\s*JUDGE\s*}/
  );
  assert.match(schema, /model TournamentIdentity\s*{/);
  assert.match(schema, /@@unique\(\[claimedByUserId, tournamentId, type\]\)/);
  assert.match(schema, /judgeId\s+String\?\s+@unique/);
  assert.match(schema, /teamMemberId\s+String\?\s+@unique/);
  const tournamentIdentityTypeBody = schema.match(
    /enum TournamentIdentityType\s*{([^}]*)}/
  )?.[1];
  assert.ok(tournamentIdentityTypeBody);
  assert.doesNotMatch(tournamentIdentityTypeBody, /\bADMIN\b/);
});
