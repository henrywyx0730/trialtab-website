import {
  BetaTestTournamentProvisioningError,
  type BetaTestTournament,
} from "./beta-test-tournament-provisioning";

export const BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION =
  "CREATE_BETA_TEST_TOURNAMENT";

export type BetaTestTournamentCliStageErrorCode =
  | "BETA_TEST_TOURNAMENT_TARGET_CONFIGURATION_FAILED"
  | "BETA_TEST_TOURNAMENT_DATABASE_CLIENT_FAILED"
  | "BETA_TEST_TOURNAMENT_DATABASE_VERIFICATION_FAILED"
  | "BETA_TEST_TOURNAMENT_OPERATION_FAILED";

export class BetaTestTournamentCliStageError extends Error {
  constructor(readonly code: BetaTestTournamentCliStageErrorCode) {
    super(code);
    this.name = "BetaTestTournamentCliStageError";
  }
}

export class BetaTestTournamentCliError extends Error {
  constructor() {
    super(
      `Usage: beta-test-tournament <preflight|create --confirm ${BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION}>`
    );
    this.name = "BetaTestTournamentCliError";
  }
}

export function parseBetaTestTournamentCliArguments(
  argv: readonly string[]
): Readonly<{ command: "preflight" | "create" }> {
  if (argv.length === 1 && argv[0] === "preflight") {
    return { command: "preflight" };
  }
  if (
    argv.length === 3 &&
    argv[0] === "create" &&
    argv[1] === "--confirm" &&
    argv[2] === BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION
  ) {
    return { command: "create" };
  }
  throw new BetaTestTournamentCliError();
}

type Operations = Readonly<{
  preflight(): Promise<
    | Readonly<{
        kind: "ELIGIBLE";
        tournament: BetaTestTournament;
        existingTournamentCount: number;
      }>
    | Readonly<{ kind: "ALREADY_PROVISIONED"; tournament: BetaTestTournament }>
  >;
  create(): Promise<
    | Readonly<{ kind: "CREATED"; tournament: BetaTestTournament }>
    | Readonly<{ kind: "ALREADY_PROVISIONED"; tournament: BetaTestTournament }>
  >;
}>;

function writeTournament(
  writeOutput: (line: string) => void,
  tournament: BetaTestTournament
) {
  writeOutput(`Tournament ID: ${tournament.id}`);
  writeOutput(`Name: ${tournament.name}`);
  writeOutput(`Rounds: ${tournament.rounds}`);
  writeOutput(`Format: ${tournament.format}`);
  writeOutput(`Ranking formula: ${tournament.rankingFormulaVersion}`);
}

export async function runBetaTestTournamentCli(options: {
  argv: readonly string[];
  operations: Operations;
  writeOutput(line: string): void;
}) {
  const parsed = parseBetaTestTournamentCliArguments(options.argv);
  const result =
    parsed.command === "preflight"
      ? await options.operations.preflight()
      : await options.operations.create();

  if (result.kind === "ALREADY_PROVISIONED") {
    options.writeOutput("Beta test Tournament already exists.");
    writeTournament(options.writeOutput, result.tournament);
    options.writeOutput("No data was written.");
    return;
  }
  if (result.kind === "CREATED") {
    options.writeOutput("Beta test Tournament created.");
    writeTournament(options.writeOutput, result.tournament);
    options.writeOutput(
      "No Judges, teams, participants, or administrator grants were created."
    );
    return;
  }
  options.writeOutput("Beta test-Tournament preflight passed.");
  writeTournament(options.writeOutput, result.tournament);
  options.writeOutput(`Existing Tournaments: ${result.existingTournamentCount}`);
  options.writeOutput("No data was written.");
  options.writeOutput(
    `A separate create invocation with --confirm ${BETA_TEST_TOURNAMENT_WRITE_CONFIRMATION} is required to write.`
  );
}

export async function runBetaTestTournamentCliStage<T>(
  code: BetaTestTournamentCliStageErrorCode,
  operation: () => T | Promise<T>,
  options: Readonly<{ preserveExpected?: boolean }> = {}
) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof BetaTestTournamentCliStageError) throw error;
    if (
      options.preserveExpected &&
      (error instanceof BetaTestTournamentCliError ||
        error instanceof BetaTestTournamentProvisioningError)
    ) {
      throw error;
    }
    throw new BetaTestTournamentCliStageError(code);
  }
}

export function boundedBetaTestTournamentCliFailure(error: unknown) {
  if (error instanceof BetaTestTournamentCliError) return error.message;
  if (error instanceof BetaTestTournamentProvisioningError) return error.code;
  if (error instanceof BetaTestTournamentCliStageError) return error.code;
  return "BETA_TEST_TOURNAMENT_PROVISIONING_FAILED";
}
