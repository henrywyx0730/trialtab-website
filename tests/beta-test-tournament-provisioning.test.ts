import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";
import {
  BETA_TEST_TOURNAMENT,
  BetaTestTournamentProvisioningError,
  createBetaTestTournamentProvisioningService,
} from "../lib/tournaments/beta-test-tournament-provisioning";
import {
  BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION,
  BetaTestTournamentCliError,
  parseBetaTestTournamentCliArguments,
  runBetaTestTournamentCli,
} from "../lib/tournaments/beta-test-tournament-cli";
import {
  FirstTournamentProvisioningError,
  createFirstTournamentProvisioningService,
} from "../lib/tournaments/first-tournament-provisioning";
import {
  BetaTestTournamentDatabaseConfigurationError,
  PERSISTENT_BETA_TARGET,
  resolveBetaTestTournamentDatabaseConfiguration,
  verifyBetaTestTournamentDatabase,
} from "../scripts/beta-test-tournament-database";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const directHost = PERSISTENT_BETA_TARGET.host;
const pooledHost = directHost.replace(/^([^.]+)\./u, "$1-pooler.");
const role = PERSISTENT_BETA_TARGET.role;
const database = PERSISTENT_BETA_TARGET.databaseName;
const branchId = PERSISTENT_BETA_TARGET.branchId;

// Fake credentials only; no test opens a PostgreSQL connection.
function betaEnvironment(
  overrides: Readonly<Record<string, string | undefined>> = {}
): Record<string, string | undefined> {
  return {
    DATABASE_URL: "",
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${role}:not-a-real-secret@${pooledHost}/${database}?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${role}:not-a-real-secret@${directHost}/${database}?sslmode=require`,
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: database,
    TRIALTAB_POSTGRES_EXPECTED_HOST: directHost,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: role,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: branchId,
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "beta",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:${database}@${directHost}`,
    TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM: `staging:beta:${branchId}:${database}@${directHost}`,
    ...overrides,
  };
}

function rejectsTarget(environment: Record<string, string | undefined>) {
  assert.throws(
    () => resolveBetaTestTournamentDatabaseConfiguration(environment),
    BetaTestTournamentDatabaseConfigurationError
  );
}

test("Beta test-Tournament CLI requires a separate exact create confirmation", () => {
  assert.deepEqual(parseBetaTestTournamentCliArguments(["preflight"]), {
    command: "preflight",
  });
  assert.deepEqual(
    parseBetaTestTournamentCliArguments([
      "create",
      "--confirm",
      BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION,
    ]),
    { command: "create" }
  );
  for (const argv of [
    [],
    ["create"],
    ["create", "--confirm"],
    ["create", "--confirm", "CREATE_FIRST_TOURNAMENT"],
    ["create", "--confirm", "create_beta_test_tournament"],
    ["preflight", "--confirm", BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION],
    ["create", "--confirm", BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION, "extra"],
    ["create", "--name", "Other", "--confirm", BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION],
    ["delete"],
  ]) {
    assert.throws(
      () => parseBetaTestTournamentCliArguments(argv),
      BetaTestTournamentCliError,
      JSON.stringify(argv)
    );
  }
});

