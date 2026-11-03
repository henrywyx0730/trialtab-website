// Focused regression checks for scripts/production-smoke.mjs.
//
// These tests exercise the pure helpers without starting the application. They
// verify the exception-based failure path, the strict 401 authentication
// boundary, environment isolation, and hardened child-process termination.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

import {
  SmokeFailure,
  assertAuthenticationBoundary,
  fail,
  isolatedEnvironment,
  terminateChild,
} from "../scripts/production-smoke.mjs";

test("fail throws SmokeFailure instead of exiting the process", () => {
  assert.throws(() => fail("boom"), SmokeFailure);
  assert.throws(() => fail("boom"), /production smoke: boom/u);
});

test("the authentication boundary requires exactly HTTP 401", () => {
  assert.doesNotThrow(() => assertAuthenticationBoundary(401));
  assert.throws(() => assertAuthenticationBoundary(200), SmokeFailure);
  assert.throws(() => assertAuthenticationBoundary(503), SmokeFailure);
});

test("production subprocesses inherit only allowlisted system variables", () => {
  const secrets = {
    VERCEL: "1",
    VERCEL_ENV: "production",
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
    TRIALTAB_POSTGRES_DATABASE_URL: "postgresql://example.invalid/db",
    TRIALTAB_POSTGRES_DIRECT_URL: "postgresql://example.invalid/db",
    NUMT_AUTH_REDIS_REST_URL: "https://example.invalid",
    NUMT_AUTH_REDIS_REST_TOKEN: "redis-secret",
    NUMT_RESEND_API_KEY: "re_test_secret",
    NUMT_RESEND_WEBHOOK_SECRET: "whsec_secret",
  };
  for (const [name, value] of Object.entries(secrets)) {
    process.env[name] = value;
  }
  // A parent DATABASE_URL must be replaced by the explicit smoke value, never
  // inherited verbatim.
  process.env.DATABASE_URL = "file:/tmp/unrelated.db";
  try {
    const environment = isolatedEnvironment({
      NODE_ENV: "production",
      TRIALTAB_DATABASE_BACKEND: "sqlite",
      DATABASE_URL: "file:/tmp/smoke.db",
    });
    assert.equal(environment.NODE_ENV, "production");
    assert.equal(environment.TRIALTAB_DATABASE_BACKEND, "sqlite");
    assert.equal(environment.DATABASE_URL, "file:/tmp/smoke.db");
    assert.ok(environment.PATH, "PATH must be inherited");
    for (const name of Object.keys(secrets)) {
      assert.equal(
        environment[name],
        undefined,
        `${name} must not be inherited into a build subprocess`
      );
    }
  } finally {
    delete process.env.DATABASE_URL;
    for (const name of Object.keys(secrets)) {
      delete process.env[name];
    }
  }
});

test("terminateChild resolves immediately for an already-exited child", async () => {
  const child = spawn(process.execPath, ["-e", ""]);
  await new Promise((resolveExit) => child.once("exit", resolveExit));
  const started = Date.now();
  await terminateChild(child);
  assert.ok(Date.now() - started < 1_000, "already-exited child must not wait");
});

test("terminateChild stops a long-running child within the timeout", async () => {
  const child = spawn(process.execPath, [
    "-e",
    "setInterval(() => {}, 1000)",
  ]);
  const started = Date.now();
  await terminateChild(child, 2_000);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 5_000, "termination must not wait indefinitely");
  assert.ok(
    child.exitCode !== null || child.signalCode !== null,
    "child must have exited"
  );
});

test("terminateChild resolves when the child fails to spawn", async () => {
  const child = spawn("definitely-not-a-real-command");
  await terminateChild(child);
});
