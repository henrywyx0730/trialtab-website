import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

import { resolvePostgresqlMigrationTarget } from "../scripts/postgresql/migration-target";

const directUrl =
  "postgresql://trialtab_staging:test-only@ep-example.us-east-2.aws.neon.tech/trialtab_staging?sslmode=require";

function readNextOutput(vercel: string | undefined) {
  const environment = { ...process.env };
  if (vercel === undefined) delete environment.VERCEL;
  else environment.VERCEL = vercel;

  return execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      `const loaded = await import("./next.config.ts?vercel-output");
       const config = loaded.default.default ?? loaded.default;
       process.stdout.write(String(config.output));`,
    ],
    { cwd: process.cwd(), encoding: "utf8", env: environment }
  ).trim();
}

function migrationEnvironment(
  overrides: Record<string, string | undefined> = {}
) {
  return {
    TRIALTAB_POSTGRES_DIRECT_URL: directUrl,
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_staging",
    TRIALTAB_POSTGRES_EXPECTED_HOST:
      "ep-example.us-east-2.aws.neon.tech",
    TRIALTAB_POSTGRES_EXPECTED_ROLE: "trialtab_staging",
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "br-staging-12345678",
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "beta",
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM:
      "staging:trialtab_staging@ep-example.us-east-2.aws.neon.tech",
    ...overrides,
  };
}

test("PostgreSQL migration targets require an exact authorized direct Neon database", () => {
  const target = resolvePostgresqlMigrationTarget(migrationEnvironment());
  assert.equal(target.environment, "staging");
  assert.equal(target.databaseName, "trialtab_staging");
  assert.equal(target.role, "trialtab_staging");
  assert.equal(target.host, "ep-example.us-east-2.aws.neon.tech");
  assert.equal(target.branchId, "br-staging-12345678");
  assert.equal(target.dataPartition, "beta");

  for (const overrides of [
    { TRIALTAB_POSTGRES_MIGRATION_CONFIRM: undefined },
    { TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_production" },
    { TRIALTAB_POSTGRES_EXPECTED_ROLE: "another_role" },
    { TRIALTAB_POSTGRES_EXPECTED_HOST: "ep-other.neon.tech" },
    { TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: "main" },
    { TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "staging" },
    { TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "official" },
    {
      TRIALTAB_POSTGRES_DIRECT_URL:
        "postgresql://trialtab_staging:test-only@ep-example-pooler.us-east-2.aws.neon.tech/trialtab_staging?sslmode=require",
    },
    {
      TRIALTAB_POSTGRES_DIRECT_URL:
        "postgresql://trialtab_staging:test-only@ep-example.us-east-2.aws.neon.tech/trialtab_poc_schema_01?sslmode=require",
      TRIALTAB_POSTGRES_EXPECTED_DATABASE: "trialtab_poc_schema_01",
      TRIALTAB_POSTGRES_MIGRATION_CONFIRM:
        "staging:trialtab_poc_schema_01@ep-example.us-east-2.aws.neon.tech",
    },
  ]) {
    assert.throws(() => resolvePostgresqlMigrationTarget(migrationEnvironment(overrides)));
  }
});

test("Vercel build configuration generates both Prisma clients without migrations", () => {
  const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));

  assert.equal(packageJson.engines.node, "24.x");
  assert.equal(lock.packages[""].engines.node, "24.x");
  assert.match(packageJson.scripts.prebuild, /prisma:generate/);
  assert.doesNotMatch(packageJson.scripts.prebuild, /migrate|db push|seed/i);
  assert.match(packageJson.scripts["prisma:generate"], /postgresql/);
  assert.match(packageJson.scripts["db:migrate:postgresql"], /migrate-deploy/);
  assert.equal(vercel.framework, "nextjs");
  assert.equal(vercel.buildCommand, "npm run build");
});

test("Vercel builds production only; previews have no database and are skipped", () => {
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
  assert.equal(typeof vercel.ignoreCommand, "string");
  // Vercel skips the build when the ignore command exits 0 and builds when it exits non-zero.
  const exitCode = (vercelEnv: string, gitRef = "") =>
    spawnSync("sh", ["-c", vercel.ignoreCommand], {
      env: {
        PATH: process.env.PATH ?? "",
        VERCEL_ENV: vercelEnv,
        VERCEL_GIT_COMMIT_REF: gitRef,
      } as unknown as NodeJS.ProcessEnv,
    }).status;
  assert.equal(exitCode("production"), 1);
  assert.equal(exitCode("", "main"), 1);
  assert.equal(exitCode("preview", "feat/something"), 0);
  assert.equal(exitCode("development", "feat/something"), 0);
  // Pull requests are checked by GitHub Actions instead, without any real database.
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(workflow, /pull_request:/);
  for (const step of ["npm ci", "npm run lint", "npm test", "npm run build"]) {
    assert.ok(workflow.includes(`run: ${step}`), step);
  }
  assert.doesNotMatch(workflow, /secrets\./);
});

test("Vercel omits standalone output while other deployments preserve it", () => {
  assert.equal(readNextOutput("1"), "undefined");
  assert.equal(readNextOutput(undefined), "standalone");
  assert.equal(readNextOutput("0"), "standalone");
});

test("PostgreSQL deployment migration is manual and environment-gated", () => {
  const workflow = readFileSync(
    ".github/workflows/postgresql-migrate.yml",
    "utf8"
  );
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /environment: \$\{\{ inputs\.environment \}\}/);
  assert.match(workflow, /TRIALTAB_POSTGRES_DIRECT_URL/);
  assert.match(workflow, /TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID/u);
  assert.match(workflow, /TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION/u);
  assert.match(workflow, /db:migrate:postgresql/);
  assert.doesNotMatch(workflow, /pull_request:|push:/);
});

test("PostgreSQL migration identity checks cast native name values to text", () => {
  const runner = readFileSync(
    "scripts/postgresql/migrate-deploy.ts",
    "utf8"
  );
  const identity = readFileSync(
    "lib/database/postgresql-database-identity.ts",
    "utf8"
  );

  assert.match(runner, /POSTGRESQL_DATABASE_IDENTITY_QUERY/u);
  assert.match(runner, /assertPostgresqlDatabaseIdentityRow/u);
  assert.match(identity, /current_database\(\)::text AS database_name/u);
  assert.match(identity, /current_user::text AS role_name/u);
  assert.match(identity, /shobj_description/u);
  assert.doesNotMatch(identity, /current_database\(\) AS database_name/u);
  assert.doesNotMatch(identity, /current_user AS role_name/u);
});

test("Vercel staging and production manifests remain isolated", () => {
  const guide = readFileSync("docs/deployment/vercel.md", "utf8");
  assert.match(guide, /GitHub -> Vercel -> Neon PostgreSQL/);
  assert.match(guide, /staging\.trialtab\.org/);
  assert.match(guide, /TRIALTAB_DEPLOYMENT_TARGET/);
  assert.match(guide, /NUMT_AUTH_TRUSTED_NETWORK_PROVIDER/);
  assert.match(guide, /x-vercel-protection-bypass/);
  assert.match(guide, /signed Resend webhook/i);
  assert.match(guide, /separate Vercel projects/i);
  assert.doesNotMatch(guide, /NUMT_AUTH_TRUSTED_PROXY_SECRET/);
});
