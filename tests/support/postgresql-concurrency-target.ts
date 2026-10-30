const CONFIGURATION_ERROR =
  "Disposable PostgreSQL concurrency target configuration is invalid.";
const VERIFICATION_ERROR =
  "Disposable PostgreSQL concurrency target identity could not be verified.";

type Environment = Readonly<Record<string, string | undefined>>;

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

type VerificationRow = Readonly<{
  database_name: string;
  role_name: string;
  branch_id: string | null;
  branch_marker_count: number | bigint;
  data_partition: string | null;
  partition_marker_count: number | bigint;
}>;

export async function verifyPostgresqlConcurrencyTarget(
  database: TargetVerificationClient,
  target: PostgresqlConcurrencyTarget
) {
  let rows: VerificationRow[];
  try {
    rows = (await database.$queryRawUnsafe(`
      WITH database_settings AS (
        SELECT unnest(settings.setconfig) AS setting
        FROM pg_db_role_setting AS settings
        JOIN pg_database AS databases ON databases.oid = settings.setdatabase
        WHERE databases.datname = current_database()
          AND settings.setrole = 0
      )
      SELECT
        current_database()::text AS database_name,
        current_user::text AS role_name,
        MAX(substring(setting FROM length('trialtab.test_branch_id=') + 1))
          FILTER (WHERE setting LIKE 'trialtab.test_branch_id=%') AS branch_id,
        COUNT(*) FILTER (WHERE setting LIKE 'trialtab.test_branch_id=%')::int
          AS branch_marker_count,
        MAX(substring(setting FROM length('trialtab.data_partition=') + 1))
          FILTER (WHERE setting LIKE 'trialtab.data_partition=%') AS data_partition,
        COUNT(*) FILTER (WHERE setting LIKE 'trialtab.data_partition=%')::int
          AS partition_marker_count
      FROM database_settings
    `)) as VerificationRow[];
  } catch {
    reject(VERIFICATION_ERROR);
  }

  const row = rows[0];
  if (
    rows.length !== 1 ||
    row?.database_name !== target.databaseName ||
    row.role_name !== target.role ||
    row.branch_id !== target.branchId ||
    Number(row.branch_marker_count) !== 1 ||
    row.data_partition !== target.dataPartition ||
    Number(row.partition_marker_count) !== 1
  ) {
    reject(VERIFICATION_ERROR);
  }
}
