import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "../../tests/database-test-utils";
import {
  assertBrowserTestDatabaseReady,
  cleanupBrowserTestDatabase,
  createBrowserTestDatabaseClient,
  resolveBrowserTestDatabaseConfiguration,
  verifyAdminJudgesBrowserTestDatabase,
  verifyReadOnlyBrowserTestDatabase,
  verifyBrowserTestDatabase,
} from "../../tests/e2e/support/database";
import { resolveBrowserVerificationProfile } from "../../tests/e2e/support/verification-profile";
import {
  createBrowserTestFixtureIds,
  seedBrowserTestDatabase,
} from "../../tests/e2e/support/seed";
import type { BrowserTestState } from "../../tests/e2e/support/seed";

const requiredNodeVersion = "v24.21.0";
const baseURL = "http://127.0.0.1:3417";
const csrfKey = Buffer.alloc(32, 41).toString("base64");
const otpKey = Buffer.alloc(32, 43).toString("base64");
const activationKey = Buffer.alloc(32, 44).toString("base64");
const webhookSecret = `whsec_${Buffer.alloc(32, 42).toString("base64")}`;

function assertOutsideRepository(path: string) {
  const root = resolve(process.cwd());
  const target = resolve(path);
  const pathFromRoot = relative(root, target);
  if (
    pathFromRoot === "" ||
    (!pathFromRoot.startsWith("..") && !pathFromRoot.startsWith("/"))
  ) {
    throw new Error(`E2E isolation rejected repository path: ${target}`);
  }
  if (/dev\.db|\.backup\.db|dev\.backup/i.test(target)) {
    throw new Error(`E2E isolation rejected protected database path: ${target}`);
  }
}

