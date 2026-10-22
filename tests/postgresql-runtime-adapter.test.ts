import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PostgresqlRuntimeConfigurationError,
  PostgresqlRuntimeUnavailableError,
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
