import {
  FIRST_TOURNAMENT_ID_PATTERN,
  FirstTournamentProvisioningError,
  type FirstTournamentInput,
} from "./first-tournament-provisioning";

const WRITE_CONFIRMATION = "CREATE_FIRST_TOURNAMENT";
const MAX_POSTGRESQL_INTEGER = 2_147_483_647;

export type FirstTournamentCliStageErrorCode =
  | "FIRST_TOURNAMENT_TARGET_CONFIGURATION_FAILED"
  | "FIRST_TOURNAMENT_DATABASE_CLIENT_FAILED"
  | "FIRST_TOURNAMENT_DATABASE_IDENTITY_FAILED"
  | "FIRST_TOURNAMENT_OPERATION_FAILED"
  | "FIRST_TOURNAMENT_DATABASE_DISCONNECT_FAILED";

export class FirstTournamentCliStageError extends Error {
  constructor(readonly code: FirstTournamentCliStageErrorCode) {
    super(code);
    this.name = "FirstTournamentCliStageError";
  }
}

export class FirstTournamentCliError extends Error {
  constructor() {
    super(
      "Usage: first-tournament <preflight|create> [--tournament-id <id>] --name <name> --rounds <count> --format <4v4|6v6> --ranking-formula opponent_adjusted_v2 [--confirm CREATE_FIRST_TOURNAMENT]"
    );
    this.name = "FirstTournamentCliError";
  }
}

type ParsedArguments = Readonly<{
  command: "preflight" | "create";
  input: FirstTournamentInput;
}>;

function invalidArguments(): never {
  throw new FirstTournamentCliError();
}

export function parseFirstTournamentCliArguments(
  argv: readonly string[]
): ParsedArguments {
  const command = argv[0];
  if (command !== "preflight" && command !== "create") invalidArguments();

  const allowed = new Set([
    "--tournament-id",
    "--name",
    "--rounds",
    "--format",
    "--ranking-formula",
    "--confirm",
  ]);
  const values = new Map<string, string>();
  for (let index = 1; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (
      !allowed.has(flag) ||
      values.has(flag) ||
      typeof value !== "string" ||
      !value ||
      value.startsWith("--")
    ) {
      invalidArguments();
    }
    values.set(flag, value);
  }

  // --tournament-id is optional (required by the Official target guard).
  const idFlags = values.has("--tournament-id") ? 1 : 0;
  const expectedLength = (command === "create" ? 11 : 9) + idFlags * 2;
  const expectedValueCount = (command === "create" ? 5 : 4) + idFlags;
  if (argv.length !== expectedLength || values.size !== expectedValueCount) {
    invalidArguments();
  }
  if (
    command === "preflight"
      ? values.has("--confirm")
      : values.get("--confirm") !== WRITE_CONFIRMATION
  ) {
    invalidArguments();
  }

  const name = values.get("--name");
  const roundsText = values.get("--rounds");
  const format = values.get("--format");
  const rankingFormulaVersion = values.get("--ranking-formula");
  if (
    !name ||
    name !== name.trim() ||
    /[\u0000-\u001F\u007F]/.test(name) ||
    !roundsText ||
    !/^[1-9][0-9]*$/.test(roundsText) ||
    !["4v4", "6v6"].includes(format ?? "") ||
    rankingFormulaVersion !== "opponent_adjusted_v2"
  ) {
    invalidArguments();
  }
  const rounds = Number(roundsText);
  if (!Number.isSafeInteger(rounds) || rounds > MAX_POSTGRESQL_INTEGER) {
    invalidArguments();
  }
  const tournamentId = values.get("--tournament-id");
  if (tournamentId !== undefined && !FIRST_TOURNAMENT_ID_PATTERN.test(tournamentId)) {
    invalidArguments();
  }

  return {
    command,
    input: {
      ...(tournamentId !== undefined ? { id: tournamentId } : {}),
      name,
      rounds,
      format: format as FirstTournamentInput["format"],
      rankingFormulaVersion:
        rankingFormulaVersion as FirstTournamentInput["rankingFormulaVersion"],
    },
  };
}

type Operations = Readonly<{
  preflight(input: FirstTournamentInput): Promise<{
    kind: "ELIGIBLE";
    input: FirstTournamentInput;
  }>;
  create(input: FirstTournamentInput): Promise<{
    id: string;
    name: string;
    rounds: number;
    format: string;
    rankingFormulaVersion: string;
    alreadyProvisioned?: boolean;
  }>;
}>;

function writePlan(
  writeOutput: (line: string) => void,
  input: FirstTournamentInput
) {
  if (input.id !== undefined) writeOutput(`Requested Tournament ID: ${input.id}`);
  writeOutput(`Name: ${input.name}`);
  writeOutput(`Rounds: ${input.rounds}`);
  writeOutput(`Format: ${input.format}`);
  writeOutput(`Ranking formula: ${input.rankingFormulaVersion}`);
}

export async function runFirstTournamentCli(options: {
  argv: readonly string[];
  operations: Operations;
  writeOutput(line: string): void;
}) {
  const parsed = parseFirstTournamentCliArguments(options.argv);
  if (parsed.command === "preflight") {
    const result = await options.operations.preflight(parsed.input);
    options.writeOutput("First-Tournament preflight passed.");
    writePlan(options.writeOutput, result.input);
    options.writeOutput("No data was written.");
    options.writeOutput(
      `A separate create invocation with --confirm ${WRITE_CONFIRMATION} is required to write.`
    );
    return;
  }

  const created = await options.operations.create(parsed.input);
  options.writeOutput(
    created.alreadyProvisioned
      ? "First Tournament already provisioned with this exact ID and configuration. No data was written."
      : "First Tournament created."
  );
  options.writeOutput(`Tournament ID: ${created.id}`);
  writePlan(options.writeOutput, parsed.input);
}

export async function runFirstTournamentCliStage<T>(
  code: FirstTournamentCliStageErrorCode,
  operation: () => T | Promise<T>,
  options: Readonly<{ preserveExpected?: boolean }> = {}
) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof FirstTournamentCliStageError) throw error;
    if (
      options.preserveExpected &&
      (error instanceof FirstTournamentCliError ||
        error instanceof FirstTournamentProvisioningError)
    ) {
      throw error;
    }
    throw new FirstTournamentCliStageError(code);
  }
}

export function boundedFirstTournamentCliFailure(error: unknown) {
  if (error instanceof FirstTournamentCliError) return error.message;
  if (error instanceof FirstTournamentProvisioningError) return error.code;
  if (error instanceof FirstTournamentCliStageError) return error.code;
  return "FIRST_TOURNAMENT_PROVISIONING_FAILED";
}
