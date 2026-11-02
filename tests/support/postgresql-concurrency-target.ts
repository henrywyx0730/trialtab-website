import {
  assertPostgresqlDatabaseIdentityRow,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  type PostgresqlDatabaseIdentityRow,
} from "../../lib/database/postgresql-database-identity";

const CONFIGURATION_ERROR =
  "Disposable PostgreSQL concurrency target configuration is invalid.";
const VERIFICATION_ERROR =
  "Disposable PostgreSQL concurrency target identity could not be verified.";

type Environment = Readonly<Record<string, string | undefined>>;

export const POSTGRESQL_CONCURRENCY_AUTHORIZATION_VARIABLES = [
  "TRIALTAB_CONCURRENCY_DATABASE_URL",
  "TRIALTAB_CONCURRENCY_DIRECT_URL",
  "TRIALTAB_CONCURRENCY_EXPECTED_DATABASE",
  "TRIALTAB_CONCURRENCY_EXPECTED_DIRECT_HOST",
  "TRIALTAB_CONCURRENCY_EXPECTED_ROLE",
  "TRIALTAB_CONCURRENCY_EXPECTED_BRANCH_ID",
  "TRIALTAB_CONCURRENCY_EXPECTED_DATA_PARTITION",
  "TRIALTAB_CONCURRENCY_CONFIRM_WRITES",
] as const;

export type PostgresqlConcurrencyTarget = Readonly<{
  runtimeUrl: string;
  directUrl: string;
  databaseName: string;
  directHost: string;
  role: string;
  branchId: string;
  dataPartition: "beta";
}>;

export class PostgresqlConcurrencyTargetError extends Error {
  constructor(message = CONFIGURATION_ERROR) {
    super(message);
    this.name = "PostgresqlConcurrencyTargetError";
  }
}

function reject(message?: string): never {
  throw new PostgresqlConcurrencyTargetError(message);
}

function required(environment: Environment, name: string) {
  const value = environment[name]?.trim();
  if (!value) reject();
  return value;
}

export function isPostgresqlConcurrencyRunEnabled(environment: Environment) {
  const configured = POSTGRESQL_CONCURRENCY_AUTHORIZATION_VARIABLES.filter(
    (name) => Boolean(environment[name]?.trim())
  ).length;
  if (configured === 0) return false;
  if (configured !== POSTGRESQL_CONCURRENCY_AUTHORIZATION_VARIABLES.length) {
    reject();
  }
  return true;
}

function parseUrl(value: string) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    reject();
  }
  if (
    (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") ||
    !parsed.username ||
    !parsed.password ||
    !parsed.hostname ||
    !["", "5432"].includes(parsed.port) ||
    parsed.searchParams.getAll("sslmode").length !== 1 ||
    parsed.searchParams.get("sslmode") !== "require" ||
    parsed.searchParams.getAll("channel_binding").length !== 1 ||
    parsed.searchParams.get("channel_binding") !== "require" ||
    parsed.searchParams.size !== 2 ||
    parsed.searchParams.has("options")
  ) {
    reject();
  }
  return parsed;
}

function databaseFromUrl(url: URL) {
  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (!databaseName || databaseName.includes("/")) reject();
  return databaseName;
}

function pooledHostFor(directHost: string) {
  const [endpoint, ...suffix] = directHost.split(".");
  if (!endpoint?.startsWith("ep-") || suffix.length === 0) reject();
  return `${endpoint}-pooler.${suffix.join(".")}`;
}

export function parsePostgresqlConcurrencyTarget(
  environment: Environment
): PostgresqlConcurrencyTarget {
  const runtimeUrl = required(environment, "TRIALTAB_CONCURRENCY_DATABASE_URL");
  const directUrl = required(environment, "TRIALTAB_CONCURRENCY_DIRECT_URL");
  const databaseName = required(
    environment,
    "TRIALTAB_CONCURRENCY_EXPECTED_DATABASE"
  );
  const directHost = required(
    environment,
    "TRIALTAB_CONCURRENCY_EXPECTED_DIRECT_HOST"
  ).toLowerCase();
  const role = required(environment, "TRIALTAB_CONCURRENCY_EXPECTED_ROLE");
  const branchId = required(
    environment,
    "TRIALTAB_CONCURRENCY_EXPECTED_BRANCH_ID"
  );
  const dataPartition = required(
    environment,
    "TRIALTAB_CONCURRENCY_EXPECTED_DATA_PARTITION"
  );
  const confirmation = required(
    environment,
    "TRIALTAB_CONCURRENCY_CONFIRM_WRITES"
  );

  if (
    !/^trialtab_concurrency_[a-z0-9_]+$/u.test(databaseName) ||
    !/^trialtab_concurrency_[a-z0-9_]+$/u.test(role) ||
    !/^br-[a-z0-9-]{8,}$/u.test(branchId) ||
    dataPartition !== "beta" ||
    confirmation !== `CONCURRENCY_TEST:${databaseName}@${branchId}` ||
    !/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/u.test(directHost) ||
    directHost.includes("-pooler.")
  ) {
    reject();
  }

  const runtime = parseUrl(runtimeUrl);
  const direct = parseUrl(directUrl);
  if (
    databaseFromUrl(runtime) !== databaseName ||
    databaseFromUrl(direct) !== databaseName ||
    decodeURIComponent(runtime.username) !== role ||
    decodeURIComponent(direct.username) !== role ||
    direct.hostname.toLowerCase() !== directHost ||
    runtime.hostname.toLowerCase() !== pooledHostFor(directHost)
  ) {
    reject();
  }

  return {
    runtimeUrl,
    directUrl,
    databaseName,
    directHost,
    role,
    branchId,
    dataPartition: "beta",
  };
}

type TargetVerificationClient = Readonly<{
  $queryRawUnsafe(query: string): Promise<unknown>;
}>;

export async function verifyPostgresqlConcurrencyTarget(
  database: TargetVerificationClient,
  target: PostgresqlConcurrencyTarget
) {
  let rows: PostgresqlDatabaseIdentityRow[];
  try {
    rows = (await database.$queryRawUnsafe(
      POSTGRESQL_DATABASE_IDENTITY_QUERY
    )) as PostgresqlDatabaseIdentityRow[];
  } catch {
    reject(VERIFICATION_ERROR);
  }

  try {
    if (rows.length !== 1) reject(VERIFICATION_ERROR);
    assertPostgresqlDatabaseIdentityRow(
      rows[0],
      {
        databaseName: target.databaseName,
        branchId: target.branchId,
        dataPartition: target.dataPartition,
      },
      target.role
    );
  } catch {
    reject(VERIFICATION_ERROR);
  }
}
