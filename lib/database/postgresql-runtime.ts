import { hasVercelDeploymentMarkers } from "@/lib/deployment/vercel-runtime.mjs";
import {
  assertPostgresqlDatabaseIdentityRow,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  type PostgresqlDatabaseIdentity,
  type PostgresqlDatabaseIdentityRow,
} from "@/lib/database/postgresql-database-identity";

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
  let branchId: string | null = null;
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

  const expectedIdentityVariables = [
    environment.TRIALTAB_POSTGRES_EXPECTED_DATABASE,
    environment.TRIALTAB_POSTGRES_EXPECTED_ROLE,
    environment.TRIALTAB_POSTGRES_EXPECTED_HOST,
    environment.TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID,
  ];
  const configuredExpectedIdentity = expectedIdentityVariables.filter(
    (value) => value !== undefined
  ).length;
  if (
    configuredExpectedIdentity !== 0 &&
    configuredExpectedIdentity !== expectedIdentityVariables.length
  ) {
    invalidConfiguration();
  }

  if (hasVercelDeploymentMarkers(environment) || configuredExpectedIdentity > 0) {
    const expectedDatabase = environment.TRIALTAB_POSTGRES_EXPECTED_DATABASE?.trim();
    const expectedRole = environment.TRIALTAB_POSTGRES_EXPECTED_ROLE?.trim();
    const expectedHost = environment.TRIALTAB_POSTGRES_EXPECTED_HOST?.trim();
    const expectedBranchId =
      environment.TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID?.trim();
    if (
      !expectedDatabase ||
      !expectedRole ||
      !expectedHost ||
      !expectedBranchId ||
      expectedDatabase !== environment.TRIALTAB_POSTGRES_EXPECTED_DATABASE ||
      expectedRole !== environment.TRIALTAB_POSTGRES_EXPECTED_ROLE ||
      expectedHost !== environment.TRIALTAB_POSTGRES_EXPECTED_HOST ||
      expectedBranchId !==
        environment.TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID ||
      !/^br-[a-z0-9-]{8,}$/u.test(expectedBranchId) ||
      databaseName !== expectedDatabase ||
      role !== expectedRole ||
      parsed.hostname !== expectedPooledHost(expectedHost)
    ) {
      invalidConfiguration();
    }
    branchId = expectedBranchId;
  }

  return Object.freeze({
    backend: "postgresql" as const,
    branchId,
    databaseName,
    databaseUrl,
    role,
  });
}

export function requirePostgresqlRuntimeDatabaseIdentity(
  configuration: ReturnType<typeof resolvePostgresqlRuntimeConfiguration>,
  dataPartition: "official" | "beta"
): ExpectedRuntimeDatabaseIdentity {
  if (!configuration.branchId) invalidConfiguration();
  return {
    databaseName: configuration.databaseName,
    branchId: configuration.branchId,
    dataPartition,
    role: configuration.role,
  };
}

type RuntimeProbe = Readonly<{
  $queryRawUnsafe<T>(query: string): Promise<T>;
}>;

type ExpectedRuntimeDatabaseIdentity = PostgresqlDatabaseIdentity &
  Readonly<{ role: string }>;

export async function verifyPostgresqlRuntimeConnection(
  database: RuntimeProbe,
  expectedIdentity?: ExpectedRuntimeDatabaseIdentity
): Promise<void> {
  try {
    const rows = await database.$queryRawUnsafe<
      PostgresqlDatabaseIdentityRow[]
    >(POSTGRESQL_DATABASE_IDENTITY_QUERY);
    const row = rows[0];
    if (rows.length !== 1 || !row) {
      throw new Error("unexpected readiness result");
    }
    if (expectedIdentity !== undefined) {
      assertPostgresqlDatabaseIdentityRow(
        row,
        expectedIdentity,
        expectedIdentity.role
      );
    }
  } catch {
    throw new PostgresqlRuntimeUnavailableError();
  }
}

// Successful identity verification is cached for the client's lifetime. A failed
// attempt is cleared so the next operation performs one fresh lookup; callers
// that shared the failed attempt are rejected and never reach the database.
export function createDatabaseIdentityVerificationGate(
  database: RuntimeProbe,
  expectedIdentity: ExpectedRuntimeDatabaseIdentity
): () => Promise<void> {
  let verification: Promise<void> | null = null;
  return () => {
    if (verification) return verification;
    const attempt = verifyPostgresqlRuntimeConnection(
      database,
      expectedIdentity
    );
    verification = attempt;
    attempt.catch(() => {
      if (verification === attempt) verification = null;
    });
    return attempt;
  };
}
