import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PostgresqlRuntimeConfigurationError,
  PostgresqlRuntimeUnavailableError,
  createPartitionVerificationGate,
  resolvePostgresqlRuntimeConfiguration,
  verifyPostgresqlRuntimeConnection,
} from "../lib/database/postgresql-runtime";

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
    databaseName: "trialtab_staging",
    databaseUrl: pooledUrl,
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
  ]) {
    assert.throws(
      () => resolvePostgresqlRuntimeConfiguration({ ...deployed, ...overrides }),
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

test("deployed PostgreSQL verifies a database-owned data partition marker", async () => {
  let query = "";
  await verifyPostgresqlRuntimeConnection(
    {
      async $queryRawUnsafe<T>(sql: string) {
        query = sql;
        return [
          { ready: 1, data_partition: "official", marker_count: 1 },
        ] as T;
      },
    },
    "official"
  );
  assert.match(query, /pg_db_role_setting/u);
  assert.match(query, /settings\.setdatabase/u);
  assert.match(query, /settings\.setrole = 0/u);
  assert.doesNotMatch(query, /current_setting/u);

  for (const result of [
    { data_partition: "beta", marker_count: 1 },
    { data_partition: null, marker_count: 0 },
    { data_partition: "official", marker_count: 2 },
  ]) {
    await assert.rejects(
      verifyPostgresqlRuntimeConnection(
        {
          async $queryRawUnsafe<T>() {
            return [{ ready: 1, ...result }] as T;
          },
        },
        "official"
      ),
      PostgresqlRuntimeUnavailableError
    );
  }
});

type MarkerRow = { ready: number; data_partition: string | null; marker_count: number };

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

const officialMarker = { ready: 1, data_partition: "official", marker_count: 1 };

async function guardedOperation(gate: () => Promise<void>, executed: string[]) {
  await gate();
  executed.push("query");
}

test("a transient partition lookup failure is retried by the next operation", async () => {
  const probe = scriptedProbe([new Error("connection reset"), officialMarker]);
  const gate = createPartitionVerificationGate(probe, "official");
  const executed: string[] = [];

  await assert.rejects(guardedOperation(gate, executed), PostgresqlRuntimeUnavailableError);
  assert.deepEqual(executed, []);
  assert.equal(probe.calls, 1);

  await guardedOperation(gate, executed);
  await guardedOperation(gate, executed);
  assert.deepEqual(executed, ["query", "query"]);
  assert.equal(probe.calls, 2, "a successful verification stays cached");
});

test("concurrent operations share one in-flight partition verification", async () => {
  const failing = scriptedProbe([new Error("timeout"), officialMarker]);
  failing.hold();
  const gate = createPartitionVerificationGate(failing, "official");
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

test("a persistent partition marker mismatch never permits an operation", async () => {
  for (const marker of [
    { ready: 1, data_partition: "beta", marker_count: 1 },
    { ready: 1, data_partition: null, marker_count: 0 },
    { ready: 1, data_partition: "official", marker_count: 2 },
  ]) {
    const probe = scriptedProbe([marker]);
    const gate = createPartitionVerificationGate(probe, "official");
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
  assert.match(factorySource, /createPartitionVerificationGate\(/u);
  assert.doesNotMatch(factorySource, /\?\?=/u);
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
