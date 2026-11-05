// Unit tests for scripts/vercel-beta-verify.mjs using synthetic credentials
// and fake endpoints. No real secret is present in this file.

import assert from "node:assert/strict";
import test from "node:test";

import {
  EXPECTED,
  POOLED_HOST,
  parsePooledUrl,
  verifyBetaConfiguration,
} from "../scripts/vercel-beta-verify.mjs";

const DIRECT_HOST = EXPECTED.directHost;

function syntheticEnvironment(overrides = {}) {
  return {
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
    TRIALTAB_APPLICATION_MODE: "beta",
    TRIALTAB_DATA_PARTITION: "beta",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://trialtab.org",
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://staging.trialtab.org",
    NUMT_PUBLIC_APP_ORIGIN: "https://staging.trialtab.org",
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL:
      `postgresql://${EXPECTED.role}:synthetic-password@${POOLED_HOST}/${EXPECTED.databaseName}?sslmode=verify-full`,
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: EXPECTED.databaseName,
    TRIALTAB_POSTGRES_EXPECTED_HOST: DIRECT_HOST,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: EXPECTED.role,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: EXPECTED.branchId,
    NUMT_AUTH_TRUSTED_NETWORK_PROVIDER: "vercel",
    NUMT_AUTH_REDIS_REST_URL: "https://example.upstash.io",
    NUMT_AUTH_REDIS_REST_TOKEN: "synthetic-redis-token",
    NUMT_AUTH_RATE_LIMIT_NAMESPACE: "trialtab:auth:v1:beta",
    NUMT_AUTH_CSRF_HMAC_KEYS: "synthetic-csrf",
    NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION: "1",
    NUMT_AUTH_OTP_HMAC_KEYS: "synthetic-otp",
    NUMT_AUTH_OTP_ACTIVE_KEY_VERSION: "1",
    NUMT_ACTIVATION_ENCRYPTION_KEYS: "synthetic-activation",
    NUMT_ACTIVATION_ACTIVE_KEY_VERSION: "1",
    NUMT_RESEND_API_KEY: "re_synthetic",
    NUMT_AUTH_FROM_ADDRESS: "beta@trialtab.org",
    NUMT_INVITATION_FROM_ADDRESS: "beta@trialtab.org",
    NUMT_RESEND_WEBHOOK_SECRET: "whsec_synthetic",
    ...overrides,
  };
}

test("a fully correct synthetic environment passes every check", () => {
  const results = verifyBetaConfiguration(syntheticEnvironment());
  assert.ok(results.length > 0);
  assert.ok(
    results.every(({ status }) => status === "PASS"),
    `unexpected non-PASS: ${results
      .filter((r) => r.status !== "PASS")
      .map((r) => `${r.name}=${r.status}`)
      .join(", ")}`
  );
});

test("missing values are reported MISSING, not silently passed", () => {
  const results = verifyBetaConfiguration({});
  const statuses = new Set(results.map(({ status }) => status));
  assert.ok(statuses.has("MISSING"));
  assert.ok(!statuses.has("PASS"));
});

test("a wrong application mode is reported FAIL", () => {
  const results = verifyBetaConfiguration(
    syntheticEnvironment({ TRIALTAB_APPLICATION_MODE: "official" })
  );
  const mode = results.find(({ name }) => name === "application-mode");
  assert.equal(mode.status, "FAIL");
});

test("a pooled EXPECTED_HOST is rejected as FAIL", () => {
  const results = verifyBetaConfiguration(
    syntheticEnvironment({ TRIALTAB_POSTGRES_EXPECTED_HOST: POOLED_HOST })
  );
  const host = results.find(({ name }) => name === "expected-host");
  assert.equal(host.status, "FAIL");
});

test("a non-beta Redis namespace is reported FAIL", () => {
  const results = verifyBetaConfiguration(
    syntheticEnvironment({
      NUMT_AUTH_RATE_LIMIT_NAMESPACE: "trialtab:auth:v1:official",
    })
  );
  const namespace = results.find(({ name }) => name === "redis-namespace");
  assert.equal(namespace.status, "FAIL");
});

test("a runtime URL targeting the wrong database is FAIL", () => {
  const wrongUrl =
    `postgresql://${EXPECTED.role}:pw@${POOLED_HOST}/wrongdb?sslmode=verify-full`;
  const results = verifyBetaConfiguration(
    syntheticEnvironment({ TRIALTAB_POSTGRES_DATABASE_URL: wrongUrl })
  );
  const url = results.find(({ name }) => name === "runtime-url");
  assert.equal(url.status, "FAIL");
});

test("parsePooledUrl exposes structure but never the password", () => {
  const parsed = parsePooledUrl(
    `postgresql://${EXPECTED.role}:hunter2@${POOLED_HOST}/${EXPECTED.databaseName}?sslmode=verify-full`
  );
  assert.equal(parsed.database, EXPECTED.databaseName);
  assert.equal(parsed.role, EXPECTED.role);
  assert.equal(parsed.hostname, POOLED_HOST);
  assert.equal(parsed.hasPassword, true);
  // The parser result must not include the raw password.
  assert.equal("password" in parsed, false);
});

test("verifyBetaConfiguration consumes process.env directly", () => {
  const names = Object.keys(syntheticEnvironment());
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const [name, value] of Object.entries(syntheticEnvironment())) {
      process.env[name] = value;
    }
    const results = verifyBetaConfiguration(process.env);
    assert.ok(results.every(({ status }) => status === "PASS"));
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("fail-closed detection: any FAIL or MISSING marks the run failed", () => {
  const results = verifyBetaConfiguration(
    syntheticEnvironment({
      TRIALTAB_APPLICATION_MODE: "official",
      NUMT_RESEND_WEBHOOK_SECRET: undefined,
    })
  );
  const failures = results.filter(
    ({ status }) => status === "FAIL" || status === "MISSING"
  );
  assert.ok(failures.length >= 2);
});
