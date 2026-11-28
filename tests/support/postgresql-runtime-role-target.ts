import {
  assertPostgresqlDatabaseIdentityRow,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  type PostgresqlDatabaseIdentityRow,
} from "../../lib/database/postgresql-database-identity";

const CONFIGURATION_ERROR =
  "PostgreSQL runtime-role contract configuration is invalid.";
const VERIFICATION_ERROR =
  "PostgreSQL runtime-role contract could not be verified.";
const EXPECTED_ROLE = "trialtab_beta_runtime_01";
const PERSISTENT_BETA_DATABASE = "neondb";
const PERSISTENT_BETA_BRANCH_ID = "br-sweet-bonus-b8zw7grz";

type Environment = Readonly<Record<string, string | undefined>>;
type TablePrivilege = "SELECT" | "INSERT" | "UPDATE" | "DELETE";

export const POSTGRESQL_RUNTIME_ROLE_AUTHORIZATION_VARIABLES = [
  "TRIALTAB_RUNTIME_ROLE_DATABASE_URL",
  "TRIALTAB_RUNTIME_ROLE_DIRECT_URL",
  "TRIALTAB_RUNTIME_ROLE_EXPECTED_DATABASE",
  "TRIALTAB_RUNTIME_ROLE_EXPECTED_DIRECT_HOST",
  "TRIALTAB_RUNTIME_ROLE_EXPECTED_ROLE",
  "TRIALTAB_RUNTIME_ROLE_EXPECTED_BRANCH_ID",
  "TRIALTAB_RUNTIME_ROLE_EXPECTED_DATA_PARTITION",
  "TRIALTAB_RUNTIME_ROLE_CONTRACT_MODE",
  "TRIALTAB_RUNTIME_ROLE_CONFIRMATION",
] as const;

// The reviewed runtime-role table privileges as of PostgreSQL migration 0002.
// The single-purpose 0002 operator tools (the Persistent Beta 0002 runner and
// the runtime ACL recovery) and the Persistent Beta read-only audit stay pinned
// to this frozen map, so widening the live contract never silently changes
// what those tools grant or accept.
export const POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002 = Object.freeze({
  ActivationCredential: ["SELECT", "INSERT", "UPDATE"],
  AdminBootstrapGrant: ["SELECT", "INSERT", "UPDATE"],
  AuthenticationChallenge: ["SELECT", "INSERT", "UPDATE"],
  AwardNomination: ["SELECT", "INSERT", "DELETE"],
  Ballot: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  BallotRevision: ["SELECT", "INSERT"],
  InvitationDeliveryAttempt: ["SELECT", "INSERT", "UPDATE"],
  InvitationDeliveryProviderEvent: ["SELECT", "INSERT"],
  Judge: ["SELECT", "INSERT"],
  JudgeAssignment: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  JudgeConflict: ["SELECT"],
  Pairing: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  RoundRoleAssignment: ["SELECT", "INSERT", "DELETE"],
  Score: ["SELECT", "INSERT", "DELETE"],
  Session: ["SELECT", "INSERT", "UPDATE"],
  Team: ["SELECT", "INSERT", "UPDATE"],
  TeamMember: ["SELECT", "INSERT"],
  Tournament: ["SELECT", "INSERT"],
  TournamentIdentity: ["SELECT", "INSERT", "UPDATE"],
  TournamentMembership: ["SELECT", "INSERT", "DELETE"],
  TournamentRoleGrant: ["SELECT", "INSERT", "DELETE"],
  User: ["SELECT", "INSERT"],
  UserAccount: ["SELECT"],
  UserEmail: ["SELECT", "INSERT"],
} satisfies Readonly<Record<string, readonly TablePrivilege[]>>);

