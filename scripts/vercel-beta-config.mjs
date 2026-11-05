#!/usr/bin/env node
// One-time Vercel Beta environment configuration for the staging project.
//
// Purpose:
//   - Add ONLY missing non-secret Beta variables to the "production" environment
//     of the "trialtab-staging" Vercel project.
//   - Never overwrite an existing value.
//   - Never read or print secret/credential values.
//
// Usage (dry-run by default):
//   node scripts/vercel-beta-config.mjs --confirm trialtab-staging:production
//
// Apply (writes to Vercel; requires explicit confirmation AND --apply):
//   node scripts/vercel-beta-config.mjs --confirm trialtab-staging:production --apply
//
// Requires the authenticated Vercel CLI (`vercel`) in PATH.

import { spawnSync } from "node:child_process";

const PROJECT = "trialtab-staging";
const ENVIRONMENT = "production";
const REQUIRED_CONFIRMATION = `${PROJECT}:${ENVIRONMENT}`;

// Non-secret Beta variables whose values are verified public Beta configuration.
// These are safe to add verbatim and contain no credentials.
export const NON_SECRET_VARIABLES = Object.freeze({
  TRIALTAB_DEPLOYMENT_TARGET: "vercel",
  TRIALTAB_APPLICATION_MODE: "beta",
  TRIALTAB_DATA_PARTITION: "beta",
  NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
  NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://trialtab.org",
  NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://staging.trialtab.org",
  NUMT_PUBLIC_APP_ORIGIN: "https://staging.trialtab.org",
  TRIALTAB_DATABASE_BACKEND: "postgresql",
  TRIALTAB_POSTGRES_EXPECTED_DATABASE: "neondb",
  TRIALTAB_POSTGRES_EXPECTED_ROLE: "trialtab_beta_runtime_01",
  TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "br-sweet-bonus-b8zw7grz",
  NUMT_AUTH_TRUSTED_NETWORK_PROVIDER: "vercel",
});

// Variables this script MUST NOT add. Some are secrets; others require an
// operator-verified value (direct Neon hostname, namespace, sender addresses).
// They are reported separately so the operator can set them manually.
export const OPERATOR_ONLY_VARIABLES = Object.freeze([
  "TRIALTAB_POSTGRES_DATABASE_URL",
  "TRIALTAB_POSTGRES_EXPECTED_HOST",
  "NUMT_AUTH_RATE_LIMIT_NAMESPACE",
  "NUMT_AUTH_REDIS_REST_URL",
  "NUMT_AUTH_REDIS_REST_TOKEN",
  "NUMT_AUTH_CSRF_HMAC_KEYS",
  "NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION",
  "NUMT_AUTH_OTP_HMAC_KEYS",
  "NUMT_AUTH_OTP_ACTIVE_KEY_VERSION",
  "NUMT_ACTIVATION_ENCRYPTION_KEYS",
  "NUMT_ACTIVATION_ACTIVE_KEY_VERSION",
  "NUMT_RESEND_API_KEY",
  "NUMT_AUTH_FROM_ADDRESS",
  "NUMT_INVITATION_FROM_ADDRESS",
  "NUMT_RESEND_WEBHOOK_SECRET",
]);

export function buildListCommand() {
  return ["env", "ls", "--environment", ENVIRONMENT];
}

// Vercel CLI 65.x: `env add <name> <environment> --value <value> --yes`.
// The value must be delivered via --value (never positionally) and --yes skips
// the confirmation prompt. --force is intentionally omitted to preserve
// add-only/no-overwrite behavior.
export function buildAddCommand(name, value) {
  return ["env", "add", name, ENVIRONMENT, "--value", value, "--yes"];
}

// Extract variable NAMES from `vercel env ls` output without ever exposing the
// values. The table's first column is the name; header/blank lines are skipped.
export function parseEnvironmentVariableNames(stdout) {
  const names = new Set();
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const name = trimmed.split(/\s+/)[0];
    if (
      !name ||
      name === "name" || // skip the `env ls` header row
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
    ) {
      continue;
    }
    names.add(name);
  }
  return names;
}

export function planConfiguration(existingNames) {
  const entries = Object.entries(NON_SECRET_VARIABLES);
  const missing = entries.filter(([name]) => !existingNames.has(name));
  const present = entries
    .filter(([name]) => existingNames.has(name))
    .map(([name]) => name);
  return { missing, present };
}

// Keep only the first few lines of a CLI error and collapse whitespace so the
// report stays bounded and never echoes a secret value.
export function sanitizeStderr(stderr) {
  return stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" | ");
}

export function applyAdditions(run, missing, apply) {
  const results = [];
  for (const [name, value] of missing) {
    if (!apply) {
      results.push({ name, status: "WOULD_ADD" });
      continue;
    }
    const result = run(buildAddCommand(name, value));
    results.push({
      name,
      status: result.status === 0 ? "ADDED" : "FAILED",
      exitCode: result.status ?? null,
      stderr: result.stderr ? sanitizeStderr(result.stderr) : undefined,
    });
  }
  return results;
}

function run(args) {
  return spawnSync("vercel", args, { encoding: "utf8" });
}

function fail(message) {
  process.stderr.write(`vercel-beta-config: ${message}\n`);
  process.exitCode = 1;
}

function existingEnvironmentVariableNames() {
  const result = run(buildListCommand());
  if (result.status !== 0) {
    fail(
      `could not list environment variables (status ${result.status}); is the Vercel CLI authenticated and linked to ${PROJECT}?`
    );
    return null;
  }
  return parseEnvironmentVariableNames(result.stdout);
}

function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const confirmIndex = args.indexOf("--confirm");
  const confirmation = confirmIndex >= 0 ? args[confirmIndex + 1] : undefined;
  if (confirmation !== REQUIRED_CONFIRMATION) {
    fail(`requires --confirm ${REQUIRED_CONFIRMATION}`);
    return;
  }

  const existing = existingEnvironmentVariableNames();
  if (existing === null) return;

  const { missing, present } = planConfiguration(existing);
  process.stdout.write(
    `vercel-beta-config: ${present.length} present, ${missing.length} missing in ${REQUIRED_CONFIRMATION}.\n`
  );

  for (const result of applyAdditions(run, missing, apply)) {
    if (result.status === "WOULD_ADD") {
      process.stdout.write(`WOULD ADD ${result.name}\n`);
    } else if (result.status === "ADDED") {
      process.stdout.write(`ADDED ${result.name}\n`);
    } else {
      process.stdout.write(
        `FAILED ${result.name} (status ${result.exitCode})${result.stderr ? `: ${result.stderr}` : ""}\n`
      );
    }
  }

  process.stdout.write("\nRequires operator setup (not written by this script):\n");
  for (const name of OPERATOR_ONLY_VARIABLES) {
    process.stdout.write(`  ${name}\n`);
  }
}

if (import.meta.main) {
  main();
}
