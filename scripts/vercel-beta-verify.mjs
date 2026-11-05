#!/usr/bin/env node
// Read-only Vercel Beta environment verification for the staging project.
//
// Consumes the production environment directly from process.env, which the
// official Vercel CLI injects via:
//
//   npx vercel@65.11.0 env run -e production -- node scripts/vercel-beta-verify.mjs
//
// The script itself performs no file I/O, no network access, no database
// connection, no email, and no cloud mutation. It only reads process.env and
// compares values against the verified public Beta configuration, printing
// PASS / FAIL / MISSING / UNVERIFIED per check. No secret value is ever
// printed. It fails closed (exit 1) if any required value is missing or
// mismatched.

// Verified public Beta configuration (non-secret identifiers only).
export const EXPECTED = Object.freeze({
  applicationMode: "beta",
  dataPartition: "beta",
  publicApplicationMode: "beta",
  officialOrigin: "https://trialtab.org",
  betaOrigin: "https://staging.trialtab.org",
  appOrigin: "https://staging.trialtab.org",
  databaseBackend: "postgresql",
  deploymentTarget: "vercel",
  databaseName: "neondb",
  role: "trialtab_beta_runtime_01",
  branchId: "br-sweet-bonus-b8zw7grz",
  directHost: "ep-hidden-glade-b85kc0qk.c-14.us-east-1.aws.neon.tech",
});

// The pooled hostname is the direct host with `-pooler` inserted into the first
// label, exactly as lib/database/postgresql-runtime.ts derives it.
function pooledHostFor(directHost) {
  const labels = directHost.split(".");
  return `${labels[0]}-pooler.${labels.slice(1).join(".")}`;
}

export const POOLED_HOST = pooledHostFor(EXPECTED.directHost);

function present(value) {
  return value !== undefined && value.trim() !== "";
}

function equal(environment, name, expected) {
  const value = environment[name];
  if (!present(value)) return { status: "MISSING", detail: "not set" };
  if (value !== expected) {
    return { status: "FAIL", detail: `expected ${expected}` };
  }
  return { status: "PASS" };
}

function presenceCheck(environment, names) {
  const results = [];
  for (const name of names) {
    results.push({
      name,
      status: present(environment[name]) ? "PASS" : "MISSING",
      detail: present(environment[name]) ? "present" : "not set",
    });
  }
  return results;
}

// Parses a pooled URL without ever exposing its password. Returns
// { database, role, hostname, sslmode, hasPassword, channelBinding } or
// { error } when the URL is malformed.
export function parsePooledUrl(value) {
  if (!present(value)) return { error: "not set" };
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { error: "malformed URL" };
  }
  const firstLabel = parsed.hostname.split(".")[0] ?? "";
  return {
    protocol: parsed.protocol,
    role: decodeURIComponent(parsed.username),
    database: decodeURIComponent(parsed.pathname.slice(1)),
    hostname: parsed.hostname,
    firstLabel,
    sslmodes: parsed.searchParams.getAll("sslmode"),
    hasPassword: Boolean(parsed.password),
    hasOptions: parsed.searchParams.has("options"),
    hasHash: Boolean(parsed.hash),
    channelBinding: parsed.searchParams.get("channel_binding"),
  };
}

function runtimeUrlCheck(environment) {
  const url = environment.TRIALTAB_POSTGRES_DATABASE_URL;
  const parsed = parsePooledUrl(url);
  if (parsed.error) {
    return { status: parsed.error === "not set" ? "MISSING" : "FAIL", detail: parsed.error };
  }
  const problems = [];
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    problems.push("protocol");
  }
  if (!parsed.hostname.endsWith(".neon.tech") || !parsed.firstLabel.endsWith("-pooler")) {
    problems.push("must be a Neon -pooler host");
  }
  if (parsed.hostname !== POOLED_HOST) {
    problems.push(`expected pooled host ${POOLED_HOST}`);
  }
  if (parsed.database !== EXPECTED.databaseName) {
    problems.push(`database must be ${EXPECTED.databaseName}`);
  }
  if (parsed.role !== EXPECTED.role) {
    problems.push(`role must be ${EXPECTED.role}`);
  }
  if (!parsed.hasPassword) {
    problems.push("password missing");
  }
  if (parsed.sslmodes.length !== 1 || !["require", "verify-full"].includes(parsed.sslmodes[0] ?? "")) {
    problems.push("sslmode must be require or verify-full");
  }
  if (parsed.hasOptions) {
    problems.push("options parameter forbidden");
  }
  if (parsed.hasHash) {
    problems.push("hash forbidden");
  }
  if (problems.length > 0) {
    return { status: "FAIL", detail: problems.join("; ") };
  }
  return { status: "PASS", detail: "pooled URL well-formed" };
}

