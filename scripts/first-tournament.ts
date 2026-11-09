import "dotenv/config";

import process from "node:process";

import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import {
  boundedFirstTournamentCliFailure,
  parseFirstTournamentCliArguments,
  runFirstTournamentCli,
  runFirstTournamentCliStage,
} from "../lib/tournaments/first-tournament-cli";
import { createFirstTournamentProvisioningService } from "../lib/tournaments/first-tournament-provisioning";
import {
  resolveFirstTournamentDatabaseConfiguration,
  verifyFirstTournamentDatabase,
} from "./first-tournament-database";

async function main() {
  const parsed = parseFirstTournamentCliArguments(process.argv.slice(2));
  const configuration = await runFirstTournamentCliStage(
    "FIRST_TOURNAMENT_TARGET_CONFIGURATION_FAILED",
    () =>
      resolveFirstTournamentDatabaseConfiguration(process.env, {
        tournamentId: parsed.input.id,
      })
  );
  const database = await runFirstTournamentCliStage(
    "FIRST_TOURNAMENT_DATABASE_CLIENT_FAILED",
    () => createApplicationPrismaClient(process.env)
  );
  let operationFailed = false;
  try {
    await runFirstTournamentCliStage(
      "FIRST_TOURNAMENT_DATABASE_IDENTITY_FAILED",
      () => verifyFirstTournamentDatabase(database, configuration)
    );
    await runFirstTournamentCliStage(
      "FIRST_TOURNAMENT_OPERATION_FAILED",
      async () => {
        process.stdout.write(
          `Target context: ${configuration.environment === "production" ? "official" : "staging"}\n`
        );
        process.stdout.write(`Environment: ${configuration.environment}\n`);
        process.stdout.write(`Data partition: ${configuration.dataPartition}\n`);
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
      },
      { preserveExpected: true }
    );
  } catch (error) {
    operationFailed = true;
    throw error;
  } finally {
    if (operationFailed) {
      try {
        await database.$disconnect();
      } catch {}
    } else {
      await runFirstTournamentCliStage(
        "FIRST_TOURNAMENT_DATABASE_DISCONNECT_FAILED",
        () => database.$disconnect()
      );
    }
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${boundedFirstTournamentCliFailure(error)}\n`);
  process.exitCode = 1;
});
