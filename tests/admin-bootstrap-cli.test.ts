import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";
import { createAdminBootstrapGrantService } from "../lib/identity/admin-bootstrap-lifecycle";
import {
  AdminBootstrapDatabaseConfigurationError,
  resolveAdminBootstrapDatabaseConfiguration,
  verifyAdminBootstrapDatabaseIdentity,
} from "../scripts/admin-bootstrap-database";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

import {
  AdminBootstrapCliError,
  parseAdminBootstrapCliArguments,
  runAdminBootstrapCli,
} from "../lib/identity/admin-bootstrap-cli";

const tournamentId = "tournament-1";
const email = "Admin@Example.test";
const directHost = "ep-trialtab-staging.us-east-1.aws.neon.tech";
const pooledHost = "ep-trialtab-staging-pooler.us-east-1.aws.neon.tech";
const postgresqlEnvironment = {
  TRIALTAB_DATABASE_BACKEND: "postgresql",
  TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://neondb_owner:runtime-secret@${pooledHost}/neondb?sslmode=require`,
  TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://neondb_owner:direct-secret@${directHost}/neondb?sslmode=require`,
  TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
  TRIALTAB_POSTGRES_EXPECTED_DATABASE: "neondb",
  TRIALTAB_POSTGRES_EXPECTED_HOST: directHost,
  TRIALTAB_POSTGRES_EXPECTED_ROLE: "neondb_owner",
  TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "br-staging-12345678",
  TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "beta",
  TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:neondb@${directHost}`,
};

test("admin bootstrap CLI accepts only the explicit create command and required flags", () => {
  assert.deepEqual(
    parseAdminBootstrapCliArguments([
      "create",
      "--tournament-id",
      tournamentId,
      "--email",
      email,
    ]),
    { command: "create", tournamentId, email }
  );
  assert.deepEqual(
    parseAdminBootstrapCliArguments([
      "create",
      "--email",
      email,
      "--tournament-id",
      tournamentId,
    ]),
    { command: "create", tournamentId, email }
  );
});

test("admin bootstrap CLI rejects missing, duplicate, unknown, role, force, and positional arguments", () => {
  const invalidArguments = [
    [],
    ["create"],
    ["create", "--tournament-id", tournamentId],
    ["create", "--email", email],
    ["create", "--tournament-id", "", "--email", email],
    [
      "create",
      "--tournament-id",
      tournamentId,
      "--tournament-id",
      "other",
      "--email",
      email,
    ],
    ["create", "--tournament-id", tournamentId, "--email", email, "extra"],
    ["create", "--tournament-id", tournamentId, "--email", email, "--force"],
    [
      "create",
      "--tournament-id",
      tournamentId,
      "--email",
      email,
      "--role",
      "ADMIN",
    ],
    ["complete", "--tournament-id", tournamentId, "--email", email],
  ];

  for (const input of invalidArguments) {
    assert.throws(
      () => parseAdminBootstrapCliArguments(input),
      AdminBootstrapCliError,
      JSON.stringify(input)
    );
  }
});

test("trusted CLI prints the raw selector exactly once and only after grant creation", async () => {
  const selector = Buffer.alloc(32, 41).toString("base64url");
  const output: string[] = [];
  const calls: unknown[] = [];

  await runAdminBootstrapCli({
    argv: [
      "create",
      "--tournament-id",
      tournamentId,
      "--email",
      email,
    ],
    createGrant: async (input) => {
      calls.push(input);
      return {
        selector,
        grant: {
          id: "grant-1",
          tournamentId,
          expiresAt: new Date("2030-01-02T03:34:05.000Z"),
        },
      };
    },
    writeOutput(line) {
      output.push(line);
    },
  });

  assert.deepEqual(calls, [{ tournamentId, email }]);
  assert.equal(output.join("\n").match(new RegExp(selector, "g"))?.length, 1);
  assert.match(output.join("\n"), /transfer.*securely/i);
  assert.doesNotMatch(output.join("\n"), /verifier|otp|api.?key/i);
});

test("CLI entrypoint requires configured database and exposes no force or role bypass", () => {
  const source = readFileSync("scripts/admin-bootstrap.ts", "utf8");
  assert.match(source, /resolveAdminBootstrapDatabaseConfiguration/);
  assert.match(source, /createApplicationPrismaClient/);
  assert.match(source, /verifyAdminBootstrapDatabaseIdentity/);
  assert.doesNotMatch(source, /process\.env\.DATABASE_URL/);
  assert.match(source, /createAdminBootstrapGrantService/);
  assert.match(source, /runAdminBootstrapCli/);
  assert.match(source, /\$disconnect/);
  assert.doesNotMatch(source, /--force|--role|accessCode|activeTournamentId|dev\.db/);
});

test("admin bootstrap database selection accepts a matching guarded PostgreSQL target", async () => {
  const configuration = resolveAdminBootstrapDatabaseConfiguration(
    postgresqlEnvironment
  );
  assert.deepEqual(configuration, {
    backend: "postgresql",
    branchId: "br-staging-12345678",
    databaseName: "neondb",
    dataPartition: "beta",
    environment: "staging",
    host: directHost,
    role: "neondb_owner",
  });

  const queries: string[] = [];
  await verifyAdminBootstrapDatabaseIdentity(
    {
      async $queryRawUnsafe<T>(query: string) {
        queries.push(query);
        return [
          {
            database_name: "neondb",
            role_name: "neondb_owner",
            identity_marker: createPostgresqlDatabaseIdentityComment({
              databaseName: "neondb",
              branchId: "br-staging-12345678",
              dataPartition: "beta",
            }),
          },
        ] as T;
      },
    },
    configuration
  );
  assert.equal(queries.length, 1);
  assert.match(queries[0] ?? "", /shobj_description/u);
  assert.doesNotMatch(queries[0] ?? "", /pg_db_role_setting/u);
});

test("admin bootstrap PostgreSQL selection fails closed for incomplete or mismatched targets", async () => {
  const invalidEnvironments = [
    {},
    {
      ...postgresqlEnvironment,
      DATABASE_URL: "file:/tmp/must-not-be-used.db",
    },
    {
      ...postgresqlEnvironment,
      TRIALTAB_POSTGRES_DIRECT_URL: undefined,
    },
    {
      ...postgresqlEnvironment,
      TRIALTAB_POSTGRES_DATABASE_URL:
        "postgresql://neondb_owner:secret@ep-other-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require",
    },
    {
      ...postgresqlEnvironment,
      TRIALTAB_POSTGRES_EXPECTED_ROLE: "other_role",
    },
    {
      ...postgresqlEnvironment,
      TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://neondb_owner:secret@${pooledHost}/trialtab_poc_01?sslmode=require`,
      TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://neondb_owner:secret@${directHost}/trialtab_poc_01?sslmode=require`,
      TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_poc_01",
      TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:trialtab_poc_01@${directHost}`,
    },
    {
      ...postgresqlEnvironment,
      TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "production",
    },
  ];

  for (const environment of invalidEnvironments) {
    assert.throws(
      () => resolveAdminBootstrapDatabaseConfiguration(environment),
      AdminBootstrapDatabaseConfigurationError
    );
  }

  const valid = resolveAdminBootstrapDatabaseConfiguration(
    postgresqlEnvironment
  );
  await assert.rejects(
    verifyAdminBootstrapDatabaseIdentity(
      {
        async $queryRawUnsafe<T>() {
          return [
            { database_name: "wrong_database", role_name: "neondb_owner" },
          ] as T;
        },
      },
      valid
    ),
    AdminBootstrapDatabaseConfigurationError
  );
});

test("admin bootstrap preserves explicit disposable SQLite support without dev.db fallback", () => {
  const safeSqlite = {
    TRIALTAB_DATABASE_BACKEND: "sqlite",
    DATABASE_URL: "file:/tmp/trialtab-admin-bootstrap-test.db",
  };
  assert.deepEqual(resolveAdminBootstrapDatabaseConfiguration(safeSqlite), {
    backend: "sqlite",
  });

  for (const environment of [
    { TRIALTAB_DATABASE_BACKEND: "sqlite" },
    {
      TRIALTAB_DATABASE_BACKEND: "sqlite",
      DATABASE_URL: "file:./dev.db",
    },
    {
      TRIALTAB_DATABASE_BACKEND: "sqlite",
      DATABASE_URL: "file:/tmp/dev.db",
    },
    {
      ...safeSqlite,
      TRIALTAB_POSTGRES_DATABASE_URL:
        postgresqlEnvironment.TRIALTAB_POSTGRES_DATABASE_URL,
    },
  ]) {
    assert.throws(
      () => resolveAdminBootstrapDatabaseConfiguration(environment),
      AdminBootstrapDatabaseConfigurationError
    );
  }
});

test("CLI runner invokes the real grant service only against an injected disposable database", async () => {
  const temporary = createDisposableTestDatabase("numt-admin-bootstrap-cli-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  try {
    await database.tournament.create({
      data: { id: tournamentId, name: "CLI Tournament", rounds: 4, format: "4v4" },
    });
    const service = createAdminBootstrapGrantService({ database });
    const output: string[] = [];
    await runAdminBootstrapCli({
      argv: [
        "create",
        "--tournament-id",
        tournamentId,
        "--email",
        email,
      ],
      createGrant: (input) => service.create({ ...input, now: new Date("2030-01-02T03:04:05.000Z") }),
      writeOutput(line) {
        output.push(line);
      },
    });
    assert.equal(await database.adminBootstrapGrant.count(), 1);
    assert.match(output.join("\n"), /Bootstrap selector: [A-Za-z0-9_-]{43}/);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});
