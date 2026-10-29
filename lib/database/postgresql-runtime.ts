import { hasVercelDeploymentMarkers } from "@/lib/deployment/vercel-runtime.mjs";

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

function expectedPooledHost(directHost: string) {
  const labels = directHost.split(".");
  const first = labels.shift();
  if (
    !first ||
    first.endsWith("-pooler") ||
    labels.length === 0 ||
    !directHost.endsWith(".neon.tech")
  ) {
    invalidConfiguration();
  }
  return `${first}-pooler.${labels.join(".")}`;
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
  const role = decodeURIComponent(parsed.username);
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.username ||
    !parsed.password ||
    !parsed.hostname.endsWith(".neon.tech") ||
    !firstHostLabel.endsWith("-pooler") ||
    sslModes.length !== 1 ||
    !["require", "verify-full"].includes(sslModes[0] ?? "") ||
    parsed.searchParams.has("options") ||
    !databaseName ||
    parsed.pathname.slice(1).includes("/") ||
    parsed.hash
  ) {
    invalidConfiguration();
  }

  if (hasVercelDeploymentMarkers(environment)) {
    const expectedDatabase = environment.TRIALTAB_POSTGRES_EXPECTED_DATABASE?.trim();
    const expectedRole = environment.TRIALTAB_POSTGRES_EXPECTED_ROLE?.trim();
    const expectedHost = environment.TRIALTAB_POSTGRES_EXPECTED_HOST?.trim();
    if (
      !expectedDatabase ||
      !expectedRole ||
      !expectedHost ||
      expectedDatabase !== environment.TRIALTAB_POSTGRES_EXPECTED_DATABASE ||
      expectedRole !== environment.TRIALTAB_POSTGRES_EXPECTED_ROLE ||
      expectedHost !== environment.TRIALTAB_POSTGRES_EXPECTED_HOST ||
      databaseName !== expectedDatabase ||
      role !== expectedRole ||
      parsed.hostname !== expectedPooledHost(expectedHost)
    ) {
      invalidConfiguration();
    }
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
  database: RuntimeProbe,
  expectedDataPartition?: "official" | "beta"
): Promise<void> {
  try {
    const rows = await database.$queryRawUnsafe<
      Array<{
        ready: number;
        data_partition: string | null;
        marker_count: number;
      }>
    >(
      `SELECT
         1::int AS ready,
         MIN(split_part(setting, '=', 2))::text AS data_partition,
         COUNT(*)::int AS marker_count
       FROM pg_db_role_setting AS settings
       CROSS JOIN LATERAL unnest(settings.setconfig) AS setting
       WHERE settings.setdatabase = (
         SELECT oid FROM pg_database WHERE datname = current_database()
       )
         AND settings.setrole = 0
         AND split_part(setting, '=', 1) = 'trialtab.data_partition'`
    );
    if (rows[0]?.ready !== 1) throw new Error("unexpected readiness result");
    if (
      expectedDataPartition !== undefined &&
      (rows[0]?.marker_count !== 1 ||
        rows[0]?.data_partition !== expectedDataPartition)
    ) {
      invalidConfiguration();
    }
  } catch {
    throw new PostgresqlRuntimeUnavailableError();
  }
}

// Successful verification is cached for the client's lifetime. A failed
// attempt is cleared so the next operation performs one fresh lookup; callers
// that shared the failed attempt are rejected and never reach the database.
export function createPartitionVerificationGate(
  database: RuntimeProbe,
  expectedDataPartition: "official" | "beta"
): () => Promise<void> {
  let verification: Promise<void> | null = null;
  return () => {
    if (verification) return verification;
    const attempt = verifyPostgresqlRuntimeConnection(
      database,
      expectedDataPartition
    );
    verification = attempt;
    attempt.catch(() => {
      if (verification === attempt) verification = null;
    });
    return attempt;
  };
}
