import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  createReadinessHandler,
  handleLivenessRequest,
} from "../lib/deployment/health";
import { assertReplicationHealthy } from "../lib/deployment/replication-health.mjs";

function replicationEnvironment(directory: string) {
  const volumeRoot = join(directory, "volume");
  const databasePath = join(volumeRoot, "trialtab.db");
  mkdirSync(volumeRoot);
  return {
    NODE_ENV: "test" as const,
    TRIALTAB_DEPLOYMENT_RUNTIME: "1",
    TRIALTAB_BACKUP_ENVIRONMENT: "staging",
    TRIALTAB_SQLITE_VOLUME_ROOT: volumeRoot,
    TRIALTAB_LITESTREAM_DATABASE_PATH: databasePath,
    TRIALTAB_LITESTREAM_BINARY: "/usr/local/bin/litestream",
    TRIALTAB_LITESTREAM_CONFIG: "/etc/litestream.yml",
    TRIALTAB_LITESTREAM_SOCKET_PATH: join(volumeRoot, ".litestream.sock"),
    TRIALTAB_LITESTREAM_HEALTH_PATH: join(volumeRoot, ".litestream-health.json"),
    TRIALTAB_LITESTREAM_R2_BUCKET: "trialtab-staging-backups",
    TRIALTAB_LITESTREAM_R2_PREFIX: "staging/trialtab",
    TRIALTAB_LITESTREAM_R2_ENDPOINT:
      "https://example-account.r2.cloudflarestorage.com",
    TRIALTAB_LITESTREAM_R2_ACCESS_KEY_ID: "test-access-key",
    TRIALTAB_LITESTREAM_R2_SECRET_ACCESS_KEY: "test-secret-key",
    DATABASE_URL: `file:${databasePath}`,
  };
}

test("liveness is generic and non-cacheable", async () => {
  const response = handleLivenessRequest();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true });
});

test("readiness reflects database availability without disclosing details", async () => {
  const ready = createReadinessHandler(async () => undefined);
  const unavailable = createReadinessHandler(async () => {
    throw new Error("database path and credential details");
  });

  const success = await ready();
  const failure = await unavailable();

  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { ok: true });
  assert.equal(failure.status, 503);
  const failureBody = await failure.text();
  assert.deepEqual(JSON.parse(failureBody), { ok: false });
  assert.equal(failure.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(failureBody, /database|credential|path/i);
});

test("health Route Handlers use the Node runtime and bounded handlers", () => {
  const liveRoute = readFileSync("app/api/health/live/route.ts", "utf8");
  const readyRoute = readFileSync("app/api/health/ready/route.ts", "utf8");

  assert.match(liveRoute, /export const runtime = "nodejs"/);
  assert.match(readyRoute, /export const runtime = "nodejs"/);
  assert.doesNotMatch(`${liveRoute}\n${readyRoute}`, /DATABASE_URL|error\.message/);
});

test("deployment readiness rejects missing and stale replication health", () => {
  const directory = mkdtempSync(join(tmpdir(), "trialtab-replication-health-"));
  const environment = replicationEnvironment(directory);
  const healthPath = environment.TRIALTAB_LITESTREAM_HEALTH_PATH;
  const now = new Date("2026-10-19T12:00:00.000Z");

  try {
    assert.throws(
      () => assertReplicationHealthy({ environment, now }),
      /replication health is unavailable/i
    );
    writeFileSync(
      healthPath,
      JSON.stringify({
        status: "healthy",
        lastSuccessfulSyncAt: "2026-10-19T11:59:00.000Z",
      })
    );
    assert.doesNotThrow(() => assertReplicationHealthy({ environment, now }));

    writeFileSync(
      healthPath,
      JSON.stringify({
        status: "healthy",
        lastSuccessfulSyncAt: "2026-10-19T11:50:00.000Z",
      })
    );
    assert.throws(
      () => assertReplicationHealthy({ environment, now }),
      /replication health is unavailable/i
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("local development readiness does not require Litestream", () => {
  assert.doesNotThrow(() =>
    assertReplicationHealthy({
      environment: { NODE_ENV: "test", TRIALTAB_DEPLOYMENT_RUNTIME: "0" },
    })
  );
});

test("verified Vercel readiness does not require dormant Litestream health", () => {
  assert.doesNotThrow(() =>
    assertReplicationHealthy({
      environment: {
        NODE_ENV: "test",
        VERCEL: "1",
        VERCEL_ENV: "production",
        TRIALTAB_DEPLOYMENT_TARGET: "vercel",
      },
    })
  );
});
