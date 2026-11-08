import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanupBrowserTestDatabase,
  createBrowserTestDatabaseClient,
  resolveBrowserTestDatabaseConfiguration,
  sanitizeBrowserTestDatabaseState,
} from "./e2e/support/database";
import { createBrowserTestFixtureIds } from "./e2e/support/seed";
import { assertPostgresqlBaselineMigration } from "./support/postgresql-test-baseline";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { resolveBrowserVerificationProfile } from "./e2e/support/verification-profile";

const databaseName = "trialtab_concurrency_browser";
const role = "trialtab_concurrency_runner";
const branchId = "br-trialtab-concurrency-12345678";
const directHost = "ep-example.us-east-2.aws.neon.tech";
const pooledUrl =
  `postgresql://${role}:password@ep-example-pooler.us-east-2.aws.neon.tech/${databaseName}?sslmode=require&channel_binding=require`;
const directUrl =
  `postgresql://${role}:password@${directHost}/${databaseName}?sslmode=require&channel_binding=require`;

test("browser verification profiles keep isolated Judges runs independent", () => {
  assert.equal(resolveBrowserVerificationProfile([], {}), "full");
  assert.equal(
    resolveBrowserVerificationProfile(["tests/e2e/admin-judges.spec.ts"], {}),
    "admin-judges"
  );
  assert.equal(
    resolveBrowserVerificationProfile(
      ["tests/e2e/admin-judges.spec.ts", "tests/e2e/judge-ballot-smoke.spec.ts"],
      {}
    ),
    "full"
  );
  assert.equal(
    resolveBrowserVerificationProfile([], {
      TRIALTAB_E2E_VERIFICATION_PROFILE: "read-only",
    }),
    "read-only"
  );
  assert.throws(
    () =>
      resolveBrowserVerificationProfile([], {
        TRIALTAB_E2E_VERIFICATION_PROFILE: "unknown",
      }),
    /verification profile is invalid/
  );
});

function postgresqlEnvironment() {
  return {
    TRIALTAB_E2E_DATABASE_BACKEND: "postgresql",
    TRIALTAB_CONCURRENCY_DATABASE_URL: pooledUrl,
    TRIALTAB_CONCURRENCY_DIRECT_URL: directUrl,
    TRIALTAB_CONCURRENCY_EXPECTED_DATABASE: databaseName,
    TRIALTAB_CONCURRENCY_EXPECTED_DIRECT_HOST: directHost,
    TRIALTAB_CONCURRENCY_EXPECTED_ROLE: role,
    TRIALTAB_CONCURRENCY_EXPECTED_BRANCH_ID: branchId,
    TRIALTAB_CONCURRENCY_EXPECTED_DATA_PARTITION: "beta",
    TRIALTAB_CONCURRENCY_CONFIRM_WRITES:
      `CONCURRENCY_TEST:${databaseName}@${branchId}`,
    TRIALTAB_E2E_CONFIRM_POSTGRES_WRITES:
      `BROWSER_E2E:${databaseName}@${branchId}`,
  };
}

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
        TRIALTAB_APPLICATION_MODE: "beta",
        TRIALTAB_DATA_PARTITION: "beta",
        NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
        NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "http://127.0.0.1:3418",
        NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "http://127.0.0.1:3417",
        NUMT_PUBLIC_APP_ORIGIN: "http://127.0.0.1:3417",
      },
      databaseIdentity: "sqlite-disposable",
    }
  );
});

test("PostgreSQL browser tests require matching guarded Neon URLs and write confirmation", () => {
  const configuration = resolveBrowserTestDatabaseConfiguration({
    ...postgresqlEnvironment(),
  });

  assert.equal(configuration.backend, "postgresql");
  assert.equal(configuration.databaseIdentity, databaseName);
  assert.deepEqual(configuration.applicationEnvironment, {
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: pooledUrl,
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: databaseName,
    TRIALTAB_POSTGRES_EXPECTED_HOST: directHost,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: role,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: branchId,
    TRIALTAB_APPLICATION_MODE: "beta",
    TRIALTAB_DATA_PARTITION: "beta",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "http://127.0.0.1:3418",
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "http://127.0.0.1:3417",
    NUMT_PUBLIC_APP_ORIGIN: "http://127.0.0.1:3417",
  });
  assert.deepEqual(configuration.postgresqlTarget, {
    branchId,
    dataPartition: "beta",
    databaseName,
    directHost,
    directUrl,
    role,
    runtimeUrl: pooledUrl,
  });
});