// The live runtime-role contract. Since 0003 the runtime role may DELETE a
// Judge row: ADMIN Judge deletion removes only a never-claimed roster entry
// with no assignments or conflicts, and every child relation is ON DELETE
// RESTRICT, so the database still refuses deleting any referenced Judge.
//
// Team Roster management (no migration) lets the runtime role UPDATE and DELETE
// a TeamMember: ADMINs edit a participant's details, confirmed imports rename a
// matched participant, and removal is limited to a participant with no Round
// roster assignment and no claimed participant identity. Both relations into
// TeamMember are ON DELETE RESTRICT, so the database still refuses deleting a
// referenced participant. Team stays SELECT, INSERT, UPDATE (no DELETE).
//
// Since 0005 the runtime role may SELECT, INSERT and UPDATE a UserPassword:
// passwords are created and replaced, never deleted by the runtime.
export const POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES = Object.freeze({
  ...POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002,
  Judge: ["SELECT", "INSERT", "DELETE"],
  TeamMember: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  UserPassword: ["SELECT", "INSERT", "UPDATE"],
  RegistrationForm: ["SELECT", "INSERT", "UPDATE"],
  RegistrationSubmission: ["SELECT", "INSERT", "UPDATE", "DELETE"],
} satisfies Readonly<Record<string, readonly TablePrivilege[]>>);

export const POSTGRESQL_RUNTIME_ROLE_PRIVILEGE_QUERY = `
  SELECT
    "tablename"::text AS "table_name",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'SELECT') AS "select",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'INSERT') AS "insert",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'UPDATE') AS "update",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'DELETE') AS "delete",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'TRUNCATE') AS "truncate",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'REFERENCES') AS "references",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'TRIGGER') AS "trigger",
    has_table_privilege(current_user, format('%I.%I', "schemaname", "tablename"), 'MAINTAIN') AS "maintain"
  FROM "pg_catalog"."pg_tables"
  WHERE "schemaname" = 'public'
  ORDER BY "tablename" ASC`;

export const POSTGRESQL_RUNTIME_ROLE_ATTRIBUTE_QUERY = `
  SELECT
    "role"."rolname"::text AS "role_name",
    "role"."rolcanlogin" AS "can_login",
    "role"."rolinherit" AS "inherit",
    "role"."rolsuper" AS "superuser",
    "role"."rolcreatedb" AS "create_database",
    "role"."rolcreaterole" AS "create_role",
    "role"."rolreplication" AS "replication",
    "role"."rolbypassrls" AS "bypass_rls",
    COALESCE((
      SELECT pg_has_role(current_user, "admin"."oid", 'MEMBER')
      FROM "pg_catalog"."pg_roles" AS "admin"
      WHERE "admin"."rolname" = 'neon_superuser'
    ), FALSE) AS "neon_superuser_member",
    has_database_privilege(current_user, current_database(), 'CONNECT') AS "database_connect",
    has_database_privilege(current_user, current_database(), 'TEMPORARY') AS "database_temporary",
    has_database_privilege(current_user, current_database(), 'CREATE') AS "database_create",
    has_schema_privilege(current_user, 'public', 'USAGE') AS "schema_usage",
    has_schema_privilege(current_user, 'public', 'CREATE') AS "schema_create"
  FROM "pg_catalog"."pg_roles" AS "role"
  WHERE "role"."rolname" = current_user`;

export type PostgresqlRuntimeRoleTarget = Readonly<{
  accessMode: "read-only" | "disposable-write";
  runtimeUrl: string;
  directUrl: string;
  databaseName: string;
  directHost: string;
  role: typeof EXPECTED_ROLE;
  branchId: string;
  dataPartition: "beta";
}>;

export type PostgresqlRuntimeRoleTablePrivilegeRow = {
  table_name: string;
  select: boolean;
  insert: boolean;
  update: boolean;
  delete: boolean;
  truncate: boolean;
  references: boolean;
  trigger: boolean;
  maintain: boolean;
};

