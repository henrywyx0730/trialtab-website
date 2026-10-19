import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "../../tests/database-test-utils";
import { seedBrowserTestDatabase } from "../../tests/e2e/support/seed";

const requiredNodeVersion = "v24.21.0";
const baseURL = "http://127.0.0.1:3417";
const csrfKey = Buffer.alloc(32, 41).toString("base64");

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

  const temporary = createDisposableTestDatabase("trialtab-e2e-");
  const statePath = resolve(temporary.directory, "browser-state.json");

  try {
    assertOutsideRepository(temporary.directory);
    assertOutsideRepository(temporary.databasePath);
    assertOutsideRepository(statePath);

    deployCommittedMigrations(process.cwd(), temporary);
    const state = await seedBrowserTestDatabase({
      databaseUrl: temporary.databaseUrl,
      baseURL,
    });
    writeFileSync(statePath, JSON.stringify(state), {
      encoding: "utf8",
      mode: 0o600,
    });
    chmodSync(statePath, 0o600);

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
          ...process.env,
          DATABASE_URL: temporary.databaseUrl,
          NODE_ENV: "development",
          NUMT_PUBLIC_APP_ORIGIN: baseURL,
          NUMT_AUTH_CSRF_HMAC_KEYS: `e2e:${csrfKey}`,
          NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION: "e2e",
          NUMT_AUTH_DEVELOPMENT_RATE_LIMIT_BYPASS: "true",
          TRIALTAB_E2E_BASE_URL: baseURL,
          TRIALTAB_E2E_STATE_PATH: statePath,
        },
        stdio: "inherit",
        shell: false,
      }
    );

    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    temporary.cleanup();
  }
}

void main();
