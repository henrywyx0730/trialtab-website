import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";
import {
  FirstTournamentCliError,
  parseFirstTournamentCliArguments,
  runFirstTournamentCli,
} from "../lib/tournaments/first-tournament-cli";
import {
  FirstTournamentProvisioningError,
  applicationRowCounts,
  createFirstTournamentProvisioningService,
} from "../lib/tournaments/first-tournament-provisioning";
import { PERSISTENT_BETA_TARGET } from "../scripts/beta-test-tournament-database";
import {
  FirstTournamentDatabaseConfigurationError,
  OFFICIAL_ORIGIN,
  firstTournamentOfficialTargetConfirmation,
  resolveFirstTournamentDatabaseConfiguration,
  verifyFirstTournamentDatabase,
} from "../scripts/first-tournament-database";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

// Synthetic Official target identifiers; fake credentials only. No test opens
// a Neon connection.
const officialHost = "ep-fixture-official-a1b2c3d4.c-15.us-east-1.aws.neon.tech";
const officialPooled = "ep-fixture-official-a1b2c3d4-pooler.c-15.us-east-1.aws.neon.tech";
const officialBranch = "br-fixture-official-a1b2c3d4";
const officialRole = "trialtab_official_runtime_01";
const officialDatabase = "neondb";
const tournamentId = "numt-2026-fall-official";

