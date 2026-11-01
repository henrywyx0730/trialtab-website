import type { TrialTabApplicationMode } from "@/lib/application-mode";

const DATABASE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/u;
const BRANCH_ID_PATTERN = /^br-[a-z0-9-]{8,}$/u;
const IDENTITY_KIND = "trialtab.database.identity";
const IDENTITY_VERSION = 1;

export type PostgresqlDatabaseIdentity = Readonly<{
  databaseName: string;
  branchId: string;
  dataPartition: TrialTabApplicationMode;
}>;

export type PostgresqlDatabaseIdentityRow = Readonly<{
  database_name: string;
  role_name: string;
  identity_marker: string | null;
}>;

export const POSTGRESQL_DATABASE_IDENTITY_QUERY = `SELECT
  current_database()::text AS database_name,
  current_user::text AS role_name,
  shobj_description(databases.oid, 'pg_database')::text AS identity_marker
FROM pg_database AS databases
WHERE databases.datname = current_database()`;

export class PostgresqlDatabaseIdentityError extends Error {
  constructor() {
    super("PostgreSQL database identity is invalid.");
    this.name = "PostgresqlDatabaseIdentityError";
  }
}

function invalidIdentity(): never {
  throw new PostgresqlDatabaseIdentityError();
}

function validateIdentity(identity: PostgresqlDatabaseIdentity) {
  if (
    !DATABASE_NAME_PATTERN.test(identity.databaseName) ||
    !BRANCH_ID_PATTERN.test(identity.branchId) ||
    (identity.dataPartition !== "official" &&
      identity.dataPartition !== "beta")
  ) {
    invalidIdentity();
  }
  return identity;
}

export function createPostgresqlDatabaseIdentityComment(
  identity: PostgresqlDatabaseIdentity
) {
  validateIdentity(identity);
  return JSON.stringify({
    kind: IDENTITY_KIND,
    version: IDENTITY_VERSION,
    databaseName: identity.databaseName,
    branchId: identity.branchId,
    dataPartition: identity.dataPartition,
  });
}

export function parsePostgresqlDatabaseIdentityComment(
  value: string | null
): PostgresqlDatabaseIdentity {
  if (!value) invalidIdentity();

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    invalidIdentity();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    invalidIdentity();
  }

  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (
    keys.join(",") !==
      "branchId,dataPartition,databaseName,kind,version" ||
    record.kind !== IDENTITY_KIND ||
    record.version !== IDENTITY_VERSION ||
    typeof record.databaseName !== "string" ||
    typeof record.branchId !== "string" ||
    (record.dataPartition !== "official" && record.dataPartition !== "beta")
  ) {
    invalidIdentity();
  }

  const identity = validateIdentity({
    databaseName: record.databaseName,
    branchId: record.branchId,
    dataPartition: record.dataPartition,
  });
  if (createPostgresqlDatabaseIdentityComment(identity) !== value) {
    invalidIdentity();
  }
  return identity;
}

export function databaseIdentityMatches(
  actual: PostgresqlDatabaseIdentity,
  expected: PostgresqlDatabaseIdentity
) {
  return (
    actual.databaseName === expected.databaseName &&
    actual.branchId === expected.branchId &&
    actual.dataPartition === expected.dataPartition
  );
}

export function assertPostgresqlDatabaseIdentityRow(
  row: PostgresqlDatabaseIdentityRow | undefined,
  expectedIdentity: PostgresqlDatabaseIdentity,
  expectedRole: string
) {
  if (!row || row.database_name !== expectedIdentity.databaseName) {
    invalidIdentity();
  }
  const marker = parsePostgresqlDatabaseIdentityComment(row.identity_marker);
  if (
    row.role_name !== expectedRole ||
    !databaseIdentityMatches(marker, expectedIdentity)
  ) {
    invalidIdentity();
  }
}
