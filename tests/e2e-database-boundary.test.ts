import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanupBrowserTestDatabase,
  createBrowserTestDatabaseClient,
  resolveBrowserTestDatabaseConfiguration,
  sanitizeBrowserTestDatabaseState,
} from "./e2e/support/database";
import { createBrowserTestFixtureIds } from "./e2e/support/seed";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const databaseName = "trialtab_poc_schema_01";
const pooledUrl =
  `postgresql://role:password@ep-example-pooler.us-east-2.aws.neon.tech/${databaseName}?sslmode=require`;
const directUrl =
  `postgresql://role:password@ep-example.us-east-2.aws.neon.tech/${databaseName}?sslmode=require`;

test("browser tests keep SQLite as the default isolated backend", () => {
  assert.deepEqual(
    resolveBrowserTestDatabaseConfiguration({
      DATABASE_URL: "file:/tmp/trialtab-e2e/test.db",
    }),
    {
      backend: "sqlite",
      applicationEnvironment: {
        DATABASE_URL: "file:/tmp/trialtab-e2e/test.db",
        TRIALTAB_DATABASE_BACKEND: "sqlite",
      },
      databaseIdentity: "sqlite-disposable",
    }
  );
});

test("PostgreSQL browser tests require matching guarded Neon URLs and write confirmation", () => {
  const configuration = resolveBrowserTestDatabaseConfiguration({
    TRIALTAB_E2E_DATABASE_BACKEND: "postgresql",
    NEON_POC_DATABASE_URL: pooledUrl,
    NEON_POC_DIRECT_URL: directUrl,
    NEON_POC_CONFIRM_DISPOSABLE: databaseName,
    TRIALTAB_E2E_CONFIRM_REMOTE_WRITES: databaseName,
  });

  assert.equal(configuration.backend, "postgresql");
  assert.equal(configuration.databaseIdentity, databaseName);
  assert.deepEqual(configuration.applicationEnvironment, {
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: pooledUrl,
  });
});

test("PostgreSQL browser tests fail closed without exact remote-write authorization", () => {
  for (const confirmation of [undefined, "trialtab_poc_other"]) {
    assert.throws(
      () =>
        resolveBrowserTestDatabaseConfiguration({
          TRIALTAB_E2E_DATABASE_BACKEND: "postgresql",
          NEON_POC_DATABASE_URL: pooledUrl,
          NEON_POC_DIRECT_URL: directUrl,
          NEON_POC_CONFIRM_DISPOSABLE: databaseName,
          TRIALTAB_E2E_CONFIRM_REMOTE_WRITES: confirmation,
        }),
      /browser database configuration is invalid/i
    );
  }
});

test("browser fixture state never serializes database credentials", () => {
  const state = sanitizeBrowserTestDatabaseState({
    backend: "postgresql",
    databaseIdentity: databaseName,
    secretDatabaseUrl: pooledUrl,
  });

  assert.deepEqual(state, {
    backend: "postgresql",
    databaseIdentity: databaseName,
  });
  assert.doesNotMatch(JSON.stringify(state), /password|neon\.tech/u);
});

test("a precomputed cleanup scope removes a partially seeded fixture", async () => {
  const temporary = createDisposableTestDatabase("trialtab-e2e-cleanup-");
  deployCommittedMigrations(process.cwd(), temporary);
  const configuration = resolveBrowserTestDatabaseConfiguration({
    DATABASE_URL: temporary.databaseUrl,
  });
  const database = createBrowserTestDatabaseClient(configuration);
  const fixtureIds = createBrowserTestFixtureIds("e2e-partial-cleanup");

  try {
    await database.tournament.create({
      data: {
        id: fixtureIds.tournaments[0],
        name: "Partial fixture",
        rounds: 1,
        format: "4v4",
      },
    });

    await cleanupBrowserTestDatabase({
      database,
      state: {
        database: {
          backend: "sqlite",
          databaseIdentity: configuration.databaseIdentity,
        },
        fixtureIds,
      },
    });

    assert.equal(await database.tournament.count(), 0);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});