test("PostgreSQL browser tests fail closed without exact remote-write authorization", () => {
  for (const confirmation of [undefined, "BROWSER_E2E:wrong@branch"]) {
    assert.throws(
      () =>
        resolveBrowserTestDatabaseConfiguration({
          ...postgresqlEnvironment(),
          TRIALTAB_E2E_CONFIRM_POSTGRES_WRITES: confirmation,
        }),
      /browser database configuration is invalid/i
    );
  }
});

test("PostgreSQL browser tests reject inherited Official and deployment configuration", () => {
  for (const override of [
    { TRIALTAB_APPLICATION_MODE: "official" },
    { TRIALTAB_DATA_PARTITION: "official" },
    { NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official" },
    { NUMT_PUBLIC_APP_ORIGIN: "https://trialtab.org" },
    { NODE_ENV: "production" },
    { VERCEL: "1" },
    { VERCEL_ENV: "production" },
    { TRIALTAB_DEPLOYMENT_TARGET: "vercel" },
  ]) {
    assert.throws(
      () =>
        resolveBrowserTestDatabaseConfiguration({
          ...postgresqlEnvironment(),
          ...override,
        }),
      /browser database configuration is invalid/i
    );
  }
});

test("PostgreSQL browser baseline rejects mismatched or unfinished migration metadata", () => {
  const completed = {
    migration_name: "0001_complete_foundation",
    checksum: "expected-checksum",
    finished_at: new Date("2026-01-01T00:00:00.000Z"),
    rolled_back_at: null,
  };
  assert.doesNotThrow(() =>
    assertPostgresqlBaselineMigration([completed], "expected-checksum")
  );
  for (const migrations of [
    [{ ...completed, checksum: "wrong" }],
    [{ ...completed, finished_at: null }],
    [{ ...completed, rolled_back_at: new Date("2026-01-02T00:00:00.000Z") }],
    [completed, completed],
  ]) {
    assert.throws(
      () => assertPostgresqlBaselineMigration(migrations, "expected-checksum"),
      /baseline migration is invalid/i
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
    await database.authenticationChallenge.createMany({
      data: [
        {
          id: "fixture-challenge",
          selector: "MDEyMzQ1Njc4OWFiY2RlZg",
          purpose: "ACCOUNT_ESTABLISHMENT",
          normalizedEmail: "e2e-partial-cleanup@example.test",
          verifier: new Uint8Array(32).fill(1),
          verifierKeyVersion: "test-v1",
          expiresAt: new Date("2035-01-01T00:00:00.000Z"),
        },
        {
          id: "unrelated-challenge",
          selector: "ZmVkY2JhOTg3NjU0MzIxMA",
          purpose: "ACCOUNT_ESTABLISHMENT",
          normalizedEmail: "unrelated@example.test",
          verifier: new Uint8Array(32).fill(2),
          verifierKeyVersion: "test-v1",
          expiresAt: new Date("2035-01-01T00:00:00.000Z"),
        },
      ],
    });
    await database.tournament.create({
      data: {
        id: "unrelated-tournament",
        name: "Unrelated data",
        rounds: 1,
        format: "4v4",
      },
    });

    await cleanupBrowserTestDatabase({
      configuration,
      database,
      state: {
        database: {
          backend: "sqlite",
          databaseIdentity: configuration.databaseIdentity,
        },
        fixtureId: "e2e-partial-cleanup",
        fixtureIds,
      },
    });

    assert.equal(await database.tournament.count(), 1);
    assert.equal(
      await database.tournament.count({
        where: { id: "unrelated-tournament" },
      }),
      1
    );
    assert.equal(
      await database.authenticationChallenge.count({
        where: { id: "fixture-challenge" },
      }),
      0
    );
    assert.equal(
      await database.authenticationChallenge.count({
        where: { id: "unrelated-challenge" },
      }),
      1
    );
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});

test("browser cleanup rejects fixture IDs outside the recorded ownership scope", async () => {
  const temporary = createDisposableTestDatabase("trialtab-e2e-cleanup-guard-");
  deployCommittedMigrations(process.cwd(), temporary);
  const configuration = resolveBrowserTestDatabaseConfiguration({
    DATABASE_URL: temporary.databaseUrl,
  });
  const database = createBrowserTestDatabaseClient(configuration);
  const fixtureIds = createBrowserTestFixtureIds("e2e-cleanup-owner");
  await database.tournament.create({
    data: {
      id: fixtureIds.tournaments[0],
      name: "Owned fixture",
      rounds: 1,
      format: "4v4",
    },
  });

  try {
    await assert.rejects(
      cleanupBrowserTestDatabase({
        configuration,
        database,
        state: {
          database: {
            backend: "sqlite",
            databaseIdentity: configuration.databaseIdentity,
          },
          fixtureId: "e2e-different-owner",
          fixtureIds,
        },
      }),
      /unowned cleanup scope/i
    );
    assert.equal(await database.tournament.count(), 1);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});

test("browser cleanup rolls back every deletion when an unowned relationship blocks cleanup", async () => {
  const temporary = createDisposableTestDatabase("trialtab-e2e-cleanup-rollback-");
  deployCommittedMigrations(process.cwd(), temporary);
  const configuration = resolveBrowserTestDatabaseConfiguration({
    DATABASE_URL: temporary.databaseUrl,
  });
  const database = createBrowserTestDatabaseClient(configuration);
  const fixtureId = "e2e-cleanup-rollback";
  const fixtureIds = createBrowserTestFixtureIds(fixtureId);
  try {
    await database.tournament.create({
      data: {
        id: fixtureIds.tournaments[0],
        name: "Rollback fixture",
        rounds: 1,
        format: "4v4",
      },
    });
    await database.user.create({ data: { id: "unowned-cleanup-user" } });
    await database.tournamentMembership.create({
      data: {
        id: "unowned-cleanup-membership",
        userId: "unowned-cleanup-user",
        tournamentId: fixtureIds.tournaments[0],
        role: "JUDGE",
      },
    });

    await assert.rejects(
      cleanupBrowserTestDatabase({
        configuration,
        database,
        state: {
          database: {
            backend: "sqlite",
            databaseIdentity: configuration.databaseIdentity,
          },
          fixtureId,
          fixtureIds,
        },
      })
    );
    assert.equal(
      await database.tournament.count({
        where: { id: fixtureIds.tournaments[0] },
      }),
      1
    );
    assert.equal(
      await database.tournamentMembership.count({
        where: { id: "unowned-cleanup-membership" },
      }),
      1
    );
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});

test("browser cleanup removes UI-created teams, pairings, and Ballots only inside fixture tournaments", async () => {
  const temporary = createDisposableTestDatabase("trialtab-e2e-cleanup-created-");
  deployCommittedMigrations(process.cwd(), temporary);
  const configuration = resolveBrowserTestDatabaseConfiguration({
    DATABASE_URL: temporary.databaseUrl,
  });
  const database = createBrowserTestDatabaseClient(configuration);
  const fixtureId = "e2e-cleanup-created";
  const fixtureIds = createBrowserTestFixtureIds(fixtureId);
  try {
    for (const id of [fixtureIds.tournaments[0], "unrelated-tournament"]) {
      await database.tournament.create({
        data: { id, name: id, rounds: 1, format: "4v4" },
      });
      await database.team.createMany({
        data: [
          { id: `${id}-p`, tournamentId: id, teamNumber: "1" },
          { id: `${id}-d`, tournamentId: id, teamNumber: "2" },
        ],
      });
      await database.teamMember.create({
        data: { id: `${id}-member`, teamId: `${id}-p`, name: "Student" },
      });
      await database.pairing.create({
        data: {
          id: `${id}-pairing`,
          tournamentId: id,
          roundNumber: 1,
          prosecutionId: `${id}-p`,
          defenseId: `${id}-d`,
        },
      });
      await database.ballot.create({
        data: {
          id: `${id}-ballot`,
          pairingId: `${id}-pairing`,
          judgeName: "Paper Judge",
          lifecycleStatus: "SUBMITTED",
          submitted: true,
        },
      });
      await database.score.create({
        data: { id: `${id}-score`, ballotId: `${id}-ballot`, side: "P", category: "opening", value: 8 },
      });
    }

    await cleanupBrowserTestDatabase({
      configuration,
      database,
      state: {
        database: {
          backend: "sqlite",
          databaseIdentity: configuration.databaseIdentity,
        },
        fixtureId,
        fixtureIds,
      },
    });

    const remaining = async (tournamentId: string) => ({
      tournaments: await database.tournament.count({ where: { id: tournamentId } }),
      teams: await database.team.count({ where: { tournamentId } }),
      pairings: await database.pairing.count({ where: { tournamentId } }),
      ballots: await database.ballot.count({ where: { pairing: { tournamentId } } }),
      members: await database.teamMember.count({ where: { team: { tournamentId } } }),
    });
    assert.deepEqual(await remaining(fixtureIds.tournaments[0]), {
      tournaments: 0,
      teams: 0,
      pairings: 0,
      ballots: 0,
      members: 0,
    });
    assert.deepEqual(await remaining("unrelated-tournament"), {
      tournaments: 1,
      teams: 2,
      pairings: 1,
      ballots: 1,
      members: 1,
    });
    assert.equal(await database.score.count(), 1);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});
