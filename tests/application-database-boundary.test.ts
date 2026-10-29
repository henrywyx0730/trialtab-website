import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  ApplicationDatabaseConfigurationError,
  createApplicationPrismaClient,
  resolveApplicationDatabaseBackend,
} from "../lib/database/application-prisma";
import { PostgresqlRuntimeConfigurationError } from "../lib/database/postgresql-runtime";

test("SQLite remains the explicit or implicit local application backend", async () => {
  assert.equal(resolveApplicationDatabaseBackend({}), "sqlite");
  assert.equal(
    resolveApplicationDatabaseBackend({ TRIALTAB_DATABASE_BACKEND: "sqlite" }),
    "sqlite"
  );

  const directory = mkdtempSync(join(tmpdir(), "trialtab-application-db-"));
  const database = createApplicationPrismaClient({
    DATABASE_URL: `file:${join(directory, "application.db")}`,
  });
  try {
    const result = await database.$queryRawUnsafe<Array<{ ready: bigint }>>(
      "SELECT 1 AS ready"
    );
    assert.equal(Number(result[0]?.ready), 1);
  } finally {
    await database.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("PostgreSQL selection is explicit and never falls back after invalid configuration", () => {
  assert.equal(
    resolveApplicationDatabaseBackend({
      TRIALTAB_DATABASE_BACKEND: "postgresql",
    }),
    "postgresql"
  );
  assert.throws(
    () =>
      createApplicationPrismaClient({
        TRIALTAB_DATABASE_BACKEND: "postgresql",
        DATABASE_URL: "file:/tmp/must-not-be-used.db",
      }),
    PostgresqlRuntimeConfigurationError
  );
});

test("Vercel deployments require an explicit PostgreSQL backend", () => {
  const vercel = {
    VERCEL: "1",
    VERCEL_ENV: "preview",
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
  };

  assert.throws(
    () => resolveApplicationDatabaseBackend(vercel),
    ApplicationDatabaseConfigurationError
  );
  assert.throws(
    () =>
      resolveApplicationDatabaseBackend({
        ...vercel,
        TRIALTAB_DATABASE_BACKEND: "sqlite",
      }),
    ApplicationDatabaseConfigurationError
  );
  assert.equal(
    resolveApplicationDatabaseBackend({
      ...vercel,
      TRIALTAB_DATABASE_BACKEND: "postgresql",
      TRIALTAB_APPLICATION_MODE: "beta",
      TRIALTAB_DATA_PARTITION: "beta",
      NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
      NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://trialtab.org",
      NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.trialtab.org",
      NUMT_PUBLIC_APP_ORIGIN: "https://beta.trialtab.org",
    }),
    "postgresql"
  );
});

test("partial or contradictory Vercel markers fail closed", () => {
  for (const environment of [
    { VERCEL: "1" },
    { VERCEL_ENV: "production" },
    { TRIALTAB_DEPLOYMENT_TARGET: "vercel" },
    {
      VERCEL: "1",
      VERCEL_ENV: "development",
      TRIALTAB_DEPLOYMENT_TARGET: "vercel",
      TRIALTAB_DATABASE_BACKEND: "postgresql",
    },
  ]) {
    assert.throws(
      () => resolveApplicationDatabaseBackend(environment),
      ApplicationDatabaseConfigurationError
    );
  }
});

test("unknown backend values fail closed without retaining their input", () => {
  const secret = "unsupported-secret-backend";
  assert.throws(
    () =>
      resolveApplicationDatabaseBackend({
        TRIALTAB_DATABASE_BACKEND: secret,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ApplicationDatabaseConfigurationError);
      assert.doesNotMatch(error.message, new RegExp(secret));
      assert.equal(error.cause, undefined);
      return true;
    }
  );
});

test("the application singleton is exposed through one server-only facade", () => {
  const facade = readFileSync(
    new URL("../lib/prisma.server.ts", import.meta.url),
    "utf8"
  );
  const singleton = readFileSync(
    new URL("../lib/prisma.ts", import.meta.url),
    "utf8"
  );

  assert.match(facade, /import "server-only"/u);
  assert.match(facade, /\.\/prisma/u);
  assert.match(singleton, /createApplicationPrismaClient/u);
  assert.doesNotMatch(singleton, /PrismaBetterSqlite3|PrismaNeon/u);
});

test("production database consumers import the server-only facade", () => {
  const consumers = [
    "../lib/authorization/authorization-service.server.ts",
    "../lib/authorization/critical-admin-mutations.server.ts",
    "../lib/authorization/judge-assignment-management.server.ts",
    "../lib/authorization/judge-ballot-operations.server.ts",
    "../lib/authorization/judge-pairing-reads.server.ts",
    "../lib/authorization/protected-tournament-reads.server.ts",
    "../lib/authorization/roster-mutations.server.ts",
    "../lib/ballots/ballot-lifecycle-service.server.ts",
    "../lib/deployment/health.server.ts",
    "../lib/identity/activation-credential-service.server.ts",
    "../lib/identity/activation-http.server.ts",
    "../lib/identity/admin-bootstrap-http.server.ts",
    "../lib/identity/authentication-challenge-service.server.ts",
    "../lib/identity/authentication-email-delivery-service.server.ts",
    "../lib/identity/authentication-http.server.ts",
    "../lib/identity/invitation-delivery-reconciliation-service.server.ts",
    "../lib/identity/invitation-delivery-tracking-service.server.ts",
    "../lib/identity/invitation-sending-service.server.ts",
    "../lib/identity/session-service.server.ts",
  ];

  for (const consumer of consumers) {
    const source = readFileSync(new URL(consumer, import.meta.url), "utf8");
    assert.match(source, /@\/lib\/prisma\.server/u, consumer);
    assert.doesNotMatch(source, /from "@\/lib\/prisma"/u, consumer);
  }

  const legacyRoute = readFileSync(
    new URL("../app/api/login/route.ts", import.meta.url),
    "utf8"
  );
  assert.match(legacyRoute, /import\("@\/lib\/prisma\.server"\)/u);
});
