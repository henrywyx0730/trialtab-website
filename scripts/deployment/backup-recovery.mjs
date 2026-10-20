import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { resolveBackupConfiguration } from "../../lib/deployment/backup-config.mjs";

const require = createRequire(import.meta.url);
const BetterSqlite3 = require("better-sqlite3");

function tableExists(database, tableName) {
  return Boolean(
    database
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get(tableName)
  );
}

function countRows(database, tableName) {
  if (!tableExists(database, tableName)) return 0;
  const row = database.prepare(`SELECT COUNT(*) AS count FROM "${tableName}"`).get();
  return Number(row.count);
}

function inspectDatabase(databasePath) {
  const database = new BetterSqlite3(databasePath, { readonly: true, timeout: 5_000 });
  try {
    database.pragma("foreign_keys = ON");
    const integrity = database.pragma("integrity_check", { simple: true });
    const foreignKeyViolations = database.pragma("foreign_key_check").length;
    if (integrity !== "ok" || foreignKeyViolations !== 0) {
      throw new Error("SQLite backup integrity verification failed.");
    }
    return {
      ballots: countRows(database, "Ballot"),
      ballotRevisions: countRows(database, "BallotRevision"),
      foreignKeyViolations,
      integrity,
    };
  } finally {
    database.close();
  }
}

function ensureNewFile(path) {
  if (existsSync(path) || existsSync(`${path}-wal`) || existsSync(`${path}-shm`)) {
    throw new Error("Backup or restore target already exists.");
  }
}

function formatTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export async function createVerifiedSqliteBackup({ sourcePath, destinationPath }) {
  ensureNewFile(destinationPath);
  mkdirSync(dirname(destinationPath), { recursive: true, mode: 0o700 });

  const source = new BetterSqlite3(sourcePath, { readonly: true, timeout: 5_000 });
  try {
    source.pragma("foreign_keys = ON");
    await source.backup(destinationPath);
  } finally {
    source.close();
  }
  chmodSync(destinationPath, 0o600);
  return inspectDatabase(destinationPath);
}

export function forceLitestreamSnapshot({ configuration, environment = process.env }) {
  const result = spawnSync(
    configuration.binaryPath,
    ["replicate", "-config", configuration.configPath, "-once", "-force-snapshot"],
    {
      env: environment,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    }
  );
  if (result.error || result.status !== 0) {
    throw new Error("Pre-migration remote snapshot failed.");
  }
}

export async function protectExistingDeploymentDatabase({
  environment = process.env,
  databasePath,
  now = new Date(),
  forceRemoteSnapshot = async ({ configuration }) =>
    forceLitestreamSnapshot({ configuration, environment }),
}) {
  const configuration = resolveBackupConfiguration(environment);
  if (configuration.databasePath !== resolve(databasePath)) {
    throw new Error("Backup database path does not match deployment configuration.");
  }

  const backupDirectory = join(configuration.volumeRoot, "backups", "pre-migration");
  const localBackupPath = join(
    backupDirectory,
    `${formatTimestamp(now)}-${basename(databasePath)}`
  );
  await createVerifiedSqliteBackup({ sourcePath: databasePath, destinationPath: localBackupPath });
  await forceRemoteSnapshot({
    configPath: configuration.configPath,
    configuration,
    databasePath,
  });
  return { localBackupPath };
}

export function validateRestoreTarget({ activeDatabasePath, targetPath, volumeRoot }) {
  const resolvedTarget = resolve(targetPath);
  const resolvedActive = resolve(activeDatabasePath);
  const recoveryRoot = resolve(volumeRoot, "recovery");
  const fromRecoveryRoot = relative(recoveryRoot, resolvedTarget);

  if (!isAbsolute(targetPath) || resolvedTarget === resolvedActive) {
    throw new Error("Restore target cannot be the active database.");
  }
  if (
    fromRecoveryRoot === "" ||
    dirname(resolvedTarget) !== recoveryRoot ||
    fromRecoveryRoot === ".." ||
    fromRecoveryRoot.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(fromRecoveryRoot)
  ) {
    throw new Error("Restore target must be a new file under the recovery directory.");
  }
  const realVolumeRoot = realpathSync(volumeRoot);
  const realRecoveryRoot = realpathSync(recoveryRoot);
  if (!realRecoveryRoot.startsWith(`${realVolumeRoot}/`)) {
    throw new Error("Restore directory resolves outside the persistent volume.");
  }
  ensureNewFile(resolvedTarget);
  return resolvedTarget;
}

export function verifyRestoredDatabase({
  databasePath,
  minimumBallots,
  minimumBallotRevisions,
}) {
  const result = inspectDatabase(databasePath);
  if (
    result.ballots < minimumBallots ||
    result.ballotRevisions < minimumBallotRevisions
  ) {
    throw new Error("Restored database does not contain representative ballot history.");
  }
  return result;
}
