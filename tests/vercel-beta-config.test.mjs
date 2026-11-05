// Regression tests for scripts/vercel-beta-config.mjs using a mocked Vercel CLI.
//
// Covers the corrected `env add` invocation (--value + --yes), name parsing,
// missing/present detection (including variables created by a partial run),
// and success / failure / partial-success apply behavior.

import assert from "node:assert/strict";
import test from "node:test";

import {
  NON_SECRET_VARIABLES,
  OPERATOR_ONLY_VARIABLES,
  applyAdditions,
  buildAddCommand,
  buildListCommand,
  parseEnvironmentVariableNames,
  planConfiguration,
  sanitizeStderr,
} from "../scripts/vercel-beta-config.mjs";

test("env add delivers the value via --value with --yes, never positionally", () => {
  const command = buildAddCommand("FOO", "bar");
  assert.deepEqual(command, [
    "env",
    "add",
    "FOO",
    "production",
    "--value",
    "bar",
    "--yes",
  ]);
  // The value must follow --value, never sit in the positional region
  // (indices 0-3 are `env add <name> <environment>`).
  const valueIndex = command.indexOf("bar");
  assert.equal(valueIndex, 5);
  assert.equal(command[valueIndex - 1], "--value");
});

test("env ls targets the production environment", () => {
  assert.deepEqual(buildListCommand(), ["env", "ls", "--environment", "production"]);
});

test("parseEnvironmentVariableNames extracts names and ignores values", () => {
  const stdout = [
    " name        value        environments",
    " TRIALTAB_DEPLOYMENT_TARGET  vercel  Production",
    " NUMT_AUTH_REDIS_REST_TOKEN  <secret>  Production",
    "",
  ].join("\n");
  const names = parseEnvironmentVariableNames(stdout);
  assert.deepEqual(
    [...names].sort(),
    ["NUMT_AUTH_REDIS_REST_TOKEN", "TRIALTAB_DEPLOYMENT_TARGET"]
  );
});

test("planConfiguration distinguishes missing from present", () => {
  const existing = new Set([
    "TRIALTAB_DEPLOYMENT_TARGET",
    "TRIALTAB_DATABASE_BACKEND",
  ]);
  const { missing, present } = planConfiguration(existing);
  assert.deepEqual(present, [
    "TRIALTAB_DEPLOYMENT_TARGET",
    "TRIALTAB_DATABASE_BACKEND",
  ]);
  assert.ok(!missing.some(([name]) => name === "TRIALTAB_DEPLOYMENT_TARGET"));
  assert.ok(missing.some(([name]) => name === "TRIALTAB_APPLICATION_MODE"));
  assert.equal(
    missing.length,
    Object.keys(NON_SECRET_VARIABLES).length - 2
  );
});

test("planConfiguration detects variables created by a partial previous run", () => {
  const alreadyCreated = Object.keys(NON_SECRET_VARIABLES).slice(0, 5);
  const { missing } = planConfiguration(new Set(alreadyCreated));
  assert.equal(
    missing.length,
    Object.keys(NON_SECRET_VARIABLES).length - alreadyCreated.length
  );
  assert.ok(!missing.some(([name]) => alreadyCreated.includes(name)));
});

test("applyAdditions reports full success", () => {
  const missing = Object.entries(NON_SECRET_VARIABLES).slice(0, 2);
  const results = applyAdditions(() => ({ status: 0 }), missing, true);
  assert.deepEqual(
    results.map(({ status }) => status),
    ["ADDED", "ADDED"]
  );
});

test("applyAdditions reports full failure with exit code", () => {
  const missing = [["A", "1"], ["B", "2"]];
  const results = applyAdditions(() => ({ status: 2, stderr: "error: bad" }), missing, true);
  assert.deepEqual(
    results.map(({ status }) => status),
    ["FAILED", "FAILED"]
  );
  assert.ok(results.every(({ exitCode }) => exitCode === 2));
  assert.ok(results.every(({ stderr }) => stderr === "error: bad"));
});

test("applyAdditions reports partial success", () => {
  const missing = [["A", "1"], ["B", "2"], ["C", "3"]];
  const results = applyAdditions(
    (args) => ({ status: args[2] === "B" ? 2 : 0 }),
    missing,
    true
  );
  assert.deepEqual(
    results.map(({ status }) => status),
    ["ADDED", "FAILED", "ADDED"]
  );
});

test("applyAdditions runs no commands in dry-run mode", () => {
  const missing = [["A", "1"], ["B", "2"]];
  let invocations = 0;
  const results = applyAdditions(
    () => {
      invocations += 1;
      return { status: 0 };
    },
    missing,
    false
  );
  assert.equal(invocations, 0);
  assert.deepEqual(
    results.map(({ status }) => status),
    ["WOULD_ADD", "WOULD_ADD"]
  );
});

test("sanitizeStderr bounds and collapses CLI errors", () => {
  assert.equal(
    sanitizeStderr("  line one  \n\n  line two  \n  line three  \n  line four  "),
    "line one | line two | line three"
  );
});

test("operator-only variables are never added and contain no non-secret entries", () => {
  const nonSecret = new Set(Object.keys(NON_SECRET_VARIABLES));
  for (const name of OPERATOR_ONLY_VARIABLES) {
    assert.ok(!nonSecret.has(name), `${name} must not be auto-added`);
  }
});
