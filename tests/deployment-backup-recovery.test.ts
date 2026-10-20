import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  createVerifiedSqliteBackup,
  protectExistingDeploymentDatabase,
  validateRestoreTarget,
  verifyRestoredDatabase,
} from "../scripts/deployment/backup-recovery.mjs";
import { resolveBackupConfiguration } from "../lib/deployment/backup-config.mjs";
import { restoreDeploymentDatabase } from "../scripts/deployment/restore.mjs";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

type SqliteDatabase = {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: unknown[]): unknown;
    all(...values: unknown[]): unknown[];
  };
};

const require = createRequire(import.meta.url);
const BetterSqlite3 = require("better-sqlite3") as new (
  path: string,
  options?: { readonly?: boolean }
) => SqliteDatabase;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "trialtab-backup-recovery-"));
  const volumeRoot = join(directory, "volume");
  const databasePath = join(volumeRoot, "trialtab.db");
  mkdirSync(volumeRoot);

  return {
    directory,
    volumeRoot,
    databasePath,
    environment: {
      NODE_ENV: "test" as const,
      TRIALTAB_DEPLOYMENT_RUNTIME: "1",
      TRIALTAB_BACKUP_ENVIRONMENT: "staging",
      TRIALTAB_SQLITE_VOLUME_ROOT: volumeRoot,
      TRIALTAB_LITESTREAM_DATABASE_PATH: databasePath,
      TRIALTAB_LITESTREAM_BINARY: "/usr/local/bin/litestream",
      TRIALTAB_LITESTREAM_CONFIG: "/etc/litestream.yml",
      TRIALTAB_LITESTREAM_SOCKET_PATH: join(volumeRoot, ".litestream.sock"),
      TRIALTAB_LITESTREAM_HEALTH_PATH: join(volumeRoot, ".litestream-health.json"),
      TRIALTAB_LITESTREAM_R2_BUCKET: "trialtab-staging-backups",
      TRIALTAB_LITESTREAM_R2_PREFIX: "staging/trialtab",
      TRIALTAB_LITESTREAM_R2_ENDPOINT:
        "https://example-account.r2.cloudflarestorage.com",
      TRIALTAB_LITESTREAM_R2_ACCESS_KEY_ID: "test-access-key",
      TRIALTAB_LITESTREAM_R2_SECRET_ACCESS_KEY: "test-secret-key",
      DATABASE_URL: `file:${databasePath}`,
    },
    cleanup() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function createRepresentativeDatabase(path: string) {
  const database = new BetterSqlite3(path);
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE Ballot (id TEXT PRIMARY KEY, status TEXT NOT NULL);
    CREATE TABLE BallotRevision (
      id TEXT PRIMARY KEY,
      ballotId TEXT NOT NULL REFERENCES Ballot(id) ON DELETE RESTRICT,
      sequence INTEGER NOT NULL,
      snapshot TEXT NOT NULL,
      UNIQUE(ballotId, sequence)
    );
    INSERT INTO Ballot (id, status) VALUES ('ballot-1', 'SUBMITTED');
    INSERT INTO BallotRevision (id, ballotId, sequence, snapshot)
      VALUES ('revision-1', 'ballot-1', 1, '{"tie":true}');
  `);
  database.close();
}

test("backup configuration requires isolated environment-prefixed R2 storage", () => {
  const temporary = fixture();
  try {
    const configuration = resolveBackupConfiguration(temporary.environment);
    assert.equal(configuration.environmentName, "staging");
    assert.equal(configuration.replicaPrefix, "staging/trialtab");

    assert.throws(
      () =>
        resolveBackupConfiguration({
          ...temporary.environment,
          TRIALTAB_LITESTREAM_R2_PREFIX: "production/trialtab",
        }),
      /environment-specific prefix/i
    );
    assert.throws(
      () =>
        resolveBackupConfiguration({
          ...temporary.environment,
          TRIALTAB_LITESTREAM_R2_ENDPOINT: "http://localhost:9000",
        }),
      /Cloudflare R2 endpoint/i
    );
  } finally {
    temporary.cleanup();
  }
});

test("SQLite backup preserves representative ballots and revision history", async () => {
  const temporary = fixture();
  const backupPath = join(temporary.volumeRoot, "backups", "snapshot.db");
  createRepresentativeDatabase(temporary.databasePath);

  try {
    const result = await createVerifiedSqliteBackup({
      sourcePath: temporary.databasePath,
      destinationPath: backupPath,
    });
    assert.equal(result.integrity, "ok");
    assert.equal(result.foreignKeyViolations, 0);
    assert.equal(result.ballots, 1);
    assert.equal(result.ballotRevisions, 1);

    const backup = new BetterSqlite3(backupPath, { readonly: true });
    const revision = backup
      .prepare("SELECT snapshot FROM BallotRevision WHERE id = ?")
      .get("revision-1") as { snapshot: string };
    backup.close();
    assert.equal(revision.snapshot, '{"tie":true}');
  } finally {
    temporary.cleanup();
  }
});

test("pre-migration protection verifies local backup before remote snapshot", async () => {
  const temporary = fixture();
  createRepresentativeDatabase(temporary.databasePath);
  const events: string[] = [];

  try {
    const result = await protectExistingDeploymentDatabase({
      environment: temporary.environment,
      databasePath: temporary.databasePath,
      now: new Date("2026-10-19T12:34:56.000Z"),
      async forceRemoteSnapshot({ configuration }) {
        events.push(`remote:${configuration.configPath}`);
      },
    });

    assert.equal(existsSync(result.localBackupPath), true);
    assert.match(result.localBackupPath, /20261019T123456Z-trialtab\.db$/);
    assert.deepEqual(events, ["remote:/etc/litestream.yml"]);
  } finally {
    temporary.cleanup();
  }
});

test("restore validation rejects the active database and existing targets", () => {
  const temporary = fixture();
  const recoveryRoot = join(temporary.volumeRoot, "recovery");
  mkdirSync(recoveryRoot);
  const targetPath = join(recoveryRoot, "restored.db");

  try {
    assert.throws(
      () =>
        validateRestoreTarget({
          activeDatabasePath: temporary.databasePath,
          targetPath: temporary.databasePath,
          volumeRoot: temporary.volumeRoot,
        }),
      /active database/i
    );
    createRepresentativeDatabase(targetPath);
    assert.throws(
      () =>
        validateRestoreTarget({
          activeDatabasePath: temporary.databasePath,
          targetPath,
          volumeRoot: temporary.volumeRoot,
        }),
      /already exists/i
    );
  } finally {
    temporary.cleanup();
  }
});

test("restored database verification fails closed on missing scoring history", () => {
  const temporary = fixture();
  createRepresentativeDatabase(temporary.databasePath);

  try {
    assert.deepEqual(
      verifyRestoredDatabase({
        databasePath: temporary.databasePath,
        minimumBallots: 1,
        minimumBallotRevisions: 1,
      }),
      {
        ballots: 1,
        ballotRevisions: 1,
        foreignKeyViolations: 0,
        integrity: "ok",
      }
    );
    assert.throws(
      () =>
        verifyRestoredDatabase({
          databasePath: temporary.databasePath,
          minimumBallots: 2,
          minimumBallotRevisions: 1,
        }),
      /representative ballot history/i
    );
  } finally {
    temporary.cleanup();
  }
});

test("operator restore workflow writes only a new recovery candidate", async () => {
  const temporary = fixture();
  const targetPath = join(temporary.volumeRoot, "recovery", "candidate.db");
  createRepresentativeDatabase(temporary.databasePath);
  let compatibilityChecked = false;

  try {
    const result = await restoreDeploymentDatabase({
      environment: temporary.environment,
      arguments_: [
        "--environment",
        "staging",
        "--confirm",
        "RESTORE-staging",
        "--target",
        targetPath,
        "--minimum-ballots",
        "1",
        "--minimum-ballot-revisions",
        "1",
      ],
      async runRestore() {
        const source = new BetterSqlite3(temporary.databasePath, { readonly: true });
        await (source as unknown as { backup(path: string): Promise<void> }).backup(
          targetPath
        );
        source.close();
      },
      async verifyCompatibility({ databasePath }) {
        compatibilityChecked = databasePath === targetPath;
      },
    });

    assert.equal(result.targetPath, targetPath);
    assert.equal(result.verification.ballots, 1);
    assert.equal(result.verification.ballotRevisions, 1);
    assert.equal(compatibilityChecked, true);
    assert.equal(existsSync(temporary.databasePath), true);
  } finally {
    temporary.cleanup();
  }
});

test("backup preserves migrated tournament scoring and excludes subsequent writes", async () => {
  const temporary = createDisposableTestDatabase("trialtab-full-recovery-");
  const backupPath = join(temporary.directory, "backup", "candidate.db");
  const database = temporary.openDatabase();

  try {
    assert.equal(deployCommittedMigrations(process.cwd(), temporary).status, 0);
    database.exec(`
      PRAGMA foreign_keys = ON;
      INSERT INTO Tournament (id, name, rounds, format, rankingFormulaVersion)
        VALUES ('t', 'Recovery Tournament', 4, '4v4', 'opponent_adjusted_v2');
      INSERT INTO Team (id, tournamentId, teamNumber, name) VALUES
        ('team-p', 't', '1', 'Prosecution'),
        ('team-d', 't', '2', 'Defense');
      INSERT INTO Pairing (
        id, tournamentId, roundNumber, prosecutionId, defenseId, room
      ) VALUES ('pairing', 't', 1, 'team-p', 'team-d', '101');
      INSERT INTO Judge (id, tournamentId, name, accessCode) VALUES
        ('judge-p', 't', 'Presiding Judge', 'unused-p'),
        ('judge-s', 't', 'Scoring Judge', 'unused-s');
      INSERT INTO JudgeAssignment (
        id, pairingId, judgeId, position, status
      ) VALUES
        ('assignment-p', 'pairing', 'judge-p', 'PRESIDING', 'submitted'),
        ('assignment-s', 'pairing', 'judge-s', 'SCORING', 'assigned');
      INSERT INTO User (id, createdAt, updatedAt)
        VALUES ('judge-user', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
      INSERT INTO Ballot (
        id, pairingId, judgeAssignmentId, judgeName,
        prosecutionTotal, defenseTotal, margin, provenance,
        lifecycleStatus, submitted
      ) VALUES (
        'ballot-tie', 'pairing', 'assignment-p', 'Presiding Judge',
        100, 100, 0, 'JUDGE_ONLINE', 'SUBMITTED', 1
      );
      INSERT INTO Score (id, ballotId, side, category, value) VALUES
        ('score-p', 'ballot-tie', 'P', 'opening', 10),
        ('score-d', 'ballot-tie', 'D', 'opening', 10);
      INSERT INTO BallotRevision (
        id, ballotId, revisionNumber, actorUserId, actorRole, action,
        lifecycleStatus, snapshotVersion, snapshotJson
      ) VALUES (
        'revision-tie', 'ballot-tie', 1, 'judge-user', 'JUDGE', 'SUBMITTED',
        'SUBMITTED', 1,
        '{"ballot":{"prosecutionTotal":100,"defenseTotal":100,"margin":0},"scores":[],"awardNominations":[]}'
      );
    `);

    const backup = await createVerifiedSqliteBackup({
      sourcePath: temporary.databasePath,
      destinationPath: backupPath,
    });
    assert.equal(backup.ballots, 1);
    assert.equal(backup.ballotRevisions, 1);

    database.exec(`
      INSERT INTO Ballot (
        id, pairingId, judgeName, prosecutionTotal, defenseTotal,
        winnerTeamId, margin, provenance, lifecycleStatus, submitted
      ) VALUES (
        'later-paper', 'pairing', 'Paper Judge', 110, 90,
        'team-p', 20, 'ADMIN_PAPER', 'SUBMITTED', 1
      );
    `);

    const restored = new BetterSqlite3(backupPath, { readonly: true });
    assert.deepEqual(
      restored
        .prepare(
          `SELECT name, rankingFormulaVersion FROM Tournament WHERE id = 't'`
        )
        .get(),
      { name: "Recovery Tournament", rankingFormulaVersion: "opponent_adjusted_v2" }
    );
    assert.deepEqual(
      restored
        .prepare(
          `SELECT prosecutionTotal, defenseTotal, margin FROM Ballot WHERE id = 'ballot-tie'`
        )
        .get(),
      { prosecutionTotal: 100, defenseTotal: 100, margin: 0 }
    );
    assert.deepEqual(
      restored
        .prepare(`SELECT COUNT(*) AS count FROM Ballot WHERE id = 'later-paper'`)
        .get(),
      { count: 0 }
    );
    assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(), []);
    restored.close();
  } finally {
    temporary.cleanup();
  }
});

test("Litestream configuration pins explicit retention and safe Cloudflare R2 fields", () => {
  const config = readFileSync("litestream.yml", "utf8");

  assert.match(config, /sync-interval:\s*1s/);
  assert.match(config, /interval:\s*1h/);
  assert.match(config, /retention:\s*720h/);
  assert.match(config, /validation:[\s\S]*interval:\s*6h/);
  assert.match(config, /type:\s*s3/);
  assert.match(config, /region:\s*auto/);
  assert.match(config, /TRIALTAB_LITESTREAM_R2_SECRET_ACCESS_KEY/);
  assert.match(
    config,
    /^\s*access-key-id:\s*\$\{TRIALTAB_LITESTREAM_R2_ACCESS_KEY_ID\}\s*$/m
  );
});

test(
  "official Litestream binary replicates subsequent writes and refuses restore overwrite",
  { skip: !process.env.LITESTREAM_TEST_BINARY },
  () => {
    const temporary = fixture();
    const binary = process.env.LITESTREAM_TEST_BINARY as string;
    const replicaPath = join(temporary.directory, "replica");
    const restoredPath = join(temporary.directory, "restored.db");
    const configPath = join(temporary.directory, "litestream-local.yml");
    createRepresentativeDatabase(temporary.databasePath);
    writeFileSync(
      configPath,
      `snapshot:\n  interval: 1h\n  retention: 24h\ndbs:\n  - path: ${temporary.databasePath}\n    replica:\n      type: file\n      path: ${replicaPath}\n`,
      "utf8"
    );

    try {
      const initial = spawnSync(
        binary,
        ["replicate", "-config", configPath, "-once", "-force-snapshot"],
        { encoding: "utf8" }
      );
      assert.equal(initial.status, 0, initial.stderr);

      const source = new BetterSqlite3(temporary.databasePath);
      source.exec(`
        INSERT INTO Ballot (id, status) VALUES ('ballot-2', 'SUBMITTED');
        INSERT INTO BallotRevision (id, ballotId, sequence, snapshot)
          VALUES ('revision-2', 'ballot-2', 1, '{"winner":"P"}');
      `);
      source.close();

      const subsequent = spawnSync(
        binary,
        ["replicate", "-config", configPath, "-once"],
        { encoding: "utf8" }
      );
      assert.equal(subsequent.status, 0, subsequent.stderr);

      const restore = spawnSync(
        binary,
        [
          "restore",
          "-config",
          configPath,
          "-integrity-check",
          "full",
          "-o",
          restoredPath,
          temporary.databasePath,
        ],
        { encoding: "utf8" }
      );
      assert.equal(restore.status, 0, restore.stderr);
      assert.equal(verifyRestoredDatabase({
        databasePath: restoredPath,
        minimumBallots: 2,
        minimumBallotRevisions: 2,
      }).ballotRevisions, 2);

      const overwrite = spawnSync(
        binary,
        [
          "restore",
          "-config",
          configPath,
          "-integrity-check",
          "full",
          "-o",
          restoredPath,
          temporary.databasePath,
        ],
        { encoding: "utf8" }
      );
      assert.notEqual(overwrite.status, 0);
    } finally {
      temporary.cleanup();
    }
  }
);

test(
  "official Litestream binary accepts the deployment configuration",
  { skip: !process.env.LITESTREAM_TEST_BINARY },
  () => {
    const temporary = fixture();
    const binary = process.env.LITESTREAM_TEST_BINARY;
    assert.ok(binary);
    createRepresentativeDatabase(temporary.databasePath);

    try {
      const result = spawnSync(
        binary,
        ["databases", "-config", "litestream.yml"],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          env: { ...process.env, ...temporary.environment },
        }
      );
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /trialtab\.db/);
    } finally {
      temporary.cleanup();
    }
  }
);
