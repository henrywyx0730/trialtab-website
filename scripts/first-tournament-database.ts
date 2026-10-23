import {
  AdminBootstrapDatabaseConfigurationError,
  resolveAdminBootstrapDatabaseConfiguration,
} from "./admin-bootstrap-database";

const EXPECTED_STAGING_BRANCH = "main";
const CONFIGURATION_ERROR =
  "First-Tournament database configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export class FirstTournamentDatabaseConfigurationError extends Error {
  readonly code = "CONFIGURATION_ERROR" as const;

  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "FirstTournamentDatabaseConfigurationError";
  }
}

function configurationError(): never {
  throw new FirstTournamentDatabaseConfigurationError();
}

function required(environment: Environment, name: string) {
  const value = environment[name];
  if (!value || value !== value.trim()) configurationError();
  return value;
}

export function resolveFirstTournamentDatabaseConfiguration(
  environment: Environment
) {
  try {
    const database = resolveAdminBootstrapDatabaseConfiguration(environment);
    if (
      database.backend !== "postgresql" ||
      database.environment !== "staging"
    ) {
      configurationError();
    }
    const branch = required(
      environment,
      "TRIALTAB_POSTGRES_EXPECTED_BRANCH"
    );
    const confirmation = required(
      environment,
      "TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM"
    );
    if (
      branch !== EXPECTED_STAGING_BRANCH ||
      confirmation !==
        `${database.environment}:${branch}:${database.databaseName}@${database.host}`
    ) {
      configurationError();
    }
    return Object.freeze({ ...database, branch });
  } catch (error) {
    if (error instanceof FirstTournamentDatabaseConfigurationError) throw error;
    if (error instanceof AdminBootstrapDatabaseConfigurationError) {
      configurationError();
    }
    configurationError();
  }
}
