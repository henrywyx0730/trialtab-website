import "dotenv/config";

import process from "node:process";

import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import {
  AdminBootstrapCliError,
  runAdminBootstrapCli,
} from "../lib/identity/admin-bootstrap-cli";
import {
  resolveAdminBootstrapDatabaseConfiguration,
  verifyAdminBootstrapDatabaseIdentity,
} from "./admin-bootstrap-database";

const BOUNDED_SERVICE_CODES = new Set([
  "INVALID_EMAIL",
  "TOURNAMENT_NOT_FOUND",
  "BOOTSTRAP_UNAVAILABLE",
  "ACTIVE_BOOTSTRAP_GRANT_EXISTS",
  "CONCURRENT_BOOTSTRAP_CONFLICT",
  "CONFIGURATION_ERROR",
  "STORE_FAILED",
]);

function boundedFailure(error: unknown) {
  if (error instanceof AdminBootstrapCliError) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    BOUNDED_SERVICE_CODES.has(String(error.code))
  ) {
    return String(error.code);
  }
  return "ADMIN_BOOTSTRAP_FAILED";
}

async function main() {
  const configuration = resolveAdminBootstrapDatabaseConfiguration(process.env);
  const prisma = createApplicationPrismaClient(process.env);
  try {
    await verifyAdminBootstrapDatabaseIdentity(prisma, configuration);
    const { createAdminBootstrapGrantService } = await import(
      "../lib/identity/admin-bootstrap-lifecycle"
    );
    const grants = createAdminBootstrapGrantService({ database: prisma });
    await runAdminBootstrapCli({
      argv: process.argv.slice(2),
      createGrant: (input) => grants.create(input),
      writeOutput(line) {
        process.stdout.write(`${line}\n`);
      },
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${boundedFailure(error)}\n`);
  process.exitCode = 1;
});
