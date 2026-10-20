import { createRequire } from "node:module";
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const APPLICATION_ROOT = "/app";
const EXPECTED_NODE_VERSION = "24.21.0";
const EXPECTED_LITESTREAM_VERSION = "0.5.17";
const EXPECTED_MIGRATION_COUNT = 20;

function requireFile(path, description) {
  const absolutePath = resolve(APPLICATION_ROOT, path);
  if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
    throw new Error(`Missing ${description}.`);
  }
  return absolutePath;
}

function requireDirectory(path, description) {
  const absolutePath = resolve(APPLICATION_ROOT, path);
  if (!existsSync(absolutePath) || !statSync(absolutePath).isDirectory()) {
    throw new Error(`Missing ${description}.`);
  }
  return absolutePath;
}

function validatePlatform() {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Container validation requires Linux amd64.");
  }
  if (process.versions.node !== EXPECTED_NODE_VERSION) {
    throw new Error("Unexpected Node.js runtime version.");
  }
  if (typeof process.getuid !== "function" || process.getuid() !== 1000) {
    throw new Error("Offline validation must run as the application user.");
  }
}

function validateFiles() {
  requireFile("server.js", "Next.js standalone server");
  const staticDirectory = requireDirectory(
    ".next/static",
    "Next.js static artifacts"
  );
  if (readdirSync(staticDirectory).length === 0) {
    throw new Error("Next.js static artifacts are empty.");
  }

  requireFile(
    "public/branding/trialtab-lockup-horizontal-transparent.png",
    "public TrialTab branding"
  );
  requireFile("app/generated/prisma/client.ts", "generated Prisma Client");
  requireFile("prisma/schema.prisma", "Prisma schema");
  requireFile("prisma.config.ts", "Prisma configuration");
  requireFile("prisma/migrations/migration_lock.toml", "migration lock file");
  requireFile("scripts/deployment/start.mjs", "deployment entrypoint");
  requireFile(
    "scripts/deployment/database-startup.mjs",
    "database startup implementation"
  );
  requireFile(
    "scripts/deployment/litestream-supervisor.mjs",
    "Litestream supervisor"
  );
  requireFile(
    "lib/deployment/database-config.mjs",
    "deployment database configuration"
  );
  requireFile("/etc/litestream.yml", "Litestream configuration");

  const migrationsDirectory = requireDirectory(
    "prisma/migrations",
    "Prisma migrations"
  );
  const migrations = readdirSync(migrationsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (migrations.length !== EXPECTED_MIGRATION_COUNT) {
    throw new Error("Unexpected Prisma migration count.");
  }
  for (const migration of migrations) {
    requireFile(
      `prisma/migrations/${migration}/migration.sql`,
      "Prisma migration SQL"
    );
  }
}

function validateLitestream() {
  const binaryPath = "/usr/local/bin/litestream";
  accessSync(binaryPath, constants.X_OK);
  const result = spawnSync(binaryPath, ["version"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0 || !output.includes(EXPECTED_LITESTREAM_VERSION)) {
    throw new Error("Unexpected Litestream binary version.");
  }
}

function validateNativeRuntime() {
  const require = createRequire(import.meta.url);
  const BetterSqlite3 = require("better-sqlite3");
  const adapter = require("@prisma/adapter-better-sqlite3");
  require.resolve("@prisma/client");
  require.resolve("prisma/build/index.js");

  if (typeof adapter.PrismaBetterSqlite3 !== "function") {
    throw new Error("Prisma SQLite adapter is unavailable.");
  }

  const database = new BetterSqlite3(":memory:");
  try {
    const result = database.prepare("SELECT 1 AS value").get();
    if (result?.value !== 1) {
      throw new Error("SQLite native runtime check failed.");
    }
  } finally {
    database.close();
  }
}

function validateConfiguration() {
  const configuration = readFileSync("/etc/litestream.yml", "utf8");
  if (
    !configuration.includes("TRIALTAB_LITESTREAM_R2_BUCKET") ||
    !configuration.includes("TRIALTAB_LITESTREAM_R2_PREFIX")
  ) {
    throw new Error("Litestream configuration is incomplete.");
  }
}

try {
  validatePlatform();
  validateFiles();
  validateLitestream();
  validateNativeRuntime();
  validateConfiguration();
  console.log(
    JSON.stringify({
      ok: true,
      platform: "linux/amd64",
      node: EXPECTED_NODE_VERSION,
      litestream: EXPECTED_LITESTREAM_VERSION,
      migrations: EXPECTED_MIGRATION_COUNT,
    })
  );
} catch {
  console.error("TrialTab container artifact validation failed.");
  process.exitCode = 1;
}