export type PostgresqlRuntimeRoleAttributeRow = {
  role_name: string;
  can_login: boolean;
  inherit: boolean;
  superuser: boolean;
  create_database: boolean;
  create_role: boolean;
  replication: boolean;
  bypass_rls: boolean;
  neon_superuser_member: boolean;
  database_connect: boolean;
  database_temporary: boolean;
  database_create: boolean;
  schema_usage: boolean;
  schema_create: boolean;
};

export type PostgresqlRuntimeRolePrivilegeSnapshot = {
  role: PostgresqlRuntimeRoleAttributeRow;
  tablePrivileges: PostgresqlRuntimeRoleTablePrivilegeRow[];
};

export type PostgresqlReadOnlyTransactionClient = Readonly<{
  $executeRawUnsafe(statement: string): Promise<unknown>;
  $queryRawUnsafe<T>(statement: string): Promise<T>;
}>;

type PostgresqlReadOnlyTransactionDatabase = Readonly<{
  $transaction<T>(
    operation: (transaction: PostgresqlReadOnlyTransactionClient) => Promise<T>
  ): Promise<T>;
}>;

export class PostgresqlRuntimeRoleTargetError extends Error {
  constructor(message = CONFIGURATION_ERROR) {
    super(message);
    this.name = "PostgresqlRuntimeRoleTargetError";
  }
}

function reject(message?: string): never {
  throw new PostgresqlRuntimeRoleTargetError(message);
}

function required(environment: Environment, name: string) {
  const value = environment[name]?.trim();
  if (!value) reject();
  return value;
}

export function isPostgresqlRuntimeRoleRunEnabled(environment: Environment) {
  const configured = POSTGRESQL_RUNTIME_ROLE_AUTHORIZATION_VARIABLES.filter(
    (name) => Boolean(environment[name]?.trim())
  ).length;
  if (configured === 0) return false;
  if (configured !== POSTGRESQL_RUNTIME_ROLE_AUTHORIZATION_VARIABLES.length) {
    reject();
  }
  return true;
}

export async function withPostgresqlReadOnlyTransaction<T>(
  database: PostgresqlReadOnlyTransactionDatabase,
  operation: (transaction: PostgresqlReadOnlyTransactionClient) => Promise<T>
) {
  return database.$transaction(async (transaction) => {
    await transaction.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const rows = await transaction.$queryRawUnsafe<
      Array<{ transaction_read_only: string }>
    >("SHOW transaction_read_only");
    if (
      rows.length !== 1 ||
      rows[0]?.transaction_read_only.toLowerCase() !== "on"
    ) {
      reject(VERIFICATION_ERROR);
    }
    return operation(transaction);
  });
}

function parseUrl(value: string) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    reject();
  }
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.username ||
    !parsed.password ||
    !parsed.hostname ||
    !["", "5432"].includes(parsed.port) ||
    parsed.searchParams.getAll("sslmode").length !== 1 ||
    parsed.searchParams.get("sslmode") !== "verify-full" ||
    parsed.searchParams.getAll("channel_binding").length !== 1 ||
    parsed.searchParams.get("channel_binding") !== "require" ||
    parsed.searchParams.size !== 2 ||
    parsed.hash ||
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