test("Beta test-Tournament target accepts only the pinned Persistent Beta runtime connection", () => {
  assert.deepEqual(resolveBetaTestTournamentDatabaseConfiguration(betaEnvironment()), {
    backend: "postgresql",
    branchId,
    databaseName: database,
    dataPartition: "beta",
    environment: "staging",
    host: directHost,
    role,
  });

  const mainBranch = "br-steep-violet-b83z6msb";
  const checkpointBranch = "br-misty-feather-b89fp502";
  for (const forbidden of [mainBranch, checkpointBranch, "br-other-branch-1234"]) {
    rejectsTarget(
      betaEnvironment({
        TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: forbidden,
        TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM: `staging:beta:${forbidden}:${database}@${directHost}`,
      })
    );
  }

  // A copy of Persistent Beta (such as the recovery checkpoint) carries the
  // same identity marker, so its different endpoint host must be rejected.
  const checkpointHost = "ep-other-endpoint-a1b2c3d4.c-14.us-east-1.aws.neon.tech";
  const checkpointPooled = "ep-other-endpoint-a1b2c3d4-pooler.c-14.us-east-1.aws.neon.tech";
  rejectsTarget(
    betaEnvironment({
      TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${role}:not-a-real-secret@${checkpointPooled}/${database}?sslmode=require`,
      TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${role}:not-a-real-secret@${checkpointHost}/${database}?sslmode=require`,
      TRIALTAB_POSTGRES_EXPECTED_HOST: checkpointHost,
      TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:${database}@${checkpointHost}`,
      TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM: `staging:beta:${branchId}:${database}@${checkpointHost}`,
    })
  );

  // The owner role is not needed and is refused.
  rejectsTarget(
    betaEnvironment({
      TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://neondb_owner:not-a-real-secret@${pooledHost}/${database}?sslmode=require`,
      TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://neondb_owner:not-a-real-secret@${directHost}/${database}?sslmode=require`,
      TRIALTAB_POSTGRES_EXPECTED_ROLE: "neondb_owner",
    })
  );

  // Official partition and production targets are refused.
  rejectsTarget(
    betaEnvironment({
      TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "production",
      TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "official",
      TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `production:${database}@${directHost}`,
    })
  );
  rejectsTarget(betaEnvironment({ TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "official" }));
  rejectsTarget(betaEnvironment({ TRIALTAB_DATA_PARTITION: "official" }));
  rejectsTarget(betaEnvironment({ TRIALTAB_APPLICATION_MODE: "official" }));

  // Confirmation, ambient database, and deployment-runtime guards.
  rejectsTarget(betaEnvironment({ TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM: undefined }));
  rejectsTarget(
    betaEnvironment({
      TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM: `staging:main:${database}@${directHost}`,
    })
  );
  rejectsTarget(betaEnvironment({ DATABASE_URL: "file:/tmp/other.db" }));
  rejectsTarget(betaEnvironment({ VERCEL: "1" }));
  rejectsTarget(betaEnvironment({ TRIALTAB_DATABASE_BACKEND: "sqlite" }));
  rejectsTarget(
    betaEnvironment({
      TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${role}:not-a-real-secret@${pooledHost}/${database}?sslmode=require`,
    })
  );
});

function identityDatabase(rows: unknown[]) {
  return {
    async $queryRawUnsafe<T>(query: string): Promise<T> {
      if (query.includes("shobj_description")) return rows as T;
      if (query.includes("has_table_privilege")) {
        return [{ tournament_select: true, tournament_insert: true }] as T;
      }
      throw new Error("unexpected query");
    },
  };
}

function markerRow(overrides: Partial<{ branchId: string; dataPartition: "beta" | "official"; role: string }> = {}) {
  return {
    database_name: database,
    role_name: overrides.role ?? role,
    identity_marker: createPostgresqlDatabaseIdentityComment({
      databaseName: database,
      branchId: overrides.branchId ?? branchId,
      dataPartition: overrides.dataPartition ?? "beta",
    }),
  };
}

test("Beta test-Tournament verification requires the database's own Beta identity marker and INSERT privilege", async () => {
  const configuration = resolveBetaTestTournamentDatabaseConfiguration(betaEnvironment());
  await verifyBetaTestTournamentDatabase(identityDatabase([markerRow()]), configuration);

  for (const rows of [
    [],
    [markerRow({ branchId: "br-steep-violet-b83z6msb" })],
    [markerRow({ branchId: "br-misty-feather-b89fp502" })],
    [markerRow({ dataPartition: "official" })],
    [markerRow({ role: "neondb_owner" })],
    [{ ...markerRow(), identity_marker: null }],
    [markerRow(), markerRow()],
  ]) {
    await assert.rejects(
      verifyBetaTestTournamentDatabase(identityDatabase(rows), configuration),
      BetaTestTournamentDatabaseConfigurationError
    );
  }

  const noInsert = {
    async $queryRawUnsafe<T>(query: string): Promise<T> {
      if (query.includes("shobj_description")) return [markerRow()] as T;
      return [{ tournament_select: true, tournament_insert: false }] as T;
    },
  };
  await assert.rejects(
    verifyBetaTestTournamentDatabase(noInsert, configuration),
    BetaTestTournamentDatabaseConfigurationError
  );
});

async function withSqlite<T>(
  run: (input: {
    database: PrismaClient;
    service: ReturnType<typeof createBetaTestTournamentProvisioningService>;
  }) => Promise<T>
) {
  const temporary = createDisposableTestDatabase("trialtab-beta-test-tournament-");
  deployCommittedMigrations(process.cwd(), temporary);
  const client = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  const service = createBetaTestTournamentProvisioningService({
    database: client,
    backend: "sqlite",
  });
  try {
    return await run({ database: client, service });
  } finally {
    await client.$disconnect();
    temporary.cleanup();
  }
}

async function seedExistingTournament(client: PrismaClient) {
  const tournament = await client.tournament.create({
    data: {
      name: "Existing Fixture Tournament",
      rounds: 4,
      format: "4v4",
      rankingFormulaVersion: "opponent_adjusted_v2",
    },
  });
  const team = await client.team.create({
    data: { tournamentId: tournament.id, teamNumber: "101", name: "Fixture Team" },
  });
  return { tournament, team };
}

async function snapshot(client: PrismaClient) {
  return {
    tournaments: await client.tournament.findMany({ orderBy: { id: "asc" } }),
    teams: await client.team.findMany({ orderBy: { id: "asc" } }),
    users: await client.user.count(),
    judges: await client.judge.count(),
    memberships: await client.tournamentMembership.count(),
    roleGrants: await client.tournamentRoleGrant.count(),
    identities: await client.tournamentIdentity.count(),
    bootstrapGrants: await client.adminBootstrapGrant.count(),
    pairings: await client.pairing.count(),
  };
}

async function expectProvisioningError(
  operation: Promise<unknown>,
  code: BetaTestTournamentProvisioningError["code"]
) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof BetaTestTournamentProvisioningError);
    assert.equal(error.code, code);
    return true;
  });
}

test("Beta test-Tournament preflight writes nothing and create adds exactly one fixed Tournament", async () => {
  await withSqlite(async ({ database: client, service }) => {
    const existing = await seedExistingTournament(client);
    const before = await snapshot(client);

    assert.deepEqual(await service.preflight(), {
      kind: "ELIGIBLE",
      tournament: BETA_TEST_TOURNAMENT,
      existingTournamentCount: 1,
    });
    assert.deepEqual(await snapshot(client), before);

    const created = await service.create();
    assert.deepEqual(created, { kind: "CREATED", tournament: BETA_TEST_TOURNAMENT });

    const after = await snapshot(client);
    assert.equal(after.tournaments.length, 2);
    assert.deepEqual(
      after.tournaments.find((row) => row.id === existing.tournament.id),
      before.tournaments[0]
    );
    const stored = after.tournaments.find((row) => row.id === BETA_TEST_TOURNAMENT.id);
    assert.ok(stored);
    assert.equal(stored.name, BETA_TEST_TOURNAMENT.name);
    assert.equal(stored.rounds, BETA_TEST_TOURNAMENT.rounds);
    assert.equal(stored.format, BETA_TEST_TOURNAMENT.format);
    assert.equal(stored.rankingFormulaVersion, BETA_TEST_TOURNAMENT.rankingFormulaVersion);
    assert.deepEqual(
      { ...after, tournaments: [] },
      { ...before, tournaments: [] },
      "no Judges, teams, participants, memberships, or admin grants are created"
    );
  });
});

test("Beta test-Tournament repeated execution is idempotent and writes nothing", async () => {
  await withSqlite(async ({ database: client, service }) => {
    await seedExistingTournament(client);
    await service.create();
    const afterFirst = await snapshot(client);

    assert.deepEqual(await service.create(), {
      kind: "ALREADY_PROVISIONED",
      tournament: BETA_TEST_TOURNAMENT,
    });
    assert.deepEqual(await service.preflight(), {
      kind: "ALREADY_PROVISIONED",
      tournament: BETA_TEST_TOURNAMENT,
    });
    assert.deepEqual(await snapshot(client), afterFirst);

    const concurrent = await Promise.allSettled([service.create(), service.create()]);
    for (const result of concurrent) {
      assert.equal(result.status, "fulfilled");
    }
    assert.deepEqual(await snapshot(client), afterFirst);
  });
});

test("Beta test-Tournament refuses a conflicting identity or name without writing", async () => {
  await withSqlite(async ({ database: client, service }) => {
    await client.tournament.create({
      data: {
        id: BETA_TEST_TOURNAMENT.id,
        name: "Some Other Tournament",
        rounds: 4,
        format: "6v6",
        rankingFormulaVersion: "opponent_adjusted_v2",
      },
    });
    const before = await snapshot(client);
    await expectProvisioningError(service.preflight(), "TOURNAMENT_ID_CONFLICT");
    await expectProvisioningError(service.create(), "TOURNAMENT_ID_CONFLICT");
    assert.deepEqual(await snapshot(client), before);
  });

  await withSqlite(async ({ database: client, service }) => {
    await client.tournament.create({
      data: {
        name: BETA_TEST_TOURNAMENT.name,
        rounds: 1,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      },
    });
    const before = await snapshot(client);
    await expectProvisioningError(service.preflight(), "TOURNAMENT_NAME_CONFLICT");
    await expectProvisioningError(service.create(), "TOURNAMENT_NAME_CONFLICT");
    assert.deepEqual(await snapshot(client), before);
  });
});

test("first-Tournament provisioning still refuses a non-empty database after a Beta test Tournament", async () => {
  await withSqlite(async ({ database: client, service }) => {
    await service.create();
    const firstTournament = createFirstTournamentProvisioningService({
      database: client,
      backend: "sqlite",
    });
    await assert.rejects(
      firstTournament.preflight({
        name: "Another Tournament",
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      }),
      (error: unknown) =>
        error instanceof FirstTournamentProvisioningError &&
        error.code === "DATABASE_NOT_EMPTY"
    );
  });
});

test("Beta test-Tournament CLI output is bounded and states whether data was written", async () => {
  const lines: string[] = [];
  await runBetaTestTournamentCli({
    argv: ["preflight"],
    operations: {
      async preflight() {
        return { kind: "ELIGIBLE", tournament: BETA_TEST_TOURNAMENT, existingTournamentCount: 1 };
      },
      async create() {
        throw new Error("create must not run during preflight");
      },
    },
    writeOutput: (line) => lines.push(line),
  });
  assert.ok(lines.includes("Beta test-Tournament preflight passed."));
  assert.ok(lines.includes(`Tournament ID: ${BETA_TEST_TOURNAMENT.id}`));
  assert.ok(lines.includes("Existing Tournaments: 1"));
  assert.ok(lines.includes("No data was written."));

  const createLines: string[] = [];
  await runBetaTestTournamentCli({
    argv: ["create", "--confirm", BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION],
    operations: {
      async preflight() {
        throw new Error("unused");
      },
      async create() {
        return { kind: "ALREADY_PROVISIONED", tournament: BETA_TEST_TOURNAMENT };
      },
    },
    writeOutput: (line) => createLines.push(line),
  });
  assert.ok(createLines.includes("Beta test Tournament already exists."));
  assert.ok(createLines.includes("No data was written."));
});
