import { createRequire } from "node:module";
import {
  accessSync,
  closeSync,
  constants,
  openSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { resolveDatabaseConfiguration } from "../../lib/deployment/database-config.mjs";

const require = createRequire(import.meta.url);
const BetterSqlite3 = require("better-sqlite3");
const PRISMA_CLI = require.resolve("prisma/build/index.js");
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const DEPLOYMENT_MIGRATION_LOCK_SUFFIX = ".trialtab-migrate.lock";

function configureConnection(database) {
  database.pragma("foreign_keys = ON");
  database.pragma("journal_mode = WAL");
  database.pragma("busy_timeout = 5000");
  database.pragma("synchronous = FULL");
}

function assertVolumeAvailable(configuration, environment) {
  const volume = statSync(configuration.volumeRoot, { throwIfNoEntry: false });
  if (!volume?.isDirectory()) {
    throw new Error("Persistent SQLite volume is unavailable.");
  }
  accessSync(configuration.volumeRoot, constants.R_OK | constants.W_OK);

  const realVolumeRoot = realpathSync(configuration.volumeRoot);
  const realDatabaseParent = realpathSync(dirname(configuration.databasePath));
  const parentFromVolume = realDatabaseParent.startsWith(`${realVolumeRoot}/`)
    ? realDatabaseParent.slice(realVolumeRoot.length + 1)
    : realDatabaseParent === realVolumeRoot
      ? ""
      : null;
  if (parentFromVolume === null) {
    throw new Error("Deployment database parent resolves outside the persistent volume.");
  }

  if (
    environment.RAILWAY_ENVIRONMENT_ID &&
    environment.RAILWAY_VOLUME_MOUNT_PATH !== configuration.volumeRoot
  ) {
    throw new Error("Railway persistent volume is not mounted at the required path.");
  }

  const probePath = `${configuration.databasePath}.storage-probe`;
  writeFileSync(probePath, "ok", { encoding: "utf8", flag: "wx", mode: 0o600 });
  unlinkSync(probePath);
}

function verifyExclusiveSqliteLock(databasePath) {
  const first = new BetterSqlite3(databasePath, { timeout: 50 });
  const second = new BetterSqlite3(databasePath, { timeout: 50 });
  try {
    first.exec("BEGIN IMMEDIATE");
    let rejected = false;
    try {
      second.exec("BEGIN IMMEDIATE");
    } catch (error) {
      rejected = error?.code === "SQLITE_BUSY";
    }
    if (!rejected) {
      throw new Error("SQLite filesystem locking could not be verified.");
    }
  } finally {
    if (first.inTransaction) first.exec("ROLLBACK");
    if (second.inTransaction) second.exec("ROLLBACK");
    first.close();
    second.close();
  }
}

function runPrisma(arguments_, environment) {
  const result = spawnSync(process.execPath, [PRISMA_CLI, ...arguments_], {
    cwd: REPOSITORY_ROOT,
    env: environment,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error || result.status !== 0) {
    throw new Error("Deployment database migration failed.");
  }
}

async function runProductionMigrations({ environment }) {
  runPrisma(["migrate", "deploy"], environment);
  runPrisma(["migrate", "status"], environment);
  runPrisma(
    [
      "migrate",
      "diff",
      "--from-migrations",
      "prisma/migrations",
      "--to-config-datasource",
      "--exit-code",
    ],
    environment
  );
}

export function inspectDeploymentDatabase(databasePath) {
  const database = new BetterSqlite3(databasePath, { timeout: 5_000 });
  try {
    configureConnection(database);
    const integrity = database.pragma("integrity_check", { simple: true });
    const foreignKeyViolations = database.pragma("foreign_key_check");
    if (integrity !== "ok" || foreignKeyViolations.length !== 0) {
      throw new Error("SQLite integrity verification failed.");
    }

    const synchronous = database.pragma("synchronous", { simple: true });
    return {
      busyTimeoutMs: Number(database.pragma("busy_timeout", { simple: true })),
      foreignKeys: database.pragma("foreign_keys", { simple: true }) === 1,
      integrity,
      journalMode: database.pragma("journal_mode", { simple: true }),
      synchronous: synchronous === 2 ? "full" : String(synchronous),
    };
  } finally {
    database.close();
  }
}

/**
 * @param {{
 *   environment?: Record<string, string | undefined>,
 *   runMigrations?: (input: {
 *     databasePath: string,
 *     databaseUrl: string,
 *     environment: Record<string, string | undefined>
 *   }) => Promise<void>
 * }} [options]
 */
export async function prepareDeploymentDatabase({
  environment = process.env,
  runMigrations = runProductionMigrations,
} = {}) {
  const configuration = resolveDatabaseConfiguration(environment);
  if (!configuration.deploymentRuntime) {
    throw new Error("Deployment database preparation requires deployment runtime mode.");
  }
  assertVolumeAvailable(configuration, environment);

  const lockPath = `${configuration.databasePath}${DEPLOYMENT_MIGRATION_LOCK_SUFFIX}`;
  let lockDescriptor;
  let ownsLock = false;
  try {
    try {
      lockDescriptor = openSync(lockPath, "wx", 0o600);
      ownsLock = true;
    } catch (error) {
      if (error?.code === "EEXIST") {
        throw new Error("Deployment migration preparation is already active.");
      }
      throw error;
    }

    const database = new BetterSqlite3(configuration.databasePath, { timeout: 5_000 });
    try {
      configureConnection(database);
    } finally {
      database.close();
    }
    verifyExclusiveSqliteLock(configuration.databasePath);

    const migrationEnvironment = {
      ...environment,
      DATABASE_URL: configuration.databaseUrl,
    };
    await runMigrations({
      databasePath: configuration.databasePath,
      databaseUrl: configuration.databaseUrl,
      environment: migrationEnvironment,
    });

    return inspectDeploymentDatabase(configuration.databasePath);
  } finally {
    if (lockDescriptor !== undefined) closeSync(lockDescriptor);
    if (ownsLock) {
      try {
        unlinkSync(lockPath);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }
}
