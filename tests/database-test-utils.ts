import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

type SqliteStatement = {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
};

export type TestSqliteDatabase = {
  readonly open: boolean;
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
};

type BetterSqlite3Constructor = new (path: string) => TestSqliteDatabase;

const require = createRequire(import.meta.url);
const BetterSqlite3 = require("better-sqlite3") as BetterSqlite3Constructor;

export type DisposableTestDatabase = {
  directory: string;
  databasePath: string;
  databaseUrl: string;
  openDatabase(): TestSqliteDatabase;
  cleanup(): void;
};

function assertOutsideRepository(path: string, repositoryRoot: string) {
  const relativePath = relative(resolve(repositoryRoot), resolve(path));

  if (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !isAbsolute(relativePath))
  ) {
    throw new Error(`Refusing to use repository path for test database: ${path}`);
  }
}

export function createDisposableTestDatabase(
  prefix: string,
  repositoryRoot = process.cwd()
): DisposableTestDatabase {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const databasePath = join(directory, "test.db");
  const handles = new Set<TestSqliteDatabase>();

  assertOutsideRepository(directory, repositoryRoot);
  assertOutsideRepository(databasePath, repositoryRoot);

  const initialDatabase = new BetterSqlite3(databasePath);
  initialDatabase.close();

  return {
    directory,
    databasePath,
    databaseUrl: `file:${databasePath}`,
    openDatabase() {
      const database = new BetterSqlite3(databasePath);
      handles.add(database);
      return database;
    },
    cleanup() {
      for (const database of handles) {
        if (database.open) database.close();
      }

      rmSync(directory, { recursive: true, force: true });

      if (existsSync(directory)) {
        throw new Error(`Failed to remove temporary database directory: ${directory}`);
      }
    },
  };
}

type PrismaPackage = {
  bin?: string | Record<string, string>;
};

export function deployCommittedMigrations(
  repositoryRoot: string,
  testDatabase: DisposableTestDatabase
) {
  const prismaPackagePath = require.resolve("prisma/package.json");
  const prismaPackage = JSON.parse(
    readFileSync(prismaPackagePath, "utf8")
  ) as PrismaPackage;
  const binEntry =
    typeof prismaPackage.bin === "string"
      ? prismaPackage.bin
      : prismaPackage.bin?.prisma;

  if (!binEntry) {
    throw new Error("Installed Prisma package does not declare a prisma bin entry.");
  }

  const cliPath = resolve(dirname(prismaPackagePath), binEntry);
  const emptyEnvPath = join(testDatabase.directory, "empty.env");
  writeFileSync(emptyEnvPath, "", "utf8");

  const result = spawnSync(process.execPath, [cliPath, "migrate", "deploy"], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      DATABASE_URL: testDatabase.databaseUrl,
      DOTENV_CONFIG_PATH: emptyEnvPath,
    },
    encoding: "utf8",
    shell: false,
  });

  if (result.error || result.status !== 0) {
    throw new Error(
      [
        "Prisma migration deployment failed.",
        `status: ${String(result.status)}`,
        `signal: ${String(result.signal)}`,
        `stdout: ${result.stdout || ""}`,
        `stderr: ${result.stderr || ""}`,
        result.error ? `error: ${result.error.message}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    );
  }

  return {
    cliPath,
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}
