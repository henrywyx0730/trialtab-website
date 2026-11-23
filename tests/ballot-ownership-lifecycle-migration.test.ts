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
const migration =
  "20261016000000_add_ballot_ownership_and_lifecycle_foundation";

function migrationSql() {
  return readFileSync(join(migrationsRoot, migration, "migration.sql"), "utf8");
}

function applyMigrationsBeforeBallotFoundation(database: TestSqliteDatabase) {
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
      'Legacy Judge', 'Legacy Judge'
    );

    INSERT INTO "Judge" (id, tournamentId, name, accessCode)
    VALUES ('judge-x', 'tournament-x', 'Legacy Judge', 'legacy-code');

    INSERT INTO "JudgeAssignment" (id, pairingId, judgeId, status)
    VALUES ('assignment-x', 'pairing-x', 'judge-x', 'submitted');

    INSERT INTO "Ballot" (
      id, pairingId, judgeName, prosecutionTotal, defenseTotal,
      winnerTeamId, margin, generalComments, submitted
    ) VALUES
      (
        'ballot-submitted', 'pairing-x', 'Legacy Judge', 100, 90,
        'team-p', 10, 'Preserve submitted ballot', 1
      ),
      (
        'ballot-draft', 'pairing-x', 'Legacy Draft Judge', NULL, NULL,
        NULL, NULL, 'Preserve draft ballot', 0
      );

    INSERT INTO "Score" (
      id, ballotId, side, category, slot, value, comment
    ) VALUES (
      'score-x', 'ballot-submitted', 'P', 'opening', NULL, 10,
      'Preserve score comment'
    );

    INSERT INTO "AwardNomination" (
      id, ballotId, teamId, studentName, category, side, rank, points
    ) VALUES (
      'award-x', 'ballot-submitted', 'team-p', 'Legacy Student',
      'attorney', 'P', 1, 5
    );
  `);
}

function baseBallots(database: TestSqliteDatabase) {
  return database
    .prepare(
      `SELECT id, pairingId, judgeName, prosecutionTotal, defenseTotal,
              winnerTeamId, margin, generalComments, submitted, createdAt
       FROM "Ballot" ORDER BY id`
    )
    .all();
}

test("ballot ownership migration preserves historical scoring without inferring owners", () => {
  const temporary = createDisposableTestDatabase(
    "numt-ballot-foundation-upgrade-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    applyMigrationsBeforeBallotFoundation(database);
    seedHistoricalFixture(database);
    const before = {
      ballots: baseBallots(database),
      assignments: database
        .prepare(`SELECT * FROM "JudgeAssignment" ORDER BY id`)
        .all(),
      scores: database.prepare(`SELECT * FROM "Score" ORDER BY id`).all(),
      awards: database
        .prepare(`SELECT * FROM "AwardNomination" ORDER BY id`)
        .all(),
      ranking: database
        .prepare(`SELECT rankingFormulaVersion FROM "Tournament"`)
        .get(),
    };

    database.exec(migrationSql());

    assert.deepEqual(baseBallots(database), before.ballots);
    assert.deepEqual(
      database.prepare(`SELECT * FROM "Score" ORDER BY id`).all(),
      before.scores
    );
    assert.deepEqual(
      database.prepare(`SELECT * FROM "AwardNomination" ORDER BY id`).all(),
      before.awards
    );
    assert.deepEqual(
      database.prepare(`SELECT rankingFormulaVersion FROM "Tournament"`).get(),
      before.ranking
    );
    assert.deepEqual(
      database
        .prepare(
          `SELECT id, position FROM "JudgeAssignment" ORDER BY id`
        )
        .all(),
      [{ id: "assignment-x", position: null }]
    );
    assert.deepEqual(
      database
        .prepare(
          `SELECT id, provenance, lifecycleStatus, judgeAssignmentId
           FROM "Ballot" ORDER BY id`
        )
        .all(),
      [
        {
          id: "ballot-draft",
          provenance: "HISTORICAL_UNATTRIBUTED",
          lifecycleStatus: "DRAFT",
          judgeAssignmentId: null,
        },
        {
          id: "ballot-submitted",
          provenance: "HISTORICAL_UNATTRIBUTED",
          lifecycleStatus: "SUBMITTED",
          judgeAssignmentId: null,
        },
      ]
    );
    assert.equal(
      (database
        .prepare(`SELECT COUNT(*) AS count FROM "BallotRevision"`)
        .get() as { count: number }).count,
      0
    );
    assert.equal(
      (database
        .prepare(
          `SELECT COUNT(*) AS count FROM "JudgeAssignment"
           WHERE id = 'assignment-x' AND pairingId = 'pairing-x'
             AND judgeId = 'judge-x' AND status = 'submitted'`
        )
        .get() as { count: number }).count,
      1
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

function seedFreshFoundation(database: TestSqliteDatabase) {
  database.exec(`
    INSERT INTO "Tournament" (id, name, rounds, format)
    VALUES ('tournament-x', 'Tournament X', 4, '4v4');

    INSERT INTO "Team" (id, tournamentId, teamNumber)
    VALUES
      ('team-p', 'tournament-x', '1'),
      ('team-d', 'tournament-x', '2');

    INSERT INTO "Pairing" (
      id, tournamentId, roundNumber, prosecutionId, defenseId
    ) VALUES
      ('pairing-1', 'tournament-x', 1, 'team-p', 'team-d'),
      ('pairing-2', 'tournament-x', 2, 'team-d', 'team-p');

    INSERT INTO "Judge" (id, tournamentId, name, accessCode)
    VALUES
      ('judge-p', 'tournament-x', 'Presiding Judge', 'code-p'),
      ('judge-s', 'tournament-x', 'Scoring Judge', 'code-s');

    INSERT INTO "JudgeAssignment" (
      id, pairingId, judgeId, status, position
    ) VALUES
      ('assignment-p', 'pairing-1', 'judge-p', 'assigned', 'PRESIDING'),
      ('assignment-s', 'pairing-1', 'judge-s', 'assigned', 'SCORING'),
      ('assignment-other', 'pairing-2', 'judge-p', 'assigned', 'SCORING');

    INSERT INTO "User" (id, createdAt, updatedAt)
    VALUES
      ('admin-user', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
      ('judge-user', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
  `);
}

test("fresh ballot foundation enforces assignment ownership, provenance, and lifecycle", () => {
  const temporary = createDisposableTestDatabase(
    "numt-ballot-foundation-fresh-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    assert.equal(deployCommittedMigrations(repositoryRoot, temporary).status, 0);
    assert.equal(
      readdirSync(migrationsRoot).filter((entry) => /^\d/.test(entry)).length,
      24
    );
    seedFreshFoundation(database);

    database.exec(`
      INSERT INTO "Ballot" (
        id, pairingId, judgeName, submitted, provenance,
        lifecycleStatus, judgeAssignmentId
      ) VALUES (
        'online-ballot', 'pairing-1', 'Presiding Judge', 0,
        'JUDGE_ONLINE', 'DRAFT', 'assignment-p'
      );

      INSERT INTO "Ballot" (
        id, pairingId, judgeName, submitted, provenance, lifecycleStatus
      ) VALUES
        (
          'paper-ballot-1', 'pairing-1', 'Paper Judge 1', 1,
          'ADMIN_PAPER', 'SUBMITTED'
        ),
        (
          'paper-ballot-2', 'pairing-1', 'Paper Judge 2', 1,
          'ADMIN_PAPER', 'SUBMITTED'
        );
    `);

    assert.throws(
      () =>
        database.exec(`
          INSERT INTO "Ballot" (
            id, pairingId, judgeName, submitted, provenance,
            lifecycleStatus, judgeAssignmentId
          ) VALUES (
            'duplicate-online', 'pairing-1', 'Presiding Judge', 0,
            'JUDGE_ONLINE', 'DRAFT', 'assignment-p'
          )
        `),
      /UNIQUE constraint failed/
    );
    assert.throws(
      () =>
        database.exec(`
          INSERT INTO "Ballot" (
            id, pairingId, judgeName, submitted, provenance,
            lifecycleStatus, judgeAssignmentId
          ) VALUES (
            'wrong-pairing', 'pairing-2', 'Scoring Judge', 0,
            'JUDGE_ONLINE', 'DRAFT', 'assignment-s'
          )
        `),
      /FOREIGN KEY constraint failed/
    );
    assert.throws(
      () =>
        database.exec(`
          INSERT INTO "Ballot" (
            id, pairingId, judgeName, submitted, provenance, lifecycleStatus
          ) VALUES (
            'owner-missing', 'pairing-1', 'Judge', 0,
            'JUDGE_ONLINE', 'DRAFT'
          )
        `),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        database.exec(`
          INSERT INTO "Ballot" (
            id, pairingId, judgeName, submitted, provenance,
            lifecycleStatus, judgeAssignmentId
          ) VALUES (
            'paper-with-owner', 'pairing-1', 'Judge', 1,
            'ADMIN_PAPER', 'SUBMITTED', 'assignment-s'
          )
        `),
      /CHECK constraint failed/
    );

    for (const [submitted, lifecycleStatus] of [
      [1, "DRAFT"],
      [0, "SUBMITTED"],
      [1, "REOPENED"],
    ] as const) {
      assert.throws(
        () =>
          database
            .prepare(
              `INSERT INTO "Ballot" (
                id, pairingId, judgeName, submitted, provenance, lifecycleStatus
              ) VALUES (?, 'pairing-1', 'Judge', ?, 'ADMIN_PAPER', ?)`
            )
            .run(`invalid-${submitted}-${lifecycleStatus}`, submitted, lifecycleStatus),
        /CHECK constraint failed/
      );
    }

    assert.throws(
      () =>
        database.exec(`
          INSERT INTO "JudgeAssignment" (
            id, pairingId, judgeId, status, position
          ) VALUES (
            'invalid-position', 'pairing-2', 'judge-s', 'assigned', 'CHAIR'
          )
        `),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        database.exec(`DELETE FROM "JudgeAssignment" WHERE id = 'assignment-p'`),
      /FOREIGN KEY constraint failed/
    );
    assert.equal(
      (database
        .prepare(
          `SELECT COUNT(*) AS count FROM "JudgeAssignment"
           WHERE pairingId = 'pairing-1'`
        )
        .get() as { count: number }).count,
      2
    );
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    temporary.cleanup();
  }
});

test("ballot revisions retain attributed full snapshots and require ADMIN reasons", () => {
  const temporary = createDisposableTestDatabase(
    "numt-ballot-revision-fresh-",
    repositoryRoot
  );
  const database = temporary.openDatabase();
  try {
    database.exec("PRAGMA foreign_keys=ON");
    deployCommittedMigrations(repositoryRoot, temporary);
    seedFreshFoundation(database);
    database.exec(`
      INSERT INTO "Ballot" (
        id, pairingId, judgeName, prosecutionTotal, defenseTotal,
        submitted, provenance, lifecycleStatus
      ) VALUES (
        'paper-ballot', 'pairing-1', 'Paper Judge', 100, 90,
        1, 'ADMIN_PAPER', 'SUBMITTED'
      );
    `);
    const snapshot = JSON.stringify({
      ballot: {
        judgeName: "Paper Judge",
        prosecutionTotal: 100,
        defenseTotal: 90,
      },
      scores: [
        { side: "P", category: "opening", slot: null, value: 10 },
      ],
      awardNominations: [],
    });

    database
      .prepare(
        `INSERT INTO "BallotRevision" (
          id, ballotId, revisionNumber, actorUserId, actorRole, action,
          lifecycleStatus, snapshotVersion, snapshotJson
        ) VALUES (
          'revision-1', 'paper-ballot', 1, 'admin-user', 'ADMIN',
          'SUBMITTED', 'SUBMITTED', 1, ?
        )`
      )
      .run(snapshot);

    assert.deepEqual(
      database
        .prepare(
          `SELECT actorUserId, actorRole, action, lifecycleStatus,
                  snapshotVersion, snapshotJson
           FROM "BallotRevision" WHERE id = 'revision-1'`
        )
        .get(),
      {
        actorUserId: "admin-user",
        actorRole: "ADMIN",
        action: "SUBMITTED",
        lifecycleStatus: "SUBMITTED",
        snapshotVersion: 1,
        snapshotJson: snapshot,
      }
    );
    assert.throws(
      () =>
        database
          .prepare(
            `INSERT INTO "BallotRevision" (
              id, ballotId, revisionNumber, actorUserId, actorRole, action,
              lifecycleStatus, snapshotVersion, snapshotJson
            ) VALUES (
              'duplicate-revision', 'paper-ballot', 1, 'admin-user', 'ADMIN',
              'SUBMITTED', 'SUBMITTED', 1, ?
            )`
          )
          .run(snapshot),
      /UNIQUE constraint failed/
    );
    assert.throws(
      () =>
        database.exec(`
          INSERT INTO "BallotRevision" (
            id, ballotId, revisionNumber, actorUserId, actorRole, action,
            lifecycleStatus, snapshotVersion, snapshotJson
          ) VALUES (
            'invalid-json', 'paper-ballot', 2, 'admin-user', 'ADMIN',
            'SUBMITTED', 'SUBMITTED', 1, 'not-json'
          )
        `),
      /CHECK constraint failed/
    );

    for (const [id, action, role, reason] of [
      ["reopen-no-reason", "REOPENED", "ADMIN", null],
      ["reopen-blank-reason", "REOPENED", "ADMIN", "   "],
      ["judge-correction", "CORRECTED", "JUDGE", "Not allowed"],
    ] as const) {
      assert.throws(
        () =>
          database
            .prepare(
              `INSERT INTO "BallotRevision" (
                id, ballotId, revisionNumber, actorUserId, actorRole, action,
                lifecycleStatus, reason, snapshotVersion, snapshotJson
              ) VALUES (?, 'paper-ballot', 2, 'admin-user', ?, ?,
                        'REOPENED', ?, 1, ?)`
            )
            .run(id, role, action, reason, snapshot),
        /CHECK constraint failed/
      );
    }

    database
      .prepare(
        `INSERT INTO "BallotRevision" (
          id, ballotId, revisionNumber, actorUserId, actorRole, action,
          lifecycleStatus, reason, snapshotVersion, snapshotJson
        ) VALUES (
          'revision-2', 'paper-ballot', 2, 'admin-user', 'ADMIN',
          'REOPENED', 'REOPENED', 'Paper score requires review', 1, ?
        )`
      )
      .run(snapshot);

    assert.throws(
      () => database.exec(`DELETE FROM "Ballot" WHERE id = 'paper-ballot'`),
      /FOREIGN KEY constraint failed/
    );
    assert.throws(
      () => database.exec(`DELETE FROM "User" WHERE id = 'admin-user'`),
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

test("Prisma schema declares the bounded ballot ownership foundation", () => {
  const schema = readFileSync(join(repositoryRoot, "prisma", "schema.prisma"), "utf8");

  assert.match(
    schema,
    /enum JudgeAssignmentPosition\s*{\s*PRESIDING\s*SCORING\s*}/
  );
  assert.match(
    schema,
    /enum BallotProvenance\s*{\s*HISTORICAL_UNATTRIBUTED\s*ADMIN_PAPER\s*JUDGE_ONLINE\s*}/
  );
  assert.match(
    schema,
    /enum BallotLifecycleStatus\s*{\s*DRAFT\s*SUBMITTED\s*REOPENED\s*}/
  );
  assert.match(schema, /judgeAssignmentId\s+String\?/);
  assert.match(
    schema,
    /judgeAssignment\s+JudgeAssignment\?\s+@relation\(fields: \[judgeAssignmentId, pairingId\], references: \[id, pairingId\], onDelete: Restrict, onUpdate: Cascade\)/
  );
  assert.match(schema, /@@unique\(\[judgeAssignmentId, pairingId\]\)/);
  assert.match(schema, /model BallotRevision\s*{/);
  assert.match(schema, /@@unique\(\[ballotId, revisionNumber\]\)/);
});
