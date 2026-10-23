import "dotenv/config";

import process from "node:process";

import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import {
  boundedFirstTournamentCliFailure,
  parseFirstTournamentCliArguments,
  runFirstTournamentCli,
} from "../lib/tournaments/first-tournament-cli";
import { createFirstTournamentProvisioningService } from "../lib/tournaments/first-tournament-provisioning";
import { verifyAdminBootstrapDatabaseIdentity } from "./admin-bootstrap-database";
import { resolveFirstTournamentDatabaseConfiguration } from "./first-tournament-database";

async function main() {
  parseFirstTournamentCliArguments(process.argv.slice(2));
  const configuration = resolveFirstTournamentDatabaseConfiguration(process.env);
  const database = createApplicationPrismaClient(process.env);
  try {
    await verifyAdminBootstrapDatabaseIdentity(database, configuration);
    process.stdout.write(`Environment: ${configuration.environment}\n`);
    process.stdout.write(`Expected Neon branch: ${configuration.branch}\n`);
    process.stdout.write(`Database: ${configuration.databaseName}\n`);
    process.stdout.write(`Role: ${configuration.role}\n`);
    process.stdout.write(`Direct host: ${configuration.host}\n`);
    const service = createFirstTournamentProvisioningService({
      database,
      backend: "postgresql",
    });
    await runFirstTournamentCli({
      argv: process.argv.slice(2),
      operations: service,
      writeOutput(line) {
        process.stdout.write(`${line}\n`);
      },
    });
  } finally {
    await database.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${boundedFirstTournamentCliFailure(error)}\n`);
  process.exitCode = 1;
});
