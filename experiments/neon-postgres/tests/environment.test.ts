import assert from "node:assert/strict";
import test from "node:test";

import {
  parseNeonPocEnvironment,
  POC_DATABASE_PREFIX,
} from "../src/environment";

const databaseName = `${POC_DATABASE_PREFIX}october`;
const runtimeUrl =
  `postgresql://poc_user:runtime-secret@ep-trialtab-poc-pooler.us-east-2.aws.neon.tech/${databaseName}?sslmode=require`;
const directUrl =
  `postgresql://poc_user:direct-secret@ep-trialtab-poc.us-east-2.aws.neon.tech/${databaseName}?sslmode=require`;

function validEnvironment() {
  return {
    NEON_POC_DATABASE_URL: runtimeUrl,
    NEON_POC_DIRECT_URL: directUrl,
    NEON_POC_CONFIRM_DISPOSABLE: databaseName,
  };
}

test("accepts matching pooled and direct URLs for an explicitly confirmed PoC database", () => {
  const result = parseNeonPocEnvironment(validEnvironment());

  assert.equal(result.databaseName, databaseName);
  assert.equal(result.runtimeUrl, runtimeUrl);
  assert.equal(result.directUrl, directUrl);
});

test("rejects missing PoC configuration", () => {
  assert.throws(
    () => parseNeonPocEnvironment({}),
    /Disposable Neon PoC configuration is unavailable\./
  );
});

test("rejects a runtime URL that is not pooled", () => {
  const environment = validEnvironment();
  environment.NEON_POC_DATABASE_URL = directUrl;

  assert.throws(
    () => parseNeonPocEnvironment(environment),
    /Disposable Neon PoC configuration is invalid\./
  );
});

test("rejects a direct migration URL that uses the pooler", () => {
  const environment = validEnvironment();
  environment.NEON_POC_DIRECT_URL = runtimeUrl;

  assert.throws(
    () => parseNeonPocEnvironment(environment),
    /Disposable Neon PoC configuration is invalid\./
  );
});

test("rejects non-Neon hosts and non-TLS connections", () => {
  const nonNeon = validEnvironment();
  nonNeon.NEON_POC_DIRECT_URL =
    `postgresql://poc_user:secret@localhost/${databaseName}?sslmode=require`;
  assert.throws(() => parseNeonPocEnvironment(nonNeon));

  const noTls = validEnvironment();
  noTls.NEON_POC_DIRECT_URL =
    `postgresql://poc_user:secret@ep-trialtab-poc.us-east-2.aws.neon.tech/${databaseName}`;
  assert.throws(() => parseNeonPocEnvironment(noTls));
});

test("rejects mismatched branches, users, databases, and confirmation", () => {
  const mismatches = [
    {
      NEON_POC_DIRECT_URL:
        `postgresql://poc_user:secret@ep-other.us-east-2.aws.neon.tech/${databaseName}?sslmode=require`,
    },
    {
      NEON_POC_DIRECT_URL:
        `postgresql://other_user:secret@ep-trialtab-poc.us-east-2.aws.neon.tech/${databaseName}?sslmode=require`,
    },
    {
      NEON_POC_DIRECT_URL:
        "postgresql://poc_user:secret@ep-trialtab-poc.us-east-2.aws.neon.tech/trialtab_poc_other?sslmode=require",
    },
    { NEON_POC_CONFIRM_DISPOSABLE: "trialtab_poc_other" },
  ];

  for (const mismatch of mismatches) {
    assert.throws(() =>
      parseNeonPocEnvironment({ ...validEnvironment(), ...mismatch })
    );
  }
});

test("requires a dedicated PoC database name", () => {
  const environment = validEnvironment();
  environment.NEON_POC_DATABASE_URL =
    "postgresql://poc_user:secret@ep-trialtab-poc-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
  environment.NEON_POC_DIRECT_URL =
    "postgresql://poc_user:secret@ep-trialtab-poc.us-east-2.aws.neon.tech/neondb?sslmode=require";
  environment.NEON_POC_CONFIRM_DISPOSABLE = "neondb";

  assert.throws(() => parseNeonPocEnvironment(environment));
});

test("never includes connection credentials in validation errors", () => {
  const environment = validEnvironment();
  environment.NEON_POC_DIRECT_URL =
    `postgresql://poc_user:do-not-print-me@localhost/${databaseName}?sslmode=require`;

  assert.throws(
    () => parseNeonPocEnvironment(environment),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /do-not-print-me|poc_user|localhost/);
      return true;
    }
  );
});
