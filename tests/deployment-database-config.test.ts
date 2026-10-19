import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createPrismaClient } from "../lib/prisma";
import {
  DeploymentDatabaseConfigurationError,
  resolveDatabaseConfiguration,
} from "../lib/deployment/database-config.mjs";

function deploymentEnvironment(
  changes: Record<string, string | undefined> = {}
) {
  return {
    TRIALTAB_DEPLOYMENT_RUNTIME: "1",
    TRIALTAB_SQLITE_VOLUME_ROOT: "/data",
    DATABASE_URL: "file:/data/trialtab-staging.db",
    ...changes,
  };
}

test("deployment database configuration requires a persistent absolute SQLite path", () => {
  const invalid = [
    deploymentEnvironment({ DATABASE_URL: undefined }),
    deploymentEnvironment({ DATABASE_URL: "" }),
    deploymentEnvironment({ DATABASE_URL: "file:./dev.db" }),
    deploymentEnvironment({ DATABASE_URL: "file:/tmp/trialtab.db" }),
    deploymentEnvironment({ DATABASE_URL: "postgresql://db.example/test" }),
    deploymentEnvironment({ TRIALTAB_SQLITE_VOLUME_ROOT: "data" }),
    deploymentEnvironment({ TRIALTAB_SQLITE_VOLUME_ROOT: undefined }),
  ];

  for (const environment of invalid) {
    assert.throws(
      () => resolveDatabaseConfiguration(environment),
      DeploymentDatabaseConfigurationError
    );
  }

  assert.deepEqual(resolveDatabaseConfiguration(deploymentEnvironment()), {
    databasePath: "/data/trialtab-staging.db",
    databaseUrl: "file:/data/trialtab-staging.db",
    deploymentRuntime: true,
    volumeRoot: "/data",
  });
});

test("local and disposable test database behavior remains available outside deployment", () => {
  assert.deepEqual(resolveDatabaseConfiguration({}), {
    databasePath: null,
    databaseUrl: "file:./dev.db",
    deploymentRuntime: false,
    volumeRoot: null,
  });

  const directory = mkdtempSync(join(tmpdir(), "trialtab-db-config-"));
  try {
    const databaseUrl = `file:${join(directory, "e2e.db")}`;
    assert.equal(
      resolveDatabaseConfiguration({ DATABASE_URL: databaseUrl }).databaseUrl,
      databaseUrl
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the Prisma production connection applies required SQLite settings", async () => {
  const directory = mkdtempSync(join(tmpdir(), "trialtab-prisma-config-"));
  const databasePath = join(directory, "application.db");
  const client = createPrismaClient({
    TRIALTAB_DEPLOYMENT_RUNTIME: "1",
    TRIALTAB_SQLITE_VOLUME_ROOT: directory,
    DATABASE_URL: `file:${databasePath}`,
  });

  try {
    const foreignKeys = await client.$queryRawUnsafe<Array<{ foreign_keys: bigint }>>(
      "PRAGMA foreign_keys"
    );
    const journalMode = await client.$queryRawUnsafe<Array<{ journal_mode: string }>>(
      "PRAGMA journal_mode"
    );
    const busyTimeout = await client.$queryRawUnsafe<Array<{ timeout: bigint }>>(
      "PRAGMA busy_timeout"
    );
    const synchronous = await client.$queryRawUnsafe<Array<{ synchronous: bigint }>>(
      "PRAGMA synchronous"
    );

    assert.equal(Number(foreignKeys[0]?.foreign_keys), 1);
    assert.equal(journalMode[0]?.journal_mode, "wal");
    assert.equal(Number(busyTimeout[0]?.timeout), 5_000);
    assert.equal(Number(synchronous[0]?.synchronous), 2);
  } finally {
    await client.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  }
});
