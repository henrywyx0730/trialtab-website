import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PostgresqlRuntimeConfigurationError,
  PostgresqlRuntimeUnavailableError,
  createDatabaseIdentityVerificationGate,
  resolvePostgresqlRuntimeConfiguration,
  verifyPostgresqlRuntimeConnection,
} from "../lib/database/postgresql-runtime";
import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";

const pooledUrl =
  "postgresql://trialtab:secret@example-pooler.us-east-2.aws.neon.tech/trialtab_staging?sslmode=require";

test("PostgreSQL runtime selection is explicit and fail closed", () => {
  for (const environment of [
    {},
    { TRIALTAB_DATABASE_BACKEND: "sqlite" },
    { TRIALTAB_DATABASE_BACKEND: "postgresql" },
  ]) {
    assert.throws(
      () => resolvePostgresqlRuntimeConfiguration(environment),
      PostgresqlRuntimeConfigurationError
    );
  }
});

test("PostgreSQL runtime requires a pooled TLS Neon connection", () => {
  const invalidUrls = [
    "postgresql://trialtab:secret@example.us-east-2.aws.neon.tech/trialtab_staging?sslmode=require",
    "postgresql://trialtab:secret@example-pooler.us-east-2.aws.neon.tech/trialtab_staging",
    "postgresql://trialtab:secret@example-pooler.invalid/trialtab_staging?sslmode=require",
    "file:/data/trialtab.db",
  ];

  for (const databaseUrl of invalidUrls) {
    assert.throws(
      () =>
        resolvePostgresqlRuntimeConfiguration({
          TRIALTAB_DATABASE_BACKEND: "postgresql",
          TRIALTAB_POSTGRES_DATABASE_URL: databaseUrl,
        }),
      PostgresqlRuntimeConfigurationError
    );
  }
});

test("PostgreSQL runtime accepts the pooled URL without consulting the direct URL", () => {
  const configuration = resolvePostgresqlRuntimeConfiguration({
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: pooledUrl,
    TRIALTAB_POSTGRES_DIRECT_URL: "not-a-runtime-url",
  });

  assert.deepEqual(configuration, {
    backend: "postgresql",
    branchId: null,
    databaseName: "trialtab_staging",
    databaseUrl: pooledUrl,
    role: "trialtab",
  });
});

