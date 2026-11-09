// Operator-only NUMT Fall importer (B.9.3). Deliberately does not load .env:
// the operator supplies the exact runtime-role target and confirmation.
// Default mode is a dry run. See docs/operations/numt-fall-import.md.
import { lstat, readFile } from "node:fs/promises";
import process from "node:process";

import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import { createNumtImportService } from "../lib/tournaments/numt-import";
import {
  NUMT_IMPORT_USAGE,
  NumtImportCliError,
  parseNumtImportCliArguments,
  runNumtImportCli,
} from "../lib/tournaments/numt-import-cli";
import { NUMT_IMPORT_LIMITS } from "../lib/tournaments/numt-import-source";
import {
  NumtImportDatabaseConfigurationError,
  resolveNumtImportDatabaseConfiguration,
  verifyNumtImportDatabase,
} from "./numt-import-database";

// Regular files only (no symlinks, devices or directories), size-bounded.
async function readSourceFile(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > NUMT_IMPORT_LIMITS.maxFileBytes) {
    throw new Error("SOURCE_FILE_UNREADABLE");
  }
  return new Uint8Array(await readFile(path));
}

async function main() {
  const args = parseNumtImportCliArguments(process.argv.slice(2));
  const configuration = resolveNumtImportDatabaseConfiguration(process.env, {
    environment: args.environment,
    tournamentId: args.expectation.tournamentId,
  });
  const database = createApplicationPrismaClient(process.env);
  try {
    await verifyNumtImportDatabase(database, configuration);
    process.stdout.write(`Environment: ${args.environment}\n`);
    process.stdout.write(`Data partition: ${configuration.dataPartition}\n`);
    process.stdout.write(`Neon branch: ${configuration.branchId}\n`);
    process.stdout.write(`Database: ${configuration.databaseName}\n`);
    process.stdout.write(`Role: ${configuration.role}\n`);
    process.stdout.write(`Direct host: ${configuration.host}\n`);
    const completed = await runNumtImportCli({
      args,
      service: createNumtImportService({ database, backend: "postgresql" }),
      readFile: readSourceFile,
      writeOutput: (line) => process.stdout.write(`${line}\n`),
    });
    if (!completed) process.exitCode = 1;
  } finally {
    await database.$disconnect().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  // Bounded: never echo values, rows, URLs or driver messages.
  const reason =
    error instanceof NumtImportCliError
      ? NUMT_IMPORT_USAGE
      : error instanceof NumtImportDatabaseConfigurationError
        ? "TARGET_CONFIGURATION_INVALID"
        : error instanceof Error && error.message === "SOURCE_FILE_UNREADABLE"
          ? "SOURCE_FILE_UNREADABLE"
          : "IMPORT_FAILED";
  process.stderr.write(`NUMT import stopped: ${reason}. No data was written unless "Result: APPLIED" was printed.\n`);
  process.exitCode = 1;
});
