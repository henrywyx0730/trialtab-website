const CONFIGURATION_ERROR = "PostgreSQL runtime configuration is invalid.";
const UNAVAILABLE_ERROR = "PostgreSQL runtime is unavailable.";

type Environment = Readonly<Record<string, string | undefined>>;

export class PostgresqlRuntimeConfigurationError extends Error {
  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "PostgresqlRuntimeConfigurationError";
  }
}

export class PostgresqlRuntimeUnavailableError extends Error {
  readonly code = "POSTGRESQL_UNAVAILABLE" as const;

  constructor() {
    super(UNAVAILABLE_ERROR);
    this.name = "PostgresqlRuntimeUnavailableError";
  }
}

function invalidConfiguration(): never {
  throw new PostgresqlRuntimeConfigurationError();
}

export function resolvePostgresqlRuntimeConfiguration(
  environment: Environment = process.env
) {
  if (environment.TRIALTAB_DATABASE_BACKEND !== "postgresql") {
    invalidConfiguration();
  }

  const databaseUrl = environment.TRIALTAB_POSTGRES_DATABASE_URL?.trim();
  if (!databaseUrl) invalidConfiguration();

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    invalidConfiguration();
  }

  const firstHostLabel = parsed.hostname.split(".")[0] ?? "";
  const sslModes = parsed.searchParams.getAll("sslmode");
  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.username ||
    !parsed.password ||
    !parsed.hostname.endsWith(".neon.tech") ||
    !firstHostLabel.endsWith("-pooler") ||
    sslModes.length !== 1 ||
    !["require", "verify-full"].includes(sslModes[0] ?? "") ||
    !databaseName ||
    parsed.pathname.slice(1).includes("/") ||
    parsed.hash
  ) {
    invalidConfiguration();
  }

  return Object.freeze({
    backend: "postgresql" as const,
    databaseName,
    databaseUrl,
  });
}

type RuntimeProbe = Readonly<{
  $queryRawUnsafe<T>(query: string): Promise<T>;
}>;

export async function verifyPostgresqlRuntimeConnection(
  database: RuntimeProbe
): Promise<void> {
  try {
    const rows = await database.$queryRawUnsafe<Array<{ ready: number }>>(
      "SELECT 1::int AS ready"
    );
    if (rows[0]?.ready !== 1) throw new Error("unexpected readiness result");
  } catch {
    throw new PostgresqlRuntimeUnavailableError();
  }
}
