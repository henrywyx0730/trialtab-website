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
const repairMigration =
  "20261017000000_add_reopened_saved_ballot_revision_action";

function migrationSql() {
  return readFileSync(
    join(migrationsRoot, repairMigration, "migration.sql"),
    "utf8"
  );
}

function applyMigrationsBeforeRepair(database: TestSqliteDatabase) {
  for (const directory of readdirSync(migrationsRoot).sort()) {
    if (directory === repairMigration) break;
    if (!/^\d/.test(directory)) continue;
    database.exec(
      readFileSync(join(migrationsRoot, directory, "migration.sql"), "utf8")
    );
  }
}

function seedRevisionFixture(database: TestSqliteDatabase) {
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

    INSERT INTO "User" (id, createdAt, updatedAt)
    VALUES
      ('judge-user', '2032-01-02 03:04:05', '2032-01-02 03:04:05'),
      ('admin-user', '2032-01-02 03:04:05', '2032-01-02 03:04:05');

    INSERT INTO "Ballot" (
      id, pairingId, judgeName, prosecutionTotal, defenseTotal,
      winnerTeamId, margin, generalComments, provenance,
      lifecycleStatus, submitted, createdAt
    ) VALUES (
      'ballot-x', 'pairing-x', 'Historical Judge', 100, 90,
      'team-p', 10, 'Preserve comments', 'ADMIN_PAPER',
      'SUBMITTED', 1, '2032-01-02 03:04:05'
    );

    INSERT INTO "BallotRevision" (
      id, ballotId, revisionNumber, actorUserId, actorRole, action,
      lifecycleStatus, reason, snapshotVersion, snapshotJson, createdAt
    ) VALUES
      (
        'revision-draft', 'ballot-x', 1, 'judge-user', 'JUDGE',
        'DRAFT_SAVED', 'DRAFT', NULL, 1,
        '{"ballot":{"judgeName":"Historical Judge"},"scores":[],"awardNominations":[]}',
        '2032-01-02 03:04:06'
      ),
      (
        'revision-submitted', 'ballot-x', 2, 'judge-user', 'JUDGE',
        'SUBMITTED', 'SUBMITTED', NULL, 1,
        '{"ballot":{"judgeName":"Historical Judge"},"scores":[],"awardNominations":[]}',
        '2032-01-02 03:04:07'
      ),
      (
        'revision-reopened', 'ballot-x', 3, 'admin-user', 'ADMIN',
        'REOPENED', 'REOPENED', 'Review requested', 1,
        '{"ballot":{"judgeName":"Historical Judge"},"scores":[],"awardNominations":[]}',
        '2032-01-02 03:04:08'
      ),
      (
        'revision-corrected', 'ballot-x', 4, 'admin-user', 'ADMIN',
        'CORRECTED', 'SUBMITTED', 'Paper correction', 1,
        '{"ballot":{"judgeName":"Historical Judge"},"scores":[],"awardNominations":[]}',
        '2032-01-02 03:04:09'
      );
  `);
}

function revisionRows(database: TestSqliteDatabase) {
  return database
    .prepare(`SELECT * FROM "BallotRevision" ORDER BY revisionNumber`)
    .all();
}

function tableShape(database: TestSqliteDatabase) {
  return {
    columns: database.prepare(`PRAGMA table_info("BallotRevision")`).all(),
    foreignKeys: database
      .prepare(`PRAGMA foreign_key_list("BallotRevision")`)
      .all(),
    indexes: database.prepare(`PRAGMA index_list("BallotRevision")`).all(),
    uniqueIndex: database
      .prepare(
        `PRAGMA index_info("BallotRevision_ballotId_revisionNumber_key")`
      )
      .all(),
    actorIndex: database
      .prepare(
        `PRAGMA index_info("BallotRevision_actorUserId_createdAt_id_idx")`
      )
      .all(),
  };
}

const fullSnapshot = JSON.stringify({
  ballot: {
    judgeName: "Historical Judge",
    prosecutionTotal: 101,
    defenseTotal: 90,
    winnerTeamId: "team-p",
    margin: 11,
    generalComments: "Edited after reopening",
  },
  scores: [
    {
      side: "P",
      category: "opening",
      slot: null,
      value: 10,
      comment: null,
    },
  ],
  awardNominations: [],
});

test("Migration 20 preserves populated BallotRevision history and relational shape", () => {
  const temporary = createDisposableTestDatabase(
    "numt-reopened-saved-upgrade-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    applyMigrationsBeforeRepair(database);
    seedRevisionFixture(database);
    const beforeRows = revisionRows(database);
    const beforeShape = tableShape(database);

    database.exec(migrationSql());

    assert.deepEqual(revisionRows(database), beforeRows);
    assert.deepEqual(tableShape(database), beforeShape);
    assert.deepEqual(database.prepare("PRAGMA integrity_check").all(), [
      { integrity_check: "ok" },
    ]);
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
    assert.throws(
      () => database.exec(`DELETE FROM "Ballot" WHERE id = 'ballot-x'`),
      /FOREIGN KEY constraint failed/
    );
    assert.throws(
      () => database.exec(`DELETE FROM "User" WHERE id = 'judge-user'`),
      /FOREIGN KEY constraint failed/
    );
    assert.throws(
      () =>
        database
          .prepare(
            `INSERT INTO "BallotRevision" (
              id, ballotId, revisionNumber, actorUserId, actorRole, action,
              lifecycleStatus, snapshotVersion, snapshotJson
            ) VALUES (
              'duplicate-revision', 'ballot-x', 4, 'judge-user', 'JUDGE',
              'REOPENED_SAVED', 'REOPENED', 1, ?
            )`
          )
          .run(fullSnapshot),
      /UNIQUE constraint failed/
    );
  } finally {
    database.close();
    temporary.cleanup();
  }
});

test("REOPENED_SAVED accepts only a Judge, REOPENED lifecycle, and complete snapshot", () => {
  const temporary = createDisposableTestDatabase(
    "numt-reopened-saved-fresh-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    assert.equal(deployCommittedMigrations(repositoryRoot, temporary).status, 0);
    assert.equal(
      readdirSync(migrationsRoot).filter((entry) => /^\d/.test(entry)).length,
      20
    );
    seedRevisionFixture(database);

    database
      .prepare(
        `INSERT INTO "BallotRevision" (
          id, ballotId, revisionNumber, actorUserId, actorRole, action,
          lifecycleStatus, snapshotVersion, snapshotJson
        ) VALUES (
          'revision-reopened-saved', 'ballot-x', 5, 'judge-user', 'JUDGE',
          'REOPENED_SAVED', 'REOPENED', 1, ?
        )`
      )
      .run(fullSnapshot);

    for (const [id, actorUserId, actorRole, lifecycleStatus, snapshot] of [
      ["admin-actor", "admin-user", "ADMIN", "REOPENED", fullSnapshot],
      ["draft-lifecycle", "judge-user", "JUDGE", "DRAFT", fullSnapshot],
      ["submitted-lifecycle", "judge-user", "JUDGE", "SUBMITTED", fullSnapshot],
      ["missing-ballot", "judge-user", "JUDGE", "REOPENED", JSON.stringify({ scores: [], awardNominations: [] })],
      ["missing-scores", "judge-user", "JUDGE", "REOPENED", JSON.stringify({ ballot: {}, awardNominations: [] })],
      ["missing-awards", "judge-user", "JUDGE", "REOPENED", JSON.stringify({ ballot: {}, scores: [] })],
      ["invalid-json", "judge-user", "JUDGE", "REOPENED", "not-json"],
    ] as const) {
      assert.throws(
        () =>
          database
            .prepare(
              `INSERT INTO "BallotRevision" (
                id, ballotId, revisionNumber, actorUserId, actorRole, action,
                lifecycleStatus, snapshotVersion, snapshotJson
              ) VALUES (?, 'ballot-x', 6, ?, ?, 'REOPENED_SAVED', ?, 1, ?)`
            )
            .run(id, actorUserId, actorRole, lifecycleStatus, snapshot),
        /CHECK constraint failed/
      );
    }
  } finally {
    database.close();
    temporary.cleanup();
  }
});

test("existing revision action and ADMIN reason constraints remain unchanged", () => {
  const temporary = createDisposableTestDatabase(
    "numt-revision-constraints-fresh-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    deployCommittedMigrations(repositoryRoot, temporary);
    seedRevisionFixture(database);

    for (const [id, actorRole, action, lifecycleStatus, reason] of [
      ["draft-wrong-lifecycle", "JUDGE", "DRAFT_SAVED", "REOPENED", null],
      ["submit-wrong-lifecycle", "JUDGE", "SUBMITTED", "DRAFT", null],
      ["reopen-by-judge", "JUDGE", "REOPENED", "REOPENED", "Requested"],
      ["reopen-no-reason", "ADMIN", "REOPENED", "REOPENED", null],
      ["correct-by-judge", "JUDGE", "CORRECTED", "SUBMITTED", "Attempted"],
      ["correct-blank-reason", "ADMIN", "CORRECTED", "SUBMITTED", "   "],
    ] as const) {
      assert.throws(
        () =>
          database
            .prepare(
              `INSERT INTO "BallotRevision" (
                id, ballotId, revisionNumber, actorUserId, actorRole, action,
                lifecycleStatus, reason, snapshotVersion, snapshotJson
              ) VALUES (?, 'ballot-x', 5, 'admin-user', ?, ?, ?, ?, 1, ?)`
            )
            .run(id, actorRole, action, lifecycleStatus, reason, fullSnapshot),
        /CHECK constraint failed/
      );
    }
  } finally {
    database.close();
    temporary.cleanup();
  }
});

test("Prisma schema declares REOPENED_SAVED without changing Ballot lifecycle states", () => {
  const schema = readFileSync(
    join(repositoryRoot, "prisma", "schema.prisma"),
    "utf8"
  );

  assert.match(
    schema,
    /enum BallotRevisionAction\s*{\s*DRAFT_SAVED\s*SUBMITTED\s*REOPENED\s*REOPENED_SAVED\s*CORRECTED\s*}/
  );
  assert.match(
    schema,
    /enum BallotLifecycleStatus\s*{\s*DRAFT\s*SUBMITTED\s*REOPENED\s*}/
  );
});