async function main() {
  if (process.version !== requiredNodeVersion) {
    throw new Error(
      `TrialTab E2E requires Node ${requiredNodeVersion}; received ${process.version}.`
    );
  }

  const verificationProfile = resolveBrowserVerificationProfile(
    process.argv.slice(2),
    process.env
  );

  const temporary = createDisposableTestDatabase("trialtab-e2e-");
  const statePath = resolve(temporary.directory, "browser-state.json");
  const emailSinkPath = resolve(temporary.directory, "email-messages.jsonl");
  let database: ReturnType<typeof createBrowserTestDatabaseClient> | undefined;
  let state: BrowserTestState | undefined;
  let cleanupScope:
    | Pick<BrowserTestState, "database" | "fixtureId" | "fixtureIds">
    | undefined;
  let configuration:
    | ReturnType<typeof resolveBrowserTestDatabaseConfiguration>
    | undefined;
  let verificationPassed = false;

  try {
    assertOutsideRepository(temporary.directory);
    assertOutsideRepository(temporary.databasePath);
    assertOutsideRepository(statePath);
    assertOutsideRepository(emailSinkPath);

    const selectedBackend = process.env.TRIALTAB_E2E_DATABASE_BACKEND?.trim();
    if (!selectedBackend || selectedBackend === "sqlite") {
      deployCommittedMigrations(process.cwd(), temporary);
    }
    configuration = resolveBrowserTestDatabaseConfiguration({
      ...process.env,
      DATABASE_URL:
        !selectedBackend || selectedBackend === "sqlite"
          ? temporary.databaseUrl
          : process.env.DATABASE_URL,
    });
    database = createBrowserTestDatabaseClient(configuration);
    await assertBrowserTestDatabaseReady({ configuration, database });

    const fixtureId = `e2e-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
    cleanupScope = {
      database: {
        backend: configuration.backend,
        databaseIdentity: configuration.databaseIdentity,
        ...(configuration.postgresqlTarget
          ? {
              branchId: configuration.postgresqlTarget.branchId,
              dataPartition: configuration.postgresqlTarget.dataPartition,
              role: configuration.postgresqlTarget.role,
            }
          : {}),
      },
      fixtureId,
      fixtureIds: createBrowserTestFixtureIds(fixtureId),
    };
    state = await seedBrowserTestDatabase({
      database,
      backend: configuration.backend,
      databaseIdentity: configuration.databaseIdentity,
      databaseMetadata: configuration.postgresqlTarget
        ? {
            branchId: configuration.postgresqlTarget.branchId,
            dataPartition: configuration.postgresqlTarget.dataPartition,
            role: configuration.postgresqlTarget.role,
          }
        : undefined,
      fixtureId,
      baseURL,
    });
    writeFileSync(statePath, JSON.stringify(state), {
      encoding: "utf8",
      mode: 0o600,
    });
    chmodSync(statePath, 0o600);
    writeFileSync(emailSinkPath, "", { encoding: "utf8", mode: 0o600 });
    chmodSync(emailSinkPath, 0o600);

    const safeParentEnvironment = { ...process.env };
    for (const name of Object.keys(safeParentEnvironment)) {
      if (
        name.startsWith("NEON_POC_") ||
        name.startsWith("TRIALTAB_CONCURRENCY_") ||
        name === "DATABASE_URL" ||
        name === "TRIALTAB_POSTGRES_DATABASE_URL" ||
        name === "TRIALTAB_E2E_EMAIL_SINK_PATH" ||
        name === "TRIALTAB_APPLICATION_MODE" ||
        name === "TRIALTAB_DATA_PARTITION" ||
        name === "NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE" ||
        name === "NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN" ||
        name === "NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN" ||
        name === "NUMT_PUBLIC_APP_ORIGIN" ||
        name === "VERCEL" ||
        name === "VERCEL_ENV" ||
        name === "TRIALTAB_DEPLOYMENT_TARGET"
      ) {
        delete safeParentEnvironment[name];
      }
    }

    const result = spawnSync(
      process.execPath,
      [
        resolve("node_modules/@playwright/test/cli.js"),
        "test",
        ...process.argv.slice(2),
      ],
      {
        cwd: process.cwd(),
        env: {
          ...safeParentEnvironment,
          ...configuration.applicationEnvironment,
          NODE_ENV: "development",
          NUMT_PUBLIC_APP_ORIGIN: baseURL,
          NUMT_AUTH_CSRF_HMAC_KEYS: `e2e:${csrfKey}`,
          NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION: "e2e",
          NUMT_AUTH_OTP_HMAC_KEYS: `e2e:${otpKey}`,
          NUMT_AUTH_OTP_ACTIVE_KEY_VERSION: "e2e",
          NUMT_ACTIVATION_ENCRYPTION_KEYS: `e2e:${activationKey}`,
          NUMT_ACTIVATION_ACTIVE_KEY_VERSION: "e2e",
          NUMT_AUTH_DEVELOPMENT_RATE_LIMIT_BYPASS: "true",
          NUMT_RESEND_WEBHOOK_SECRET: webhookSecret,
          TRIALTAB_E2E_BASE_URL: baseURL,
          TRIALTAB_E2E_STATE_PATH: statePath,
          ...(configuration.applicationEnvironment.TRIALTAB_APPLICATION_MODE ===
          "beta"
            ? { TRIALTAB_E2E_EMAIL_SINK_PATH: emailSinkPath }
            : {}),
          ...(configuration.postgresqlTarget
            ? {
                TRIALTAB_E2E_EXPECTED_DATABASE:
                  configuration.postgresqlTarget.databaseName,
                TRIALTAB_E2E_EXPECTED_ROLE:
                  configuration.postgresqlTarget.role,
                TRIALTAB_E2E_EXPECTED_BRANCH_ID:
                  configuration.postgresqlTarget.branchId,
                TRIALTAB_E2E_EXPECTED_DATA_PARTITION:
                  configuration.postgresqlTarget.dataPartition,
              }
            : {}),
        },
        stdio: "inherit",
        shell: false,
      }
    );

    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    if (result.status === 0) {
      if (verificationProfile === "read-only") {
        await verifyReadOnlyBrowserTestDatabase({ database, state });
      } else if (verificationProfile === "admin-judges") {
        await verifyAdminJudgesBrowserTestDatabase({ database, state });
      } else {
        await verifyBrowserTestDatabase({ database, state });
      }
      verificationPassed = true;
    }
  } finally {
    if (
      database &&
      cleanupScope &&
      configuration &&
      (configuration.backend === "sqlite" || verificationPassed)
    ) {
      await cleanupBrowserTestDatabase({
        configuration,
        database,
        state: cleanupScope,
      });
    } else if (configuration?.backend === "postgresql" && cleanupScope) {
      process.stderr.write(
        `PostgreSQL E2E evidence preserved for fixture ${cleanupScope.fixtureId}; exact-ID cleanup was not attempted after failure.\n`
      );
    }
    await database?.$disconnect();
    temporary.cleanup();
  }
}

void main();