test("a deployed PostgreSQL runtime is bound to the expected Neon identity", () => {
  const deployed = {
    VERCEL: "1",
    VERCEL_ENV: "production",
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: pooledUrl,
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_staging",
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "br-staging-12345678",
    TRIALTAB_POSTGRES_EXPECTED_HOST: "example.us-east-2.aws.neon.tech",
    TRIALTAB_POSTGRES_EXPECTED_ROLE: "trialtab",
  };

  assert.equal(
    resolvePostgresqlRuntimeConfiguration(deployed).databaseName,
    "trialtab_staging"
  );
  for (const overrides of [
    { TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_official" },
    { TRIALTAB_POSTGRES_EXPECTED_HOST: "other.us-east-2.aws.neon.tech" },
    { TRIALTAB_POSTGRES_EXPECTED_ROLE: "other_role" },
    { TRIALTAB_POSTGRES_EXPECTED_HOST: undefined },
    { TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "main" },
    { TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: undefined },
  ]) {
    assert.throws(
      () => resolvePostgresqlRuntimeConfiguration({ ...deployed, ...overrides }),
      PostgresqlRuntimeConfigurationError
    );
  }
});

test("an explicitly bound local PostgreSQL runtime requires one complete identity", () => {
  const local = {
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: pooledUrl,
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_staging",
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "br-staging-12345678",
    TRIALTAB_POSTGRES_EXPECTED_HOST: "example.us-east-2.aws.neon.tech",
    TRIALTAB_POSTGRES_EXPECTED_ROLE: "trialtab",
  };
  assert.deepEqual(resolvePostgresqlRuntimeConfiguration(local), {
    backend: "postgresql",
    branchId: "br-staging-12345678",
    databaseName: "trialtab_staging",
    databaseUrl: pooledUrl,
    role: "trialtab",
  });
  for (const name of [
    "TRIALTAB_POSTGRES_EXPECTED_DATABASE",
    "TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID",
    "TRIALTAB_POSTGRES_EXPECTED_HOST",
    "TRIALTAB_POSTGRES_EXPECTED_ROLE",
  ]) {
    assert.throws(
      () =>
        resolvePostgresqlRuntimeConfiguration({
          ...local,
          [name]: undefined,
        }),
      PostgresqlRuntimeConfigurationError
    );
  }
});

test("PostgreSQL configuration errors never retain connection credentials", () => {
  const secret = "credential-that-must-not-leak";
  assert.throws(
    () =>
      resolvePostgresqlRuntimeConfiguration({
        TRIALTAB_DATABASE_BACKEND: "postgresql",
        TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://trialtab:${secret}@invalid/trialtab?sslmode=require`,
      }),
    (error: unknown) => {
      assert.ok(error instanceof PostgresqlRuntimeConfigurationError);
      assert.doesNotMatch(error.message, new RegExp(secret));
      assert.equal(error.cause, undefined);
      return true;
    }
  );
});

test("PostgreSQL connection failures map to a bounded unavailable error", async () => {
  const secret = "provider-diagnostic-with-secret";
  await assert.rejects(
    verifyPostgresqlRuntimeConnection({
      async $queryRawUnsafe() {
        throw new Error(secret);
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof PostgresqlRuntimeUnavailableError);
      assert.equal(error.code, "POSTGRESQL_UNAVAILABLE");
      assert.doesNotMatch(error.message, new RegExp(secret));
      assert.equal(error.cause, undefined);
      return true;
    }
  );
});

const officialIdentity = {
  databaseName: "trialtab_staging",
  branchId: "br-staging-12345678",
  dataPartition: "official" as const,
  role: "trialtab",
};

function identityRow(
  overrides: Partial<{
    database_name: string;
    role_name: string;
    identity_marker: string | null;
  }> = {}
) {
  return {
    database_name: officialIdentity.databaseName,
    role_name: officialIdentity.role,
    identity_marker: createPostgresqlDatabaseIdentityComment(officialIdentity),
    ...overrides,
  };
}

test("deployed PostgreSQL verifies a database-owned identity comment", async () => {
  let query = "";
  await verifyPostgresqlRuntimeConnection(
    {
      async $queryRawUnsafe<T>(sql: string) {
        query = sql;
        return [identityRow()] as T;
      },
    },
    officialIdentity
  );
  assert.match(query, /shobj_description/u);
  assert.match(query, /'pg_database'/u);
  assert.match(query, /databases\.datname = current_database\(\)/u);
  assert.doesNotMatch(query, /pg_db_role_setting/u);
  assert.doesNotMatch(query, /current_setting/u);

  for (const row of [
    identityRow({ identity_marker: null }),
    identityRow({ identity_marker: "not-json" }),
    identityRow({ database_name: "trialtab_beta" }),
    identityRow({ role_name: "other_role" }),
    identityRow({
      identity_marker: createPostgresqlDatabaseIdentityComment({
        ...officialIdentity,
        databaseName: "trialtab_beta",
      }),
    }),
    identityRow({
      identity_marker: createPostgresqlDatabaseIdentityComment({
        ...officialIdentity,
        branchId: "br-inherited-12345678",
      }),
    }),
    identityRow({
      identity_marker: createPostgresqlDatabaseIdentityComment({
        ...officialIdentity,
        dataPartition: "beta",
      }),
    }),
  ]) {
    await assert.rejects(
      verifyPostgresqlRuntimeConnection(
        {
          async $queryRawUnsafe<T>() {
            return [row] as T;
          },
        },
        officialIdentity
      ),
      PostgresqlRuntimeUnavailableError
    );
  }
});

type MarkerRow = ReturnType<typeof identityRow>;

function scriptedProbe(steps: ReadonlyArray<MarkerRow | Error>) {
  let calls = 0;
  let release: (() => void) | null = null;
  let held = false;
  return {
    get calls() {
      return calls;
    },
    hold() {
      held = true;
    },
    release() {
      held = false;
      release?.();
    },
    async $queryRawUnsafe<T>() {
      const step = steps[Math.min(calls, steps.length - 1)];
      calls += 1;
      if (held) await new Promise<void>((resolve) => (release = resolve));
      if (step instanceof Error) throw step;
      return [step] as T;
    },
  };
}

const officialMarker = identityRow();

async function guardedOperation(gate: () => Promise<void>, executed: string[]) {
  await gate();
  executed.push("query");
}

test("a transient identity lookup failure is retried by the next operation", async () => {
  const probe = scriptedProbe([new Error("connection reset"), officialMarker]);
  const gate = createDatabaseIdentityVerificationGate(probe, officialIdentity);
  const executed: string[] = [];

  await assert.rejects(guardedOperation(gate, executed), PostgresqlRuntimeUnavailableError);
  assert.deepEqual(executed, []);
  assert.equal(probe.calls, 1);

  await guardedOperation(gate, executed);
  await guardedOperation(gate, executed);
  assert.deepEqual(executed, ["query", "query"]);
  assert.equal(probe.calls, 2, "a successful verification stays cached");
});

test("concurrent operations share one in-flight identity verification", async () => {
  const failing = scriptedProbe([new Error("timeout"), officialMarker]);
  failing.hold();
  const gate = createDatabaseIdentityVerificationGate(failing, officialIdentity);
  const executed: string[] = [];
  const first = Promise.allSettled(
    [1, 2, 3].map(() => guardedOperation(gate, executed))
  );
  await Promise.resolve();
  failing.release();
  const results = await first;
  assert.ok(results.every(({ status }) => status === "rejected"));
  assert.deepEqual(executed, []);
  assert.equal(failing.calls, 1, "concurrent callers do not start parallel lookups");

  failing.hold();
  const second = Promise.all([1, 2, 3].map(() => guardedOperation(gate, executed)));
  await Promise.resolve();
  failing.release();
  await second;
  assert.deepEqual(executed, ["query", "query", "query"]);
  assert.equal(failing.calls, 2);
});

test("a persistent database identity mismatch never permits an operation", async () => {
  for (const marker of [
    identityRow({ identity_marker: null }),
    identityRow({
      identity_marker: createPostgresqlDatabaseIdentityComment({
        ...officialIdentity,
        branchId: "br-wrong-branch-12345678",
      }),
    }),
    identityRow({
      identity_marker: createPostgresqlDatabaseIdentityComment({
        ...officialIdentity,
        dataPartition: "beta",
      }),
    }),
  ]) {
    const probe = scriptedProbe([marker]);
    const gate = createDatabaseIdentityVerificationGate(probe, officialIdentity);
    const executed: string[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await assert.rejects(
        guardedOperation(gate, executed),
        PostgresqlRuntimeUnavailableError
      );
      assert.equal(probe.calls, attempt, "one lookup per operation, no automatic retries");
    }
    assert.deepEqual(executed, []);
  }
});

test("PostgreSQL runtime rejects connection-string session overrides", () => {
  assert.throws(
    () =>
      resolvePostgresqlRuntimeConfiguration({
        TRIALTAB_DATABASE_BACKEND: "postgresql",
        TRIALTAB_POSTGRES_DATABASE_URL:
          "postgresql://trialtab:secret@ep-example-pooler.us-east-1.aws.neon.tech/trialtab?sslmode=require&options=-c%20trialtab.data_partition%3Dbeta",
      }),
    PostgresqlRuntimeConfigurationError
  );
});

test("the server-only client uses the transaction-capable Neon adapter", () => {
  const serverSource = readFileSync(
    new URL("../lib/database/postgresql-prisma.server.ts", import.meta.url),
    "utf8"
  );
  const factorySource = readFileSync(
    new URL("../lib/database/postgresql-prisma.ts", import.meta.url),
    "utf8"
  );
  assert.match(serverSource, /import "server-only"/u);
  assert.match(serverSource, /\.\/postgresql-prisma/u);
  assert.match(factorySource, /new PrismaNeon\(/u);
  assert.doesNotMatch(factorySource, /PrismaNeonHttp/u);
  assert.match(factorySource, /app\/generated\/prisma-postgresql\/client/u);
  assert.doesNotMatch(factorySource, /TRIALTAB_POSTGRES_DIRECT_URL/u);
  assert.match(factorySource, /\$allModels/u);
  assert.match(factorySource, /createDatabaseIdentityVerificationGate\(/u);
  assert.doesNotMatch(factorySource, /\?\?=/u);

  const readinessSource = readFileSync(
    new URL("../lib/deployment/health.server.ts", import.meta.url),
    "utf8"
  );
  assert.match(readinessSource, /requirePostgresqlRuntimeDatabaseIdentity/u);
  assert.match(readinessSource, /verifyPostgresqlRuntimeConnection/u);
});

test("generation covers both clients while SQLite stays the default", () => {
  const packageJson = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8")
  ) as { scripts: Record<string, string> };
  const sqliteSource = readFileSync(
    new URL("../lib/database/sqlite-prisma.ts", import.meta.url),
    "utf8"
  );
  const applicationSource = readFileSync(
    new URL("../lib/database/application-prisma.ts", import.meta.url),
    "utf8"
  );

  assert.match(packageJson.scripts["prisma:generate"] ?? "", /prisma generate/u);
  assert.match(
    packageJson.scripts["prisma:generate"] ?? "",
    /prisma\/postgresql\/prisma\.validation\.config\.ts/u
  );
  assert.doesNotMatch(sqliteSource, /adapter-neon|prisma-postgresql/u);
  assert.match(sqliteSource, /PrismaBetterSqlite3/u);
  assert.match(applicationSource, /createSqlitePrismaClient/u);
  assert.match(applicationSource, /createPostgresqlPrismaClient/u);
});
