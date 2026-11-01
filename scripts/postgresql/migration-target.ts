const CONFIGURATION_ERROR = "PostgreSQL migration target is invalid.";
const ENVIRONMENTS = new Set(["staging", "production"]);
const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

type Environment = Readonly<Record<string, string | undefined>>;

export class PostgresqlMigrationTargetError extends Error {
  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "PostgresqlMigrationTargetError";
  }
}

function required(environment: Environment, name: string) {
  const value = environment[name]?.trim();
  if (!value || value !== environment[name]) {
    throw new PostgresqlMigrationTargetError();
  }
  return value;
}

export function resolvePostgresqlMigrationTarget(environment: Environment) {
  const deploymentEnvironment = required(
    environment,
    "TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT"
  );
  const expectedDatabase = required(
    environment,
    "TRIALTAB_POSTGRES_EXPECTED_DATABASE"
  );
  const expectedHost = required(environment, "TRIALTAB_POSTGRES_EXPECTED_HOST");
  const expectedRole = required(environment, "TRIALTAB_POSTGRES_EXPECTED_ROLE");
  const expectedBranchId = required(
    environment,
    "TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID"
  );
  const expectedDataPartition = required(
    environment,
    "TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION"
  );
  const confirmation = required(
    environment,
    "TRIALTAB_POSTGRES_MIGRATION_CONFIRM"
  );
  const databaseUrl = required(environment, "TRIALTAB_POSTGRES_DIRECT_URL");

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new PostgresqlMigrationTargetError();
  }

  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  const role = decodeURIComponent(parsed.username);
  const firstHostLabel = parsed.hostname.split(".")[0] ?? "";
  const sslModes = parsed.searchParams.getAll("sslmode");
  const requiredDataPartition =
    deploymentEnvironment === "production" ? "official" : "beta";
  if (
    !ENVIRONMENTS.has(deploymentEnvironment) ||
    !IDENTIFIER_PATTERN.test(expectedDatabase) ||
    !IDENTIFIER_PATTERN.test(expectedRole) ||
    !/^br-[a-z0-9-]{8,}$/u.test(expectedBranchId) ||
    expectedDataPartition !== requiredDataPartition ||
    /^trialtab_poc(?:_|$)/i.test(databaseName) ||
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.password ||
    !parsed.hostname.endsWith(".neon.tech") ||
    firstHostLabel.endsWith("-pooler") ||
    parsed.hostname !== expectedHost ||
    databaseName !== expectedDatabase ||
    role !== expectedRole ||
    parsed.pathname.slice(1).includes("/") ||
    parsed.hash ||
    sslModes.length !== 1 ||
    !["require", "verify-full"].includes(sslModes[0] ?? "") ||
    confirmation !==
      `${deploymentEnvironment}:${expectedDatabase}@${expectedHost}`
  ) {
    throw new PostgresqlMigrationTargetError();
  }

  return Object.freeze({
    databaseName,
    databaseUrl,
    branchId: expectedBranchId,
    dataPartition: expectedDataPartition as "official" | "beta",
    environment: deploymentEnvironment as "staging" | "production",
    host: parsed.hostname,
    role,
  });
}