function officialEnvironment(overrides: Record<string, string | undefined> = {}) {
  return {
    DATABASE_URL: "",
    TRIALTAB_APPLICATION_MODE: "official",
    TRIALTAB_DATA_PARTITION: "official",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: OFFICIAL_ORIGIN,
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.trialtab.org",
    NUMT_PUBLIC_APP_ORIGIN: OFFICIAL_ORIGIN,
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${officialRole}:not-a-real-secret@${officialPooled}/${officialDatabase}?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${officialRole}:not-a-real-secret@${officialHost}/${officialDatabase}?sslmode=require`,
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "production",
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: officialDatabase,
    TRIALTAB_POSTGRES_EXPECTED_HOST: officialHost,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: officialRole,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: officialBranch,
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "official",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `production:${officialDatabase}@${officialHost}`,
    TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `production:official:${officialBranch}:${officialDatabase}@${officialHost}:${tournamentId}`,
    ...overrides,
  };
}

const stagingHost = "ep-trialtab-staging.us-east-1.aws.neon.tech";
const stagingEnvironment = {
  DATABASE_URL: "",
  TRIALTAB_DATABASE_BACKEND: "postgresql",
  TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://neondb_owner:runtime-secret@ep-trialtab-staging-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`,
  TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://neondb_owner:direct-secret@${stagingHost}/neondb?sslmode=require`,
  TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
  TRIALTAB_POSTGRES_EXPECTED_BRANCH: "main",
  TRIALTAB_POSTGRES_EXPECTED_DATABASE: "neondb",
  TRIALTAB_POSTGRES_EXPECTED_HOST: stagingHost,
  TRIALTAB_POSTGRES_EXPECTED_ROLE: "neondb_owner",
  TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "br-staging-12345678",
  TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "beta",
  TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:neondb@${stagingHost}`,
  TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `staging:main:neondb@${stagingHost}`,
};

const rejects = (environment: Record<string, string | undefined>, request: { tournamentId?: string } = { tournamentId }) =>
  assert.throws(() => resolveFirstTournamentDatabaseConfiguration(environment, request), FirstTournamentDatabaseConfigurationError);

// 1, 2 ---------------------------------------------------------------------

test("staging provisioning behaves exactly as before; a valid Official target is accepted", () => {
  assert.deepEqual(resolveFirstTournamentDatabaseConfiguration(stagingEnvironment), {
    backend: "postgresql", branch: "main", branchId: "br-staging-12345678", databaseName: "neondb",
    dataPartition: "beta", environment: "staging", host: stagingHost, role: "neondb_owner",
  });
  // Staging never accepts an explicit ID (that is the Official flow).
  rejects(stagingEnvironment, { tournamentId });
  assert.deepEqual(resolveFirstTournamentDatabaseConfiguration(officialEnvironment(), { tournamentId }), {
    backend: "postgresql", branch: officialBranch, branchId: officialBranch, databaseName: officialDatabase,
    dataPartition: "official", environment: "production", host: officialHost, role: officialRole, tournamentId,
  });
  assert.equal(
    firstTournamentOfficialTargetConfirmation({ branchId: officialBranch, databaseName: officialDatabase, host: officialHost }, tournamentId),
    officialEnvironment().TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM
  );
  // A new Official project's default branch may be named "main": the branch
  // name is irrelevant to the Official decision.
  assert.ok(resolveFirstTournamentDatabaseConfiguration(officialEnvironment({ TRIALTAB_POSTGRES_EXPECTED_BRANCH: "main" }), { tournamentId }));
});

// 3, 4 ---------------------------------------------------------------------

test("mode and database must agree in both directions", () => {
  // Official mode against the Persistent Beta database (branch, host, role).
  const betaPooled = PERSISTENT_BETA_TARGET.host.replace(/^([^.]+)\./u, "$1-pooler.");
  rejects(officialEnvironment({
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${officialRole}:x@${betaPooled}/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${officialRole}:x@${PERSISTENT_BETA_TARGET.host}/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_EXPECTED_HOST: PERSISTENT_BETA_TARGET.host,
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `production:neondb@${PERSISTENT_BETA_TARGET.host}`,
    TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `production:official:${officialBranch}:neondb@${PERSISTENT_BETA_TARGET.host}:${tournamentId}`,
  }));
  rejects(officialEnvironment({
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: PERSISTENT_BETA_TARGET.branchId,
    TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `production:official:${PERSISTENT_BETA_TARGET.branchId}:neondb@${officialHost}:${tournamentId}`,
  }));
  // Beta (or unset) mode against the Official production database.
  for (const mode of [
    { TRIALTAB_APPLICATION_MODE: "beta", TRIALTAB_DATA_PARTITION: "beta", NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta", NUMT_PUBLIC_APP_ORIGIN: "https://beta.trialtab.org" },
    { TRIALTAB_APPLICATION_MODE: undefined, TRIALTAB_DATA_PARTITION: undefined, NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: undefined, NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: undefined, NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: undefined, NUMT_PUBLIC_APP_ORIGIN: undefined },
  ]) {
    rejects(officialEnvironment(mode));
  }
  // Official mode against the staging migration target.
  rejects({ ...stagingEnvironment, TRIALTAB_APPLICATION_MODE: "official", TRIALTAB_DATA_PARTITION: "official", NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official", NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: OFFICIAL_ORIGIN, NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.trialtab.org", NUMT_PUBLIC_APP_ORIGIN: OFFICIAL_ORIGIN }, {});
  // A different Official origin.
  rejects(officialEnvironment({ NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://official.trialtab.org", NUMT_PUBLIC_APP_ORIGIN: "https://official.trialtab.org" }));
});

// 5, 6 ---------------------------------------------------------------------

test("confirmation, branch, endpoint, database, host and role must be exact", () => {
  rejects(officialEnvironment(), {});
  rejects(officialEnvironment(), { tournamentId: "other-tournament-id" });
  rejects(officialEnvironment(), { tournamentId: "Bad ID" });
  rejects(officialEnvironment({ TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: undefined }));
  rejects(officialEnvironment({ TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `staging:main:neondb@${officialHost}` }));
  rejects(officialEnvironment({ TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `production:official:br-other-branch-0000:neondb@${officialHost}:${tournamentId}` }));
  for (const branchId of ["br-misty-feather-b89fp502", "br-steep-violet-b83z6msb", "br-small-butterfly-b8p5kh9q", "br-cold-brook-b8fp04vp"]) {
    rejects(officialEnvironment({
      TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: branchId,
      TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `production:official:${branchId}:neondb@${officialHost}:${tournamentId}`,
    }));
  }
  const mainHost = "ep-polished-sky-b8nysppt.c-14.us-east-1.aws.neon.tech";
  rejects(officialEnvironment({
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${officialRole}:x@ep-polished-sky-b8nysppt-pooler.c-14.us-east-1.aws.neon.tech/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${officialRole}:x@${mainHost}/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_EXPECTED_HOST: mainHost,
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `production:neondb@${mainHost}`,
    TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM: `production:official:${officialBranch}:neondb@${mainHost}:${tournamentId}`,
  }));
  for (const role of ["neondb_owner", PERSISTENT_BETA_TARGET.role]) {
    rejects(officialEnvironment({
      TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${role}:x@${officialPooled}/neondb?sslmode=require`,
      TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${role}:x@${officialHost}/neondb?sslmode=require`,
      TRIALTAB_POSTGRES_EXPECTED_ROLE: role,
    }));
  }
  // Expected values that disagree with the connection itself.
  rejects(officialEnvironment({ TRIALTAB_POSTGRES_EXPECTED_DATABASE: "other_db" }));
  rejects(officialEnvironment({ TRIALTAB_POSTGRES_EXPECTED_HOST: "ep-other-host-a1b2c3d4.c-15.us-east-1.aws.neon.tech" }));
  rejects(officialEnvironment({ TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "beta" }));
  rejects(officialEnvironment({ VERCEL: "1" }));
});

test("the connected database must carry its own official identity marker and privileges", async () => {
  const configuration = resolveFirstTournamentDatabaseConfiguration(officialEnvironment(), { tournamentId });
  const marker = (overrides: { branchId?: string; dataPartition?: "beta" | "official"; role?: string; databaseName?: string } = {}) => ({
    database_name: overrides.databaseName ?? officialDatabase,
    role_name: overrides.role ?? officialRole,
    identity_marker: createPostgresqlDatabaseIdentityComment({
      databaseName: overrides.databaseName ?? officialDatabase,
      branchId: overrides.branchId ?? officialBranch,
      dataPartition: overrides.dataPartition ?? "official",
    }),
  });
  const database = (rows: unknown[], privileges: Record<string, boolean> = {}) => ({
    async $queryRawUnsafe<T>(query: string): Promise<T> {
      if (query.includes("shobj_description")) return rows as T;
      if (query.includes("has_table_privilege")) {
        const all = Object.fromEntries([...query.matchAll(/AS "([A-Za-z]+_[A-Z]+)"/gu)].map(([, name]) => [name, true]));
        return [{ ...all, ...privileges }] as T;
      }
      throw new Error("unexpected query");
    },
  });
  await verifyFirstTournamentDatabase(database([marker()]), configuration);
  for (const rows of [
    [],
    [marker({ dataPartition: "beta" })],
    [marker({ branchId: PERSISTENT_BETA_TARGET.branchId })],
    [marker({ role: "neondb_owner" })],
    [marker({ databaseName: "other_db" })],
    [{ ...marker(), identity_marker: null }],
    [marker(), marker()],
  ]) {
    await assert.rejects(verifyFirstTournamentDatabase(database(rows), configuration), FirstTournamentDatabaseConfigurationError);
  }
  await assert.rejects(verifyFirstTournamentDatabase(database([marker()], { Tournament_INSERT: false }), configuration), FirstTournamentDatabaseConfigurationError);
  await assert.rejects(verifyFirstTournamentDatabase(database([marker()], { Ballot_SELECT: false }), configuration), FirstTournamentDatabaseConfigurationError);
});

// 7, 8 ---------------------------------------------------------------------

test("the CLI requires an explicit valid configuration and accepts an exact Tournament ID", () => {
  const args = (command: "preflight" | "create", extra: string[] = []) => [
    command, "--tournament-id", tournamentId, "--name", "NUMT 2026 Fall", "--rounds", "4",
    "--format", "4v4", "--ranking-formula", "opponent_adjusted_v2", ...extra,
  ];
  assert.deepEqual(parseFirstTournamentCliArguments(args("preflight")).input, {
    id: tournamentId, name: "NUMT 2026 Fall", rounds: 4, format: "4v4", rankingFormulaVersion: "opponent_adjusted_v2",
  });
  assert.equal(parseFirstTournamentCliArguments(args("create", ["--confirm", "CREATE_FIRST_TOURNAMENT"])).command, "create");
  for (const argv of [
    args("preflight").map((value) => (value === "4v4" ? "5v5" : value)),
    args("preflight").map((value) => (value === "4" ? "0" : value)),
    args("preflight").map((value) => (value === "opponent_adjusted_v2" ? "legacy_v1" : value)),
    args("preflight").map((value) => (value === tournamentId ? "NUMT 2026 Fall" : value)),
    args("preflight").filter((value) => value !== "--rounds" && value !== "4"),
    args("create"),
    [...args("preflight"), "--tournament-id", "again"],
  ]) {
    assert.throws(() => parseFirstTournamentCliArguments(argv), FirstTournamentCliError, JSON.stringify(argv));
  }
});

// 9 - 13 on a disposable SQLite database ------------------------------------

async function withDatabase<T>(run: (client: PrismaClient) => Promise<T>) {
  const temporary = createDisposableTestDatabase("trialtab-first-tournament-official-");
  deployCommittedMigrations(process.cwd(), temporary);
  const client = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });
  try {
    return await run(client);
  } finally {
    await client.$disconnect();
    temporary.cleanup();
  }
}

const officialInput = { id: tournamentId, name: "NUMT 2026 Fall", rounds: 4, format: "4v4" as const, rankingFormulaVersion: "opponent_adjusted_v2" as const };

async function rejectsWith(code: string, action: () => Promise<unknown>) {
  await assert.rejects(action, (error: unknown) => error instanceof FirstTournamentProvisioningError && error.code === code);
}

test("an exact-ID create writes one Tournament only; a repeat converges and never duplicates", async () => {
  await withDatabase(async (client) => {
    const service = createFirstTournamentProvisioningService({ database: client, backend: "sqlite" });
    const created = await service.create(officialInput);
    assert.equal(created.id, tournamentId);
    assert.equal(created.alreadyProvisioned, false);
    const counts = await client.$transaction((tx) => applicationRowCounts(tx));
    assert.equal(counts[0], 1);
    assert.ok(counts.slice(1).every((count) => count === 0), "no accounts, memberships, invitations, credentials or deliveries");
    const again = await service.create(officialInput);
    assert.equal(again.alreadyProvisioned, true);
    assert.equal(await client.tournament.count(), 1);
    // A different configuration or ID is refused, never applied.
    await rejectsWith("DATABASE_NOT_EMPTY", () => service.create({ ...officialInput, rounds: 5 }));
    await rejectsWith("DATABASE_NOT_EMPTY", () => service.create({ ...officialInput, id: "another-tournament" }));
    await rejectsWith("DATABASE_NOT_EMPTY", () => service.create({ ...officialInput, id: undefined }));
    const stored = await client.tournament.findMany();
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.rounds, 4, "existing Tournament never modified");
    // Any other row makes the database non-empty; the repeat is then refused too.
    await client.team.create({ data: { tournamentId, teamNumber: "101" } });
    await rejectsWith("DATABASE_NOT_EMPTY", () => service.create(officialInput));
  });
});

test("invalid input or a legacy formula is refused without writing", async () => {
  await withDatabase(async (client) => {
    const service = createFirstTournamentProvisioningService({ database: client, backend: "sqlite" });
    for (const input of [
      { ...officialInput, rankingFormulaVersion: "legacy_v1" },
      { ...officialInput, format: "5v5" },
      { ...officialInput, rounds: 0 },
      { ...officialInput, id: "Not A Slug" },
      { ...officialInput, id: "x" },
    ]) {
      await rejectsWith("INVALID_INPUT", () => service.create(input as never));
    }
    assert.equal(await client.tournament.count(), 0);
  });
});

test("a failed create leaves no partial Tournament", async () => {
  await withDatabase(async (client) => {
    const failing = {
      $transaction: (operation: (tx: never) => Promise<unknown>) =>
        client.$transaction(async (tx) => {
          const wrapped = new Proxy(tx, {
            get(target, property, receiver) {
              const value = Reflect.get(target, property, receiver);
              if (property !== "tournament") return value;
              return new Proxy(value as object, {
                get(delegate, method, inner) {
                  const fn = Reflect.get(delegate, method, inner);
                  if (method !== "findMany") return fn;
                  return async () => { throw new Error("injected verification read failure"); };
                },
              });
            },
          });
          return operation(wrapped as never);
        }),
    };
    const service = createFirstTournamentProvisioningService({ database: failing as never, backend: "sqlite" });
    await rejectsWith("STORE_FAILED", () => service.create(officialInput));
    assert.equal(await client.tournament.count(), 0, "the created row was rolled back");
  });
});

test("CLI reports an already-provisioned retry without claiming a write", async () => {
  const lines: string[] = [];
  await runFirstTournamentCli({
    argv: ["create", "--tournament-id", tournamentId, "--name", "NUMT 2026 Fall", "--rounds", "4", "--format", "4v4", "--ranking-formula", "opponent_adjusted_v2", "--confirm", "CREATE_FIRST_TOURNAMENT"],
    operations: {
      async preflight(input) { return { kind: "ELIGIBLE" as const, input }; },
      async create(input) { return { ...input, id: input.id!, alreadyProvisioned: true }; },
    },
    writeOutput: (line) => lines.push(line),
  });
  assert.match(lines.join("\n"), /already provisioned with this exact ID and configuration\. No data was written\./u);
  assert.match(lines.join("\n"), new RegExp(`Tournament ID: ${tournamentId}`, "u"));
  assert.doesNotMatch(lines.join("\n"), /password|database.?url|secret/iu);
});

test("the entrypoint passes the requested ID to the target guard and verifies before writing", () => {
  const source = readFileSync("scripts/first-tournament.ts", "utf8");
  assert.match(source, /resolveFirstTournamentDatabaseConfiguration\(process\.env, \{\s*tournamentId: parsed\.input\.id,\s*\}\)/u);
  assert.match(source, /verifyFirstTournamentDatabase\(database, configuration\)/u);
  assert.ok(source.indexOf("verifyFirstTournamentDatabase(database") < source.indexOf("runFirstTournamentCli({"));
  assert.doesNotMatch(source, /error\.(?:message|stack)|console\./u);
});
