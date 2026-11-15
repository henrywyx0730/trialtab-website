// Operator-only Judge availability tool. Deliberately does not load .env: the
// operator supplies the exact runtime-role target and confirmation. Default
// mode is a dry run. See docs/operations/judge-availability.md.
import { lstat, readFile } from "node:fs/promises";
import process from "node:process";

import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import { createJudgeAvailabilityApplyService, JUDGE_AVAILABILITY_SOURCE_MAX_BYTES } from "../lib/judges/judge-availability-apply";
import {
  JUDGE_AVAILABILITY_USAGE,
  JudgeAvailabilityCliError,
  parseJudgeAvailabilityCliArguments,
  runJudgeAvailabilityCli,
} from "../lib/judges/judge-availability-cli";
import {
  JudgeAvailabilityDatabaseConfigurationError,
  resolveJudgeAvailabilityDatabaseConfiguration,
  verifyJudgeAvailabilityDatabase,
} from "./judge-availability-database";

// Regular files only (no symlinks, devices or directories), size-bounded.
async function readSourceFile(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > JUDGE_AVAILABILITY_SOURCE_MAX_BYTES) {
    throw new Error("SOURCE_FILE_UNREADABLE");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
}

async function main() {
  const args = parseJudgeAvailabilityCliArguments(process.argv.slice(2));
  const sourceText = await readSourceFile(args.source);
  const configuration = resolveJudgeAvailabilityDatabaseConfiguration(process.env, {
    environment: args.environment,
    tournamentId: args.tournamentId,
  });
  const database = createApplicationPrismaClient(process.env);
  try {
    await verifyJudgeAvailabilityDatabase(
      database,
      configuration,
      args.mode === "apply" ? "write" : "read"
    );
    process.stdout.write(`Environment: ${args.environment}\n`);
    process.stdout.write(`Data partition: ${configuration.dataPartition}\n`);
    process.stdout.write(`Neon branch: ${configuration.branchId}\n`);
    process.stdout.write(`Database: ${configuration.databaseName}\n`);
    process.stdout.write(`Role: ${configuration.role}\n`);
    process.stdout.write(`Direct host: ${configuration.host}\n`);
    const completed = await runJudgeAvailabilityCli({
      args,
      service: createJudgeAvailabilityApplyService({ database, backend: "postgresql" }),
      sourceText,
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
    error instanceof JudgeAvailabilityCliError
      ? JUDGE_AVAILABILITY_USAGE
      : error instanceof JudgeAvailabilityDatabaseConfigurationError
        ? "TARGET_CONFIGURATION_INVALID"
        : error instanceof Error && error.message === "SOURCE_FILE_UNREADABLE"
          ? "SOURCE_FILE_UNREADABLE"
          : "JUDGE_AVAILABILITY_FAILED";
  process.stderr.write(
    `Judge availability stopped: ${reason}. No data was written unless "Result: APPLIED" was printed.\n`
  );
  process.exitCode = 1;
});
