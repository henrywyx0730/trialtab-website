import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient, type Prisma } from "../app/generated/prisma/client";
import {
  FirstTournamentProvisioningError,
  createFirstTournamentProvisioningService,
} from "../lib/tournaments/first-tournament-provisioning";
import {
  FirstTournamentCliError,
  FirstTournamentCliStageError,
  boundedFirstTournamentCliFailure,
  parseFirstTournamentCliArguments,
  runFirstTournamentCli,
  runFirstTournamentCliStage,
} from "../lib/tournaments/first-tournament-cli";
import { createAdminBootstrapGrantService } from "../lib/identity/admin-bootstrap-lifecycle";
import {
  FirstTournamentDatabaseConfigurationError,
  resolveFirstTournamentDatabaseConfiguration,
} from "../scripts/first-tournament-database";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const tournamentInput = {
  name: "TrialTab November 2026 Beta",
  rounds: 4,
  format: "4v4" as const,
  rankingFormulaVersion: "opponent_adjusted_v2" as const,
};
const directHost = "ep-trialtab-staging.us-east-1.aws.neon.tech";
const pooledHost = "ep-trialtab-staging-pooler.us-east-1.aws.neon.tech";
const stagingEnvironment = {
  DATABASE_URL: "",
  TRIALTAB_DATABASE_BACKEND: "postgresql",
  TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://neondb_owner:runtime-secret@${pooledHost}/neondb?sslmode=require`,
  TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://neondb_owner:direct-secret@${directHost}/neondb?sslmode=require`,
  TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
  TRIALTAB_POSTGRES_EXPECTED_BRANCH: "main",
  TRIALTAB_POSTGRES_EXPECTED_DATABASE: "neondb",
  TRIALTAB_POSTGRES_EXPECTED_HOST: directHost,
  TRIALTAB_POSTGRES_EXPECTED_ROLE: "neondb_owner",
  TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "br-staging-12345678",
  TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "beta",
  TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:neondb@${directHost}`,
  TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `staging:main:neondb@${directHost}`,
};

function argumentsFor(command: "preflight" | "create") {
  return [
    command,
    "--name",
    tournamentInput.name,
    "--rounds",
    String(tournamentInput.rounds),
    "--format",
    tournamentInput.format,
    "--ranking-formula",
    tournamentInput.rankingFormulaVersion,
    ...(command === "create"
      ? ["--confirm", "CREATE_FIRST_TOURNAMENT"]
      : []),
  ];
}

async function fixture<T>(
  run: (context: {
    database: PrismaClient;
    service: ReturnType<typeof createFirstTournamentProvisioningService>;
  }) => Promise<T>
) {
  const temporary = createDisposableTestDatabase("trialtab-first-tournament-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  const service = createFirstTournamentProvisioningService({
    database,
    backend: "sqlite",
  });
  try {
    return await run({ database, service });
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
}

async function expectProvisioningError(
  operation: Promise<unknown>,
  code: FirstTournamentProvisioningError["code"]
) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof FirstTournamentProvisioningError);
    assert.equal(error.code, code);
    return true;
  });
}

test("first-Tournament CLI requires explicit values and separate write confirmation", () => {
  assert.deepEqual(parseFirstTournamentCliArguments(argumentsFor("preflight")), {
    command: "preflight",
    input: tournamentInput,
  });
  assert.deepEqual(parseFirstTournamentCliArguments(argumentsFor("create")), {
    command: "create",
    input: tournamentInput,
  });

  for (const argv of [
    [],
    ["create", ...argumentsFor("preflight").slice(1)],
    [...argumentsFor("preflight"), "--confirm", "CREATE_FIRST_TOURNAMENT"],
    [...argumentsFor("create").slice(0, -1), "yes"],
    [...argumentsFor("create"), "--force", "true"],
  ]) {
    assert.throws(
      () => parseFirstTournamentCliArguments(argv),
      FirstTournamentCliError
    );
  }
});

test("first-Tournament input validation rejects unsupported or implicit values", () => {
  const invalidArguments = [
    ["--name", ""],
    ["--name", " TrialTab November 2026 Beta"],
    ["--name", "TrialTab\nBeta"],
    ["--rounds", "0"],
    ["--rounds", "1.5"],
    ["--rounds", "2147483648"],
    ["--rounds", "9007199254740992"],
    ["--format", "5v5"],
    ["--ranking-formula", "legacy_v1"],
    ["--ranking-formula", "future_formula"],
  ] as const;

  for (const [flag, value] of invalidArguments) {
    const argv = argumentsFor("preflight");
    argv[argv.indexOf(flag) + 1] = value;
    assert.throws(
      () => parseFirstTournamentCliArguments(argv),
      FirstTournamentCliError,
      `${flag}=${JSON.stringify(value)}`
    );
  }
});

test("the provisioning service independently rejects invalid input without writes", () =>
  fixture(async ({ database, service }) => {
    const invalidInputs = [
      { ...tournamentInput, name: "" },
      { ...tournamentInput, name: "TrialTab\nBeta" },
      { ...tournamentInput, rounds: 0 },
      { ...tournamentInput, rounds: 2_147_483_648 },
      { ...tournamentInput, rounds: Number.MAX_SAFE_INTEGER + 1 },
      { ...tournamentInput, format: "5v5" },
      { ...tournamentInput, rankingFormulaVersion: "legacy_v1" },
      { ...tournamentInput, rankingFormulaVersion: "future_formula" },
    ];
    for (const input of invalidInputs) {
      await expectProvisioningError(
        service.create(input as typeof tournamentInput),
        "INVALID_INPUT"
      );
    }
    assert.equal(await database.tournament.count(), 0);
  }));

test("staging PostgreSQL target configuration is exact, branch-bound, and fail closed", () => {
  assert.deepEqual(
    resolveFirstTournamentDatabaseConfiguration(stagingEnvironment),
    {
      backend: "postgresql",
      branch: "main",
      branchId: "br-staging-12345678",
      databaseName: "neondb",
      dataPartition: "beta",
      environment: "staging",
      host: directHost,
      role: "neondb_owner",
    }
  );

  for (const environment of [
    {},
    { TRIALTAB_DATABASE_BACKEND: "sqlite", DATABASE_URL: "file:./dev.db" },
    { ...stagingEnvironment, TRIALTAB_POSTGRES_EXPECTED_BRANCH: undefined },
    { ...stagingEnvironment, TRIALTAB_POSTGRES_EXPECTED_BRANCH: "preview" },
    {
      ...stagingEnvironment,
      TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "production",
    },
    {
      ...stagingEnvironment,
      TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: "staging:main:wrong@host",
    },
    {
      ...stagingEnvironment,
      TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://neondb_owner:secret@${pooledHost}/trialtab_poc_01?sslmode=require`,
      TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://neondb_owner:secret@${directHost}/trialtab_poc_01?sslmode=require`,
      TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_poc_01",
      TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:trialtab_poc_01@${directHost}`,
      TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `staging:main:trialtab_poc_01@${directHost}`,
    },
    { ...stagingEnvironment, DATABASE_URL: "file:/tmp/conflict.db" },
  ]) {
    assert.throws(
      () => resolveFirstTournamentDatabaseConfiguration(environment),
      FirstTournamentDatabaseConfigurationError
    );
  }
});

test("first-Tournament diagnostics identify the failed stage without exposing causes", async () => {
  const stages = [
    "FIRST_TOURNAMENT_TARGET_CONFIGURATION_FAILED",
    "FIRST_TOURNAMENT_DATABASE_CLIENT_FAILED",
    "FIRST_TOURNAMENT_DATABASE_IDENTITY_FAILED",
    "FIRST_TOURNAMENT_OPERATION_FAILED",
    "FIRST_TOURNAMENT_DATABASE_DISCONNECT_FAILED",
  ] as const;

  for (const code of stages) {
    await assert.rejects(
      runFirstTournamentCliStage(code, async () => {
        throw new Error(
          "postgresql://neondb_owner:must-not-leak@example.neon.tech/neondb"
        );
      }),
      (error: unknown) => {
        assert.ok(error instanceof FirstTournamentCliStageError);
        assert.equal(error.code, code);
        assert.equal(boundedFirstTournamentCliFailure(error), code);
        assert.doesNotMatch(
          boundedFirstTournamentCliFailure(error),
          /password|secret|postgresql|neon\.tech/i
        );
        return true;
      }
    );
  }
});

test("preflight diagnostics preserve established bounded domain failures", async () => {
  const failure = new FirstTournamentProvisioningError("DATABASE_NOT_EMPTY");
  await assert.rejects(
    runFirstTournamentCliStage(
      "FIRST_TOURNAMENT_OPERATION_FAILED",
      async () => {
        throw failure;
      },
      { preserveExpected: true }
    ),
    (error: unknown) => {
      assert.equal(error, failure);
      assert.equal(
        boundedFirstTournamentCliFailure(error),
        "DATABASE_NOT_EMPTY"
      );
      return true;
    }
  );
});

test("the operator entrypoint reports every sensitive stage through bounded codes", () => {
  const source = readFileSync("scripts/first-tournament.ts", "utf8");
  for (const code of [
    "FIRST_TOURNAMENT_TARGET_CONFIGURATION_FAILED",
    "FIRST_TOURNAMENT_DATABASE_CLIENT_FAILED",
    "FIRST_TOURNAMENT_DATABASE_IDENTITY_FAILED",
    "FIRST_TOURNAMENT_OPERATION_FAILED",
    "FIRST_TOURNAMENT_DATABASE_DISCONNECT_FAILED",
  ]) {
    assert.match(source, new RegExp(code));
  }
  assert.doesNotMatch(source, /error\.(?:message|stack)|console\./);
});

test("preflight is read-only and first initialization creates only the exact Tournament", () =>
  fixture(async ({ database, service }) => {
    assert.deepEqual(await service.preflight(tournamentInput), {
      kind: "ELIGIBLE",
      input: tournamentInput,
    });
    assert.equal(await database.tournament.count(), 0);

    const created = await service.create(tournamentInput);
    assert.deepEqual(
      {
        name: created.name,
        rounds: created.rounds,
        format: created.format,
        rankingFormulaVersion: created.rankingFormulaVersion,
      },
      tournamentInput
    );
    assert.match(created.id, /^[a-z0-9]+$/i);
    assert.equal(await database.tournament.count(), 1);
    assert.equal(await database.user.count(), 0);
    assert.equal(await database.adminBootstrapGrant.count(), 0);
    assert.equal(await database.tournamentMembership.count(), 0);
    assert.equal(await database.tournamentIdentity.count(), 0);
    assert.equal(await database.team.count(), 0);
    assert.equal(await database.judge.count(), 0);
    assert.equal(await database.pairing.count(), 0);
    assert.equal(await database.ballot.count(), 0);
  }));

test("existing or partially initialized application data blocks preflight and creation", () =>
  fixture(async ({ database, service }) => {
    await database.user.create({ data: { id: "unexpected-user" } });
    await expectProvisioningError(
      service.preflight(tournamentInput),
      "DATABASE_NOT_EMPTY"
    );
    await expectProvisioningError(
      service.create(tournamentInput),
      "DATABASE_NOT_EMPTY"
    );
    assert.equal(await database.tournament.count(), 0);
  }));

test("concurrent first-Tournament attempts create exactly one row", () =>
  fixture(async ({ database, service }) => {
    const outcomes = await Promise.allSettled([
      service.create(tournamentInput),
      service.create(tournamentInput),
    ]);
    assert.equal(
      outcomes.filter((outcome) => outcome.status === "fulfilled").length,
      1
    );
    assert.equal(
      outcomes.filter(
        (outcome) =>
          outcome.status === "rejected" &&
          outcome.reason instanceof FirstTournamentProvisioningError &&
          ["DATABASE_NOT_EMPTY", "CONCURRENT_INITIALIZATION"].includes(
            outcome.reason.code
          )
      ).length,
      1
    );
    assert.equal(await database.tournament.count(), 1);
  }));

test("PostgreSQL creation acquires the transaction-scoped initialization lock before inspecting state", async () => {
  const events: string[] = [];
  const count = async () => {
    events.push("count");
    return 0;
  };
  const transaction = {
    $queryRawUnsafe: async (query: string) => {
      events.push(query);
      return [{ locked: "" }];
    },
    tournament: {
      count,
      async create() {
        events.push("create");
        return { id: "generated", ...tournamentInput };
      },
      async findMany() {
        events.push("verify");
        return [{ id: "generated", ...tournamentInput }];
      },
    },
    user: { count },
    session: { count },
    userEmail: { count },
    authenticationChallenge: { count },
    adminBootstrapGrant: { count },
    tournamentMembership: { count },
    tournamentRoleGrant: { count },
    tournamentIdentity: { count },
    activationCredential: { count },
    invitationDeliveryAttempt: { count },
    invitationDeliveryProviderEvent: { count },
    team: { count },
    teamMember: { count },
    judge: { count },
    judgeConflict: { count },
    pairing: { count },
    judgeAssignment: { count },
    roundRoleAssignment: { count },
    ballot: { count },
    ballotRevision: { count },
    score: { count },
    awardNomination: { count },
    userAccount: { count },
  };
  const service = createFirstTournamentProvisioningService({
    database: {
      async $transaction(operation) {
        return operation(transaction as never);
      },
    },
    backend: "postgresql",
  });

  await service.create(tournamentInput);
  assert.equal(
    events[0],
    "SELECT pg_advisory_xact_lock(1414679636, 1)::text AS locked"
  );
  assert.equal(events.at(-2), "create");
  assert.equal(events.at(-1), "verify");
});

test("post-create verification failure rolls the transaction back", () =>
  fixture(async ({ database }) => {
    const failingDatabase = {
      $transaction<T>(
        operation: (transaction: Prisma.TransactionClient) => Promise<T>
      ) {
        return database.$transaction(async (transaction) => {
          const tournament = new Proxy(transaction.tournament, {
            get(target, property, receiver) {
              if (property === "findMany") {
                return async () => {
                  throw new Error("controlled verification failure");
                };
              }
              return Reflect.get(target, property, receiver);
            },
          });
          return operation(
            new Proxy(transaction, {
              get(target, property, receiver) {
                if (property === "tournament") return tournament;
                return Reflect.get(target, property, receiver);
              },
            })
          );
        });
      },
    };
    const service = createFirstTournamentProvisioningService({
      database: failingDatabase,
      backend: "sqlite",
    });

    await expectProvisioningError(service.create(tournamentInput), "STORE_FAILED");
    assert.equal(await database.tournament.count(), 0);
  }));

test("CLI preflight writes no data and create reports only the generated Tournament", async () => {
  const calls: string[] = [];
  const output: string[] = [];
  const operations = {
    async preflight(input: typeof tournamentInput) {
      calls.push(`preflight:${input.name}`);
      return { kind: "ELIGIBLE" as const, input };
    },
    async create(input: typeof tournamentInput) {
      calls.push(`create:${input.name}`);
      return { id: "generated-tournament-id", ...input };
    },
  };

  await runFirstTournamentCli({
    argv: argumentsFor("preflight"),
    operations,
    writeOutput: (line) => output.push(line),
  });
  assert.deepEqual(calls, [`preflight:${tournamentInput.name}`]);
  assert.match(output.join("\n"), /No data was written/);

  output.length = 0;
  await runFirstTournamentCli({
    argv: argumentsFor("create"),
    operations,
    writeOutput: (line) => output.push(line),
  });
  assert.deepEqual(calls, [
    `preflight:${tournamentInput.name}`,
    `create:${tournamentInput.name}`,
  ]);
  assert.match(output.join("\n"), /generated-tournament-id/);
  assert.doesNotMatch(output.join("\n"), /password|database.?url|secret/i);
});

test("provisioned Tournament satisfies the existing ADMIN bootstrap grant boundary", () =>
  fixture(async ({ database, service }) => {
    const tournament = await service.create(tournamentInput);
    const grants = createAdminBootstrapGrantService({ database });
    const created = await grants.create({
      tournamentId: tournament.id,
      email: "first.admin@example.test",
      now: new Date("2030-01-02T03:04:05.000Z"),
    });
    assert.equal(created.grant.tournamentId, tournament.id);
    assert.match(created.selector, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(await database.tournament.count(), 1);
    assert.equal(await database.adminBootstrapGrant.count(), 1);
    assert.equal(await database.user.count(), 0);
    assert.equal(await database.tournamentMembership.count(), 0);
  }));

test("first-Tournament provisioning remains operator-only and leaves public creation denied", () => {
  const route = readFileSync("app/api/tournaments/route.ts", "utf8");
  const mutations = readFileSync(
    "lib/authorization/critical-admin-mutations.ts",
    "utf8"
  );
  const entrypoint = readFileSync("scripts/first-tournament.ts", "utf8");
  assert.match(route, /handleTournamentCreation/);
  assert.match(mutations, /async function createTournament/);
  assert.match(mutations, /response\(\{ error: "FORBIDDEN" \}, 403\)/);
  assert.doesNotMatch(entrypoint, /app\/api|NextRequest|NextResponse/);
});