export function parsePostgresqlRuntimeRoleTarget(
  environment: Environment
): PostgresqlRuntimeRoleTarget {
  const runtimeUrl = required(
    environment,
    "TRIALTAB_RUNTIME_ROLE_DATABASE_URL"
  );
  const directUrl = required(environment, "TRIALTAB_RUNTIME_ROLE_DIRECT_URL");
  const databaseName = required(
    environment,
    "TRIALTAB_RUNTIME_ROLE_EXPECTED_DATABASE"
  );
  const directHost = required(
    environment,
    "TRIALTAB_RUNTIME_ROLE_EXPECTED_DIRECT_HOST"
  ).toLowerCase();
  const role = required(environment, "TRIALTAB_RUNTIME_ROLE_EXPECTED_ROLE");
  const branchId = required(
    environment,
    "TRIALTAB_RUNTIME_ROLE_EXPECTED_BRANCH_ID"
  );
  const dataPartition = required(
    environment,
    "TRIALTAB_RUNTIME_ROLE_EXPECTED_DATA_PARTITION"
  );
  const accessMode = required(
    environment,
    "TRIALTAB_RUNTIME_ROLE_CONTRACT_MODE"
  );
  const confirmation = required(
    environment,
    "TRIALTAB_RUNTIME_ROLE_CONFIRMATION"
  );

  if (
    role !== EXPECTED_ROLE ||
    !/^br-[a-z0-9-]{8,}$/u.test(branchId) ||
    dataPartition !== "beta" ||
    (accessMode !== "read-only" && accessMode !== "disposable-write") ||
    !/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/u.test(directHost) ||
    directHost.includes("-pooler.")
  ) {
    reject();
  }

  if (accessMode === "read-only") {
    if (
      databaseName !== PERSISTENT_BETA_DATABASE ||
      branchId !== PERSISTENT_BETA_BRANCH_ID ||
      confirmation !== `READ_ONLY_RUNTIME_ROLE:${databaseName}@${branchId}`
    ) {
      reject();
    }
  } else if (
    !/^trialtab_runtime_contract_[a-z0-9_]+$/u.test(databaseName) ||
    databaseName === PERSISTENT_BETA_DATABASE ||
    branchId === PERSISTENT_BETA_BRANCH_ID ||
    confirmation !==
      `DISPOSABLE_RUNTIME_ROLE_WRITE:${databaseName}@${branchId}`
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
    accessMode,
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

export async function verifyPostgresqlRuntimeRoleTarget(
  database: TargetVerificationClient,
  target: PostgresqlRuntimeRoleTarget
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

function hasExpectedPrivileges(
  row: PostgresqlRuntimeRoleTablePrivilegeRow,
  expected: readonly TablePrivilege[]
) {
  return (
    row.select === expected.includes("SELECT") &&
    row.insert === expected.includes("INSERT") &&
    row.update === expected.includes("UPDATE") &&
    row.delete === expected.includes("DELETE") &&
    !row.truncate &&
    !row.references &&
    !row.trigger &&
    !row.maintain
  );
}

export function assertPostgresqlRuntimeRolePrivileges(
  snapshot: PostgresqlRuntimeRolePrivilegeSnapshot,
  tablePrivileges: Readonly<
    Record<string, readonly TablePrivilege[]>
  > = POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES
) {
  const role = snapshot.role;
  if (
    role.role_name !== EXPECTED_ROLE ||
    !role.can_login ||
    role.inherit ||
    role.superuser ||
    role.create_database ||
    role.create_role ||
    role.replication ||
    role.bypass_rls ||
    role.neon_superuser_member ||
    !role.database_connect ||
    role.database_temporary ||
    role.database_create ||
    !role.schema_usage ||
    role.schema_create
  ) {
    reject(VERIFICATION_ERROR);
  }

  const expectedTables = Object.keys(tablePrivileges);
  const actualTables = snapshot.tablePrivileges.map(({ table_name }) => table_name);
  if (
    new Set(actualTables).size !== actualTables.length ||
    JSON.stringify([...actualTables].sort()) !==
      JSON.stringify([...expectedTables, "_prisma_migrations"].sort())
  ) {
    reject(VERIFICATION_ERROR);
  }

  for (const row of snapshot.tablePrivileges) {
    if (row.table_name === "_prisma_migrations") {
      if (
        row.select ||
        row.insert ||
        row.update ||
        row.delete ||
        row.truncate ||
        row.references ||
        row.trigger ||
        row.maintain
      ) {
        reject(VERIFICATION_ERROR);
      }
      continue;
    }
    const expected = Object.hasOwn(tablePrivileges, row.table_name)
      ? tablePrivileges[row.table_name]
      : undefined;
    if (!expected || !hasExpectedPrivileges(row, expected)) {
      reject(VERIFICATION_ERROR);
    }
  }
}

