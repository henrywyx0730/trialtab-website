// Operator-only: adds the single isolated acceptance-test Tournament to the
// Persistent Beta database. Deliberately does not load .env; the operator
// supplies the pinned runtime-role target explicitly.
import process from "node:process";

import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import {
  boundedBetaTestTournamentCliFailure,
  parseBetaTestTournamentCliArguments,
  runBetaTestTournamentCli,
  runBetaTestTournamentCliStage,
} from "../lib/tournaments/beta-test-tournament-cli";
import { createBetaTestTournamentProvisioningService } from "../lib/tournaments/beta-test-tournament-provisioning";
import {
  resolveBetaTestTournamentDatabaseConfiguration,
  verifyBetaTestTournamentDatabase,
} from "./beta-test-tournament-database";

async function main() {
  parseBetaTestTournamentCliArguments(process.argv.slice(2));
  const configuration = await runBetaTestTournamentCliStage(
    "BETA_TEST_TOURNAMENT_TARGET_CONFIGURATION_FAILED",
    () => resolveBetaTestTournamentDatabaseConfiguration(process.env)
  );
  const database = await runBetaTestTournamentCliStage(
    "BETA_TEST_TOURNAMENT_DATABASE_CLIENT_FAILED",
    () => createApplicationPrismaClient(process.env)
  );
  try {
    await runBetaTestTournamentCliStage(
      "BETA_TEST_TOURNAMENT_DATABASE_VERIFICATION_FAILED",
      () => verifyBetaTestTournamentDatabase(database, configuration)
    );
    process.stdout.write(`Environment: ${configuration.environment}\n`);
    process.stdout.write(`Data partition: ${configuration.dataPartition}\n`);
    process.stdout.write(`Neon branch: ${configuration.branchId}\n`);
    process.stdout.write(`Database: ${configuration.databaseName}\n`);
    process.stdout.write(`Role: ${configuration.role}\n`);
    process.stdout.write(`Direct host: ${configuration.host}\n`);
    await runBetaTestTournamentCliStage(
      "BETA_TEST_TOURNAMENT_OPERATION_FAILED",
      () =>
        runBetaTestTournamentCli({
          argv: process.argv.slice(2),
          operations: createBetaTestTournamentProvisioningService({
            database,
            backend: "postgresql",
          }),
          writeOutput(line) {
            process.stdout.write(`${line}\n`);
          },
        }),
      { preserveExpected: true }
    );
  } finally {
    await database.$disconnect().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Beta test-Tournament provisioning failed: ${boundedBetaTestTournamentCliFailure(error)}\n`
  );
  process.exitCode = 1;
});
