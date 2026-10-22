import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, devices } from "@playwright/test";

const expectedOrigin = "http://127.0.0.1:3417";
const baseURL = process.env.TRIALTAB_E2E_BASE_URL;
const databaseUrl = process.env.DATABASE_URL;
const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
const backend = process.env.TRIALTAB_DATABASE_BACKEND;

function requireOutsideRepository(path: string, label: string) {
  const repositoryRoot = resolve(process.cwd());
  const target = resolve(path);
  const relativePath = relative(repositoryRoot, target);
  if (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !isAbsolute(relativePath))
  ) {
    throw new Error(`Playwright rejected repository-local ${label}.`);
  }
  if (/dev\.db|\.backup\.db|dev\.backup/i.test(target)) {
    throw new Error(`Playwright rejected protected ${label}.`);
  }
}

if (baseURL !== expectedOrigin) {
  throw new Error("Playwright requires the isolated TrialTab E2E origin.");
}
if (!statePath) {
  throw new Error("Playwright requires isolated fixture state.");
}
requireOutsideRepository(statePath, "fixture state");
const state = JSON.parse(readFileSync(statePath, "utf8")) as {
  database?: { backend?: string; databaseIdentity?: string };
};
if (backend === "sqlite") {
  if (!databaseUrl?.startsWith("file:/") || state.database?.backend !== "sqlite") {
    throw new Error("Playwright requires an isolated SQLite database.");
  }
  requireOutsideRepository(fileURLToPath(databaseUrl), "database");
} else if (backend === "postgresql") {
  if (
    state.database?.backend !== "postgresql" ||
    state.database.databaseIdentity !== "trialtab_poc_schema_01" ||
    !process.env.TRIALTAB_POSTGRES_DATABASE_URL
  ) {
    throw new Error("Playwright requires an authorized PostgreSQL database.");
  }
} else {
  throw new Error("Playwright requires an explicit application database backend.");
}

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ["line"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
  ],
  outputDir: "test-results/playwright",
  use: {
    baseURL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "off",
  },
  webServer: {
    command: `${JSON.stringify(process.execPath)} node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 3417`,
    url: baseURL,
    env: {
      AI_AGENT: "",
      CODEX_CI: "",
      CODEX_SANDBOX: "",
      CODEX_THREAD_ID: "",
    },
    reuseExistingServer: false,
    timeout: 180_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