function expectedHostCheck(environment) {
  const value = environment.TRIALTAB_POSTGRES_EXPECTED_HOST;
  if (!present(value)) return { status: "MISSING", detail: "not set" };
  const firstLabel = value.split(".")[0] ?? "";
  if (firstLabel.endsWith("-pooler")) {
    return { status: "FAIL", detail: "must be the direct (non -pooler) host" };
  }
  if (value !== EXPECTED.directHost) {
    return { status: "FAIL", detail: `expected ${EXPECTED.directHost}` };
  }
  return { status: "PASS" };
}

// The single, testable verification routine. Returns one entry per check with
// { name, status: PASS|FAIL|MISSING|UNVERIFIED, detail }.
export function verifyBetaConfiguration(environment) {
  const results = [];
  results.push({
    name: "application-mode",
    ...equal(environment, "TRIALTAB_APPLICATION_MODE", EXPECTED.applicationMode),
  });
  results.push({
    name: "data-partition",
    ...equal(environment, "TRIALTAB_DATA_PARTITION", EXPECTED.dataPartition),
  });
  results.push({
    name: "public-application-mode",
    ...equal(
      environment,
      "NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE",
      EXPECTED.publicApplicationMode
    ),
  });
  results.push({
    name: "official-origin",
    ...equal(environment, "NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN", EXPECTED.officialOrigin),
  });
  results.push({
    name: "beta-origin",
    ...equal(environment, "NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN", EXPECTED.betaOrigin),
  });
  results.push({
    name: "app-origin",
    ...equal(environment, "NUMT_PUBLIC_APP_ORIGIN", EXPECTED.appOrigin),
  });
  results.push({
    name: "database-backend",
    ...equal(environment, "TRIALTAB_DATABASE_BACKEND", EXPECTED.databaseBackend),
  });
  results.push({
    name: "deployment-target",
    ...equal(environment, "TRIALTAB_DEPLOYMENT_TARGET", EXPECTED.deploymentTarget),
  });
  results.push({
    name: "runtime-url",
    ...runtimeUrlCheck(environment),
  });
  results.push({
    name: "expected-host",
    ...expectedHostCheck(environment),
  });
  results.push({
    name: "expected-branch-id",
    ...equal(environment, "TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID", EXPECTED.branchId),
  });
  results.push({
    name: "expected-database",
    ...equal(environment, "TRIALTAB_POSTGRES_EXPECTED_DATABASE", EXPECTED.databaseName),
  });
  results.push({
    name: "expected-role",
    ...equal(environment, "TRIALTAB_POSTGRES_EXPECTED_ROLE", EXPECTED.role),
  });

  const namespace = environment.NUMT_AUTH_RATE_LIMIT_NAMESPACE;
  results.push({
    name: "redis-namespace",
    status: !present(namespace)
      ? "MISSING"
      : namespace.endsWith(":beta")
        ? "PASS"
        : "FAIL",
    detail: !present(namespace) ? "not set" : namespace.endsWith(":beta") ? "ends with :beta" : "must end with :beta",
  });

  results.push(
    ...presenceCheck(environment, [
      "NUMT_AUTH_CSRF_HMAC_KEYS",
      "NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION",
      "NUMT_AUTH_OTP_HMAC_KEYS",
      "NUMT_AUTH_OTP_ACTIVE_KEY_VERSION",
      "NUMT_ACTIVATION_ENCRYPTION_KEYS",
      "NUMT_ACTIVATION_ACTIVE_KEY_VERSION",
    ]).map((entry) => ({ name: `keyring:${entry.name}`, ...entry }))
  );

  results.push(
    ...presenceCheck(environment, [
      "NUMT_RESEND_API_KEY",
      "NUMT_AUTH_FROM_ADDRESS",
      "NUMT_INVITATION_FROM_ADDRESS",
    ]).map((entry) => ({ name: `resend:${entry.name}`, ...entry }))
  );

  results.push({
    name: "webhook-secret",
    status: present(environment.NUMT_RESEND_WEBHOOK_SECRET) ? "PASS" : "MISSING",
    detail: present(environment.NUMT_RESEND_WEBHOOK_SECRET) ? "present (value not printed)" : "not set",
  });

  return results;
}

function main() {
  const results = verifyBetaConfiguration(process.env);
  let failed = 0;
  for (const { name, status, detail } of results) {
    process.stdout.write(
      `${status}  ${name}${detail && status !== "PASS" ? `  (${detail})` : ""}\n`
    );
    if (status === "FAIL" || status === "MISSING") failed += 1;
  }

  process.stdout.write(
    `\nvercel-beta-verify: ${results.filter((r) => r.status === "PASS").length} PASS, ` +
      `${failed} FAIL/MISSING, ` +
      `${results.filter((r) => r.status === "UNVERIFIED").length} UNVERIFIED.\n`
  );
  if (failed > 0) process.exitCode = 1;
}

if (import.meta.main) {
  main();
}
