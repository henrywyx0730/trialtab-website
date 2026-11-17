// PostgreSQL runtime ACL-only recovery (B.6.9).
//
// A narrow, fail-closed operator tool that repairs exactly one ACL entry: the
// runtime role's privileges on "public"."TournamentRoleGrant" on the pinned
// migration-acceptance child branch. It never runs migrations, never creates
// fixtures, never modifies the database identity marker, and never touches
// any other ACL. It is not a general-purpose grant tool: every identifier is
// pinned below and operator input may only confirm, never choose, the target.
//
// Modes (each is a separate process invocation):
//   preflight   read-only; verifies everything and writes a baseline file.
//   rehearse    runs the full repair transaction, then always rolls back.
//   apply       runs the full repair transaction and commits only if every
//               in-transaction check passes.
//   postflight  read-only; independently re-verifies the committed state
//               against the preflight baseline.
//
// Secret handling: the owner password and Neon API key are read only through
// hidden TTY input. They are never accepted from environment variables or
// arguments and are never printed, logged, or persisted. Failures print only
// allowlisted stage, reason, and write-state codes.

import { createHash } from "node:crypto";
import { lstatSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  assertPostgresqlDatabaseIdentityRow,
  type PostgresqlDatabaseIdentityRow,
} from "../../lib/database/postgresql-database-identity";
import {
  POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002 as POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES,
  assertPostgresqlRuntimeRolePrivileges,
  type PostgresqlRuntimeRoleAttributeRow,
  type PostgresqlRuntimeRoleTablePrivilegeRow,
} from "../../tests/support/postgresql-runtime-role-target";

import {
  approvedPostgresqlMigration,
  approvedPostgresqlMigrationsThrough,
} from "./migration-registry";

// ---------------------------------------------------------------------------
// Pinned target
// ---------------------------------------------------------------------------

export const ACL_RECOVERY_TARGET = Object.freeze({
  projectId: "broad-water-07781056",
  branchId: "br-small-butterfly-b8p5kh9q",
  parentBranchId: "br-sweet-bonus-b8zw7grz",
  databaseName: "neondb",
  ownerRole: "neondb_owner",
  runtimeRole: "trialtab_beta_runtime_01",
  dataPartition: "beta",
  table: "TournamentRoleGrant",
} as const);

// Persistent Beta and the previous disposable branch are rejected outright,
// independently of the pinned child branch above.
const FORBIDDEN_BRANCH_IDS = Object.freeze([
  "br-sweet-bonus-b8zw7grz",
  "br-cold-brook-b8fp04vp",
]);

// This tool repairs the post-0002 state only. Its migration and catalog pins
// derive from the reviewed registry but stay fixed to 0002 by name, so a later
// registry entry never widens what it accepts.
const ACL_RECOVERY_MIGRATION_STATE = "0002_add_tournament_role_grants";

export const ACL_RECOVERY_MIGRATIONS = Object.freeze(
  approvedPostgresqlMigrationsThrough(ACL_RECOVERY_MIGRATION_STATE).map(
    ({ name, checksum }) => Object.freeze({ name, checksum })
  )
);

const ACL_RECOVERY_CATALOG_AFTER = approvedPostgresqlMigration(
  ACL_RECOVERY_MIGRATION_STATE
).catalogAfter;

export const ACL_RECOVERY_EXPECTED_CATALOG = Object.freeze({
  application_index_count: ACL_RECOVERY_CATALOG_AFTER.application_index_count,
  migration_index_count: 1,
  foreign_key_count: ACL_RECOVERY_CATALOG_AFTER.foreign_key_count,
  enum_count: ACL_RECOVERY_CATALOG_AFTER.enum_count,
  check_count: ACL_RECOVERY_CATALOG_AFTER.check_count,
});

export const ACL_RECOVERY_EXPECTED_ROLE_GRANT_COUNT = 4;

const MIGRATIONS_TABLE = "_prisma_migrations";

export const ACL_RECOVERY_APPLICATION_TABLES = Object.freeze(
  Object.keys(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES).sort()
);

export const ACL_RECOVERY_DATA_TABLES = Object.freeze(
  [...ACL_RECOVERY_APPLICATION_TABLES, MIGRATIONS_TABLE].sort()
);

export const ACL_RECOVERY_TABLE_PRIVILEGES = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
  "MAINTAIN",
] as const);

const MINIMUM_SERVER_VERSION_NUM = 170000; // MAINTAIN exists from PostgreSQL 17.

export const ACL_RECOVERY_CONFIRMATION =
  `ACL-ONLY-REPAIR:${ACL_RECOVERY_TARGET.runtimeRole}:${ACL_RECOVERY_TARGET.table}` +
  `@${ACL_RECOVERY_TARGET.databaseName}@${ACL_RECOVERY_TARGET.branchId}`;

export function aclRecoveryTypedPhrase(
  mode: "rehearse" | "apply",
  profile: Pick<AclRepairProfile, "phraseTag"> = { phraseTag: "ACL-ONLY" }
) {
  return `${mode.toUpperCase()} ${profile.phraseTag} ${ACL_RECOVERY_TARGET.branchId}`;
}

const TABLE_IDENTIFIER = `"public"."${ACL_RECOVERY_TARGET.table}"`;
const RUNTIME_IDENTIFIER = `"${ACL_RECOVERY_TARGET.runtimeRole}"`;

// The only two write statements this tool can ever issue. Both are constants.
export const ACL_RECOVERY_STATEMENTS = Object.freeze({
  grant: `GRANT SELECT, INSERT, DELETE ON TABLE ${TABLE_IDENTIFIER} TO ${RUNTIME_IDENTIFIER}`,
  revoke: `REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLE ${TABLE_IDENTIFIER} FROM ${RUNTIME_IDENTIFIER}`,
});

// The exact runtime ACL entries expected on TournamentRoleGrant after repair:
// granted by the owner, no grant option.
export const ACL_RECOVERY_EXPECTED_RUNTIME_ENTRIES = Object.freeze(
  ["DELETE", "INSERT", "SELECT"].map(
    (privilege) =>
      `${ACL_RECOVERY_TARGET.runtimeRole}|${ACL_RECOVERY_TARGET.ownerRole}|${privilege}|plain`
  )
);

// ---------------------------------------------------------------------------
// Errors and diagnostics
// ---------------------------------------------------------------------------

export const ACL_RECOVERY_STAGES = [
  "CONFIG_INVALID",
  "BASELINE_INVALID",
  "LOCAL_CHECKSUM_MISMATCH",
  "NEON_BRANCH_VERIFICATION_FAILED",
  "NEON_ENDPOINT_VERIFICATION_FAILED",
  "DATABASE_CONNECT_FAILED",
  "DATABASE_QUERY_FAILED",
  "IDENTITY_MISMATCH",
  "PREFLIGHT_STATE_MISMATCH",
  "BASELINE_MISMATCH",
  "CONFIRMATION_REJECTED",
  "ACL_VERIFICATION_FAILED",
  "ACL_TRANSACTION_FAILED",
  "COMMIT_OUTCOME_UNKNOWN",
  "ROLLBACK_VERIFICATION_FAILED",
  "POST_COMMIT_VERIFICATION_FAILED",
  "POSTFLIGHT_FAILED",
] as const;

export type AclRecoveryStage = (typeof ACL_RECOVERY_STAGES)[number];

// none:          no write statement was sent.
// not-committed: write statements ran only inside a transaction that was
//                rolled back (or aborted by the server).
// committed:     the repair transaction committed.
// unknown:       the commit acknowledgement was lost; run postflight.
export type AclRecoveryWrites = "none" | "not-committed" | "committed" | "unknown";

const SAFE_REASON = /^[A-Za-z0-9_.:-]{1,96}$/u;

function safeReason(reason: string) {
  return SAFE_REASON.test(reason) ? reason : "unspecified";
}

export class AclRecoveryError extends Error {
  readonly stage: AclRecoveryStage;
  readonly reason: string;
  readonly writes: AclRecoveryWrites;

  constructor(stage: AclRecoveryStage, reason: string, writes: AclRecoveryWrites) {
    super("PostgreSQL runtime ACL recovery failed.");
    this.name = "AclRecoveryError";
    this.stage = stage;
    this.reason = safeReason(reason);
    this.writes = writes;
  }
}

// A state assertion failure, converted to a stage by the caller. Exported so
// the Persistent Beta migration tool can recognize mismatches raised by the
// shared readers.
export class AclRecoveryMismatch extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super("PostgreSQL runtime ACL recovery state mismatch.");
    this.name = "AclRecoveryMismatch";
    this.reason = safeReason(reason);
  }
}

function mismatch(reason: string): never {
  throw new AclRecoveryMismatch(reason);
}

function fail(stage: AclRecoveryStage, reason: string, writes: AclRecoveryWrites = "none"): never {
  throw new AclRecoveryError(stage, reason, writes);
}

// Error structure in the installed Prisma 7.8.0 + @prisma/adapter-neon 7.8.0:
// a failed raw query rejects with
//   PrismaClientKnownRequestError { code: "P2010", meta: { driverAdapterError } }
// where driverAdapterError is
//   DriverAdapterError { name: "DriverAdapterError", cause: { originalCode, kind, ... } }
// and cause.originalCode is the PostgreSQL SQLSTATE. Connection-level failures
// use other Prisma codes (P1000, P1001, ...) with the same meta, or arrive as
// unwrapped Node errors. The top-level message embeds the raw PostgreSQL
// message and is never read or printed here; only structured codes are used.

const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/u;
const ERROR_WALK_KEYS = ["meta", "driverAdapterError", "cause", "error"] as const;
const ERROR_WALK_LIMIT = 16;

function safeGet(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

// Bounded, cycle-safe, exception-safe walk over the nested error objects.
function errorNodes(error: unknown): object[] {
  const nodes: object[] = [];
  const queue: Array<{ value: unknown; depth: number }> = [{ value: error, depth: 0 }];
  const seen = new Set<object>();
  while (queue.length > 0 && nodes.length < ERROR_WALK_LIMIT) {
    const { value, depth } = queue.shift()!;
    if (typeof value !== "object" || value === null || seen.has(value) || depth > 4) continue;
    seen.add(value);
    nodes.push(value);
    for (const key of ERROR_WALK_KEYS) {
      const next = safeGet(value, key);
      if (next !== undefined) queue.push({ value: next, depth: depth + 1 });
    }
  }
  return nodes;
}

// The PostgreSQL SQLSTATE, taken only from a DriverAdapterError's
// cause.originalCode or from a raw PostgreSQL error (string `severity` plus a
// SQLSTATE `code`). Prisma codes such as "P2010" are never treated as SQLSTATE.
// Returns null when no valid SQLSTATE is present; it never guesses.
export function extractPostgresqlSqlstate(error: unknown): string | null {
  try {
    for (const node of errorNodes(error)) {
      if (safeGet(node, "name") === "DriverAdapterError") {
        const code = safeGet(safeGet(node, "cause"), "originalCode");
        if (typeof code === "string" && SQLSTATE_PATTERN.test(code)) return code;
      }
      const code = safeGet(node, "code");
      if (
        typeof safeGet(node, "severity") === "string" &&
        typeof code === "string" &&
        SQLSTATE_PATTERN.test(code)
      ) {
        return code;
      }
    }
  } catch {
    // fall through: no SQLSTATE
  }
  return null;
}

function categoryForSqlstate(sqlstate: string) {
  if (sqlstate === "42501") return "permission-denied";
  if (sqlstate === "55P03" || sqlstate === "40P01") return "lock-unavailable";
  if (sqlstate === "57014" || sqlstate === "25P03") return "timeout";
  if (sqlstate === "28P01" || sqlstate === "28000") return "authentication";
  if (sqlstate.startsWith("08") || ["57P01", "57P02", "57P03"].includes(sqlstate)) {
    return "connectivity";
  }
  return "database-error";
}

function categoryForSignals(error: unknown) {
  const signals = new Set<string | number>();
  for (const node of errorNodes(error)) {
    for (const key of ["code", "name", "kind", "status", "statusCode"]) {
      const signal = safeGet(node, key);
      if (typeof signal === "string" || typeof signal === "number") signals.add(signal);
    }
  }
  const has = (...values: Array<string | number>) => values.some((value) => signals.has(value));
  if (has("P1000", "AuthenticationFailed", 401, 403)) return "authentication";
  if (has("P1008", "SocketTimeout", "ETIMEDOUT", "TimeoutError", "AbortError")) return "timeout";
  if (
    has(
      "P1001",
      "P1017",
      "DatabaseNotReachable",
      "ConnectionClosed",
      "TlsConnectionError",
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
      "ECONNRESET"
    )
  ) {
    return "connectivity";
  }
  if (has("P2028")) return "transaction-api";
  return "unexpected-error";
}

export type AclRecoveryErrorClassification = Readonly<{
  category: string;
  sqlstate: string | null;
}>;

export function classifyAclRecoveryError(error: unknown): AclRecoveryErrorClassification {
  try {
    const sqlstate = extractPostgresqlSqlstate(error);
    return {
      category: sqlstate ? categoryForSqlstate(sqlstate) : categoryForSignals(error),
      sqlstate,
    };
  } catch {
    return { category: "unexpected-error", sqlstate: null };
  }
}

// Stable, sanitized reason: "<category>" or "<category>:sqlstate-<SQLSTATE>".
export function aclRecoveryErrorReason(error: unknown) {
  const { category, sqlstate } = classifyAclRecoveryError(error);
  return sqlstate ? `${category}:sqlstate-${sqlstate}` : category;
}

// Stages whose failures are reads. A thrown database/driver error there is a
// connection or query failure, not a state or identity mismatch.
const DATABASE_READ_STAGES: readonly AclRecoveryStage[] = [
  "DATABASE_CONNECT_FAILED",
  "IDENTITY_MISMATCH",
  "PREFLIGHT_STATE_MISMATCH",
  "POSTFLIGHT_FAILED",
];

function stageForThrownError(stage: AclRecoveryStage, error: unknown): AclRecoveryStage {
  if (!DATABASE_READ_STAGES.includes(stage)) return stage;
  const { category, sqlstate } = classifyAclRecoveryError(error);
  const connectionFailure =
    category === "authentication" ||
    category === "connectivity" ||
    (category === "timeout" && sqlstate === null);
  return connectionFailure ? "DATABASE_CONNECT_FAILED" : "DATABASE_QUERY_FAILED";
}

async function inStage<T>(
  stage: AclRecoveryStage,
  writes: AclRecoveryWrites,
  operation: () => Promise<T> | T
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof AclRecoveryError) throw error;
    if (error instanceof AclRecoveryMismatch) fail(stage, error.reason, writes);
    fail(stageForThrownError(stage, error), aclRecoveryErrorReason(error), writes);
  }
}

export function formatAclRecoveryFailure(error: unknown) {
  const failure =
    error instanceof AclRecoveryError
      ? error
      : { stage: "CONFIG_INVALID", reason: "unexpected-error", writes: "unknown" };
  return (
    `acl-recovery: FAIL stage=${failure.stage} reason=${failure.reason} writes=${failure.writes}` +
    (failure.writes === "unknown"
      ? " action=read-only-investigation-required"
      : "") +
    "\n"
  );
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type AclRecoveryMode = "preflight" | "rehearse" | "apply" | "postflight";

export const ACL_RECOVERY_MODES: readonly AclRecoveryMode[] = Object.freeze([
  "preflight",
  "rehearse",
  "apply",
  "postflight",
]);

export type AclRecoveryConfig = Readonly<{
  mode: AclRecoveryMode;
  endpointId: string;
  directHost: string;
}>;

const ENVIRONMENT_PREFIX = "TRIALTAB_ACL_RECOVERY_";

const PINNED_ENVIRONMENT = Object.freeze({
  TRIALTAB_ACL_RECOVERY_PROJECT_ID: ACL_RECOVERY_TARGET.projectId,
  TRIALTAB_ACL_RECOVERY_BRANCH_ID: ACL_RECOVERY_TARGET.branchId,
  TRIALTAB_ACL_RECOVERY_PARENT_BRANCH_ID: ACL_RECOVERY_TARGET.parentBranchId,
  TRIALTAB_ACL_RECOVERY_DATABASE: ACL_RECOVERY_TARGET.databaseName,
  TRIALTAB_ACL_RECOVERY_OWNER_ROLE: ACL_RECOVERY_TARGET.ownerRole,
  TRIALTAB_ACL_RECOVERY_RUNTIME_ROLE: ACL_RECOVERY_TARGET.runtimeRole,
});

export const ACL_RECOVERY_ENVIRONMENT_VARIABLES = Object.freeze([
  ...Object.keys(PINNED_ENVIRONMENT),
  "TRIALTAB_ACL_RECOVERY_ENDPOINT_ID",
  "TRIALTAB_ACL_RECOVERY_HOST",
  "TRIALTAB_ACL_RECOVERY_CONFIRM",
]);

type Environment = Readonly<Record<string, string | undefined>>;

function exactValue(environment: Environment, name: string) {
  const value = environment[name];
  if (!value || value.trim() !== value) fail("CONFIG_INVALID", `env.${name}`);
  return value;
}

export function resolveAclRecoveryConfig(
  mode: string,
  environment: Environment,
  profile: Pick<AclRepairProfile, "confirmation"> = { confirmation: ACL_RECOVERY_CONFIRMATION }
): AclRecoveryConfig {
  if (!ACL_RECOVERY_MODES.includes(mode as AclRecoveryMode)) {
    fail("CONFIG_INVALID", "mode");
  }
  // Unknown recovery variables (for example a password, URL, or API key) are
  // rejected: secrets must come only from hidden TTY input.
  for (const name of Object.keys(environment)) {
    if (
      name.startsWith(ENVIRONMENT_PREFIX) &&
      !ACL_RECOVERY_ENVIRONMENT_VARIABLES.includes(name)
    ) {
      fail("CONFIG_INVALID", "env.unexpected-variable");
    }
  }
  for (const [name, expected] of Object.entries(PINNED_ENVIRONMENT)) {
    if (exactValue(environment, name) !== expected) {
      fail("CONFIG_INVALID", `env.${name}`);
    }
  }
  if (
    FORBIDDEN_BRANCH_IDS.includes(environment.TRIALTAB_ACL_RECOVERY_BRANCH_ID ?? "")
  ) {
    fail("CONFIG_INVALID", "env.TRIALTAB_ACL_RECOVERY_BRANCH_ID");
  }

  const endpointId = exactValue(environment, "TRIALTAB_ACL_RECOVERY_ENDPOINT_ID");
  const directHost = exactValue(environment, "TRIALTAB_ACL_RECOVERY_HOST");
  if (
    !/^ep-[a-z0-9-]+$/u.test(endpointId) ||
    endpointId.endsWith("-pooler") ||
    !/^ep-[a-z0-9-]+(\.[a-z0-9-]+)+\.neon\.tech$/u.test(directHost) ||
    directHost.split(".")[0] !== endpointId ||
    directHost.includes("-pooler")
  ) {
    fail("CONFIG_INVALID", "env.endpoint");
  }

  const confirmation = environment.TRIALTAB_ACL_RECOVERY_CONFIRM;
  if (mode === "rehearse" || mode === "apply") {
    if (confirmation !== profile.confirmation) {
      fail("CONFIG_INVALID", "env.TRIALTAB_ACL_RECOVERY_CONFIRM");
    }
  } else if (confirmation !== undefined) {
    // Read-only modes must not carry a write confirmation.
    fail("CONFIG_INVALID", "env.TRIALTAB_ACL_RECOVERY_CONFIRM-not-allowed");
  }

  return Object.freeze({ mode: mode as AclRecoveryMode, endpointId, directHost });
}

export type AclRecoverySecrets = Readonly<{ ownerPassword: string; neonApiKey: string }>;

function assertSecret(value: string, reason: string) {
  if (!value || /[\s\u0000-\u001f\u007f]/u.test(value) || value.length > 512) {
    fail("CONFIG_INVALID", reason);
  }
}

export function ownerConnectionString(
  config: AclRecoveryConfig,
  ownerPassword: string
) {
  return (
    `postgresql://${ACL_RECOVERY_TARGET.ownerRole}:${encodeURIComponent(ownerPassword)}` +
    `@${config.directHost}/${ACL_RECOVERY_TARGET.databaseName}?sslmode=require`
  );
}

// ---------------------------------------------------------------------------
// Neon control-plane verification
// ---------------------------------------------------------------------------

const NEON_API = "https://console.neon.tech/api/v2";

async function neonGet(
  path: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  stage: AclRecoveryStage
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(`${NEON_API}${path}`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    fail(stage, aclRecoveryErrorReason(error));
  }
  if (!response.ok) {
    fail(stage, response.status === 401 || response.status === 403 ? "authentication" : `http-${response.status}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    fail(stage, "invalid-response");
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    fail(stage, "invalid-response");
  }
  return payload as Record<string, unknown>;
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function verifyNeonBranch(
  apiKey: string,
  fetchImpl: typeof fetch = fetch
) {
  const stage = "NEON_BRANCH_VERIFICATION_FAILED";
  const payload = await neonGet(
    `/projects/${ACL_RECOVERY_TARGET.projectId}/branches/${ACL_RECOVERY_TARGET.branchId}`,
    apiKey,
    fetchImpl,
    stage
  );
  const branch = plainObject(payload.branch);
  if (!branch) fail(stage, "invalid-response");
  if (branch.id !== ACL_RECOVERY_TARGET.branchId) fail(stage, "branch-id");
  if (branch.project_id !== ACL_RECOVERY_TARGET.projectId) fail(stage, "project-id");
  if (branch.parent_id !== ACL_RECOVERY_TARGET.parentBranchId) fail(stage, "parent-id");
}

export async function verifyNeonEndpoint(
  config: AclRecoveryConfig,
  apiKey: string,
  fetchImpl: typeof fetch = fetch
) {
  const stage = "NEON_ENDPOINT_VERIFICATION_FAILED";
  const payload = await neonGet(
    `/projects/${ACL_RECOVERY_TARGET.projectId}/branches/${ACL_RECOVERY_TARGET.branchId}/endpoints`,
    apiKey,
    fetchImpl,
    stage
  );
  if (!Array.isArray(payload.endpoints)) fail(stage, "invalid-response");
  const endpoints = payload.endpoints.map(plainObject);
  if (endpoints.some((endpoint) => endpoint === null)) fail(stage, "invalid-response");
  for (const endpoint of endpoints) {
    if (
      endpoint!.branch_id !== ACL_RECOVERY_TARGET.branchId ||
      endpoint!.project_id !== ACL_RECOVERY_TARGET.projectId
    ) {
      fail(stage, "foreign-endpoint");
    }
  }
  const matches = endpoints.filter((endpoint) => endpoint!.id === config.endpointId);
  if (matches.length !== 1) fail(stage, "endpoint-not-found");
  const endpoint = matches[0]!;
  if (endpoint.host !== config.directHost) fail(stage, "endpoint-host");
  if (endpoint.type !== "read_write") fail(stage, "endpoint-type");
}

// ---------------------------------------------------------------------------
// Catalog, ACL, privilege, and data snapshot queries
// ---------------------------------------------------------------------------

function normalizedAclSql(aclExpression: string, defaultKind: string, ownerExpression: string) {
  return `COALESCE((
      SELECT string_agg("entry"."value", ',' ORDER BY "entry"."value" COLLATE "C")
      FROM (
        SELECT format('%s|%s|%s|%s',
          CASE WHEN "item"."grantee" = 0 THEN 'PUBLIC'
               ELSE pg_catalog.pg_get_userbyid("item"."grantee")::text END,
          pg_catalog.pg_get_userbyid("item"."grantor")::text,
          "item"."privilege_type",
          CASE WHEN "item"."is_grantable" THEN 'grantable' ELSE 'plain' END) AS "value"
        FROM pg_catalog.aclexplode(
          COALESCE(${aclExpression}, pg_catalog.acldefault(${defaultKind}, ${ownerExpression}))
        ) AS "item"
      ) AS "entry"
    ), '')`;
}

function privilegeColumns(roleExpression: string, relationExpression: string) {
  const table = ACL_RECOVERY_TABLE_PRIVILEGES.map(
    (privilege) =>
      `pg_catalog.has_table_privilege(${roleExpression}, ${relationExpression}, '${privilege}') AS "${privilege.toLowerCase()}"`
  );
  const column = ["SELECT", "INSERT", "UPDATE", "REFERENCES"].map(
    (privilege) =>
      `pg_catalog.has_any_column_privilege(${roleExpression}, ${relationExpression}, '${privilege}') AS "any_column_${privilege.toLowerCase()}"`
  );
  return [...table, ...column].join(",\n    ");
}

export const ACL_RECOVERY_QUERIES = Object.freeze({
  server: `SELECT
    current_setting('server_version_num')::int AS "server_version_num",
    current_database()::text AS "database_name",
    current_user::text AS "role_name",
    session_user::text AS "session_role"`,

  identity: POSTGRESQL_DATABASE_IDENTITY_QUERY,

  readOnlyCheck: "SHOW transaction_read_only",

  // NULL until the transaction performs a write. A read-only verification
  // transaction must never see an assigned ID: one would mean the pooled
  // connection was still inside an earlier, unfinished write transaction.
  transactionId: `SELECT (pg_catalog.pg_current_xact_id_if_assigned() IS NULL) AS "no_transaction_id"`,

  catalog: `SELECT
    (SELECT string_agg("tablename"::text, ',' ORDER BY "tablename" COLLATE "C")
       FROM "pg_catalog"."pg_tables" WHERE "schemaname" = 'public') AS "tables",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_indexes"
       WHERE "schemaname" = 'public' AND "tablename" <> '_prisma_migrations') AS "application_index_count",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_indexes"
       WHERE "schemaname" = 'public' AND "tablename" = '_prisma_migrations') AS "migration_index_count",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_constraint" AS "constraint"
       JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "constraint"."connamespace"
       WHERE "namespace"."nspname" = 'public' AND "constraint"."contype" = 'f') AS "foreign_key_count",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_type" AS "type"
       JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "type"."typnamespace"
       WHERE "namespace"."nspname" = 'public' AND "type"."typtype" = 'e') AS "enum_count",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_constraint" AS "constraint"
       JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "constraint"."connamespace"
       WHERE "namespace"."nspname" = 'public' AND "constraint"."contype" = 'c') AS "check_count"`,

  migrations: `SELECT
    "migration_name"::text AS "name",
    "checksum"::text AS "checksum",
    ("finished_at" IS NOT NULL) AS "finished",
    ("rolled_back_at" IS NULL) AS "not_rolled_back",
    "applied_steps_count"::int AS "applied_steps"
  FROM "public"."_prisma_migrations"
  ORDER BY "started_at" ASC, "migration_name" COLLATE "C" ASC`,

  // Every relation in the public schema, with its owner and normalized ACL
  // (a NULL ACL is expanded to the owner default so it compares semantically).
  relationAcls: `SELECT
    "class"."relname"::text AS "relation",
    "class"."relkind"::text AS "kind",
    pg_catalog.pg_get_userbyid("class"."relowner")::text AS "owner",
    ("class"."relacl" IS NOT NULL) AS "explicit_acl",
    ${normalizedAclSql(
      '"class"."relacl"',
      `CASE WHEN "class"."relkind" = 'S' THEN 's'::"char" ELSE 'r'::"char" END`,
      '"class"."relowner"'
    )} AS "acl"
  FROM "pg_catalog"."pg_class" AS "class"
  JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
  WHERE "namespace"."nspname" = 'public' AND "class"."relkind" IN ('r', 'p', 'v', 'm', 'S', 'f')
  ORDER BY "class"."relname" COLLATE "C" ASC`,

  // Schema ACL, database ACL, default ACLs, column ACLs, and the runtime
  // role's memberships. $1 = runtime role.
  otherAcls: `SELECT "scope", "object", "acl" FROM (
    SELECT 'namespace'::text AS "scope", "namespace"."nspname"::text AS "object",
      ${normalizedAclSql('"namespace"."nspacl"', `'n'::"char"`, '"namespace"."nspowner"')} AS "acl"
    FROM "pg_catalog"."pg_namespace" AS "namespace" WHERE "namespace"."nspname" = 'public'
    UNION ALL
    SELECT 'database'::text, "database"."datname"::text,
      ${normalizedAclSql('"database"."datacl"', `'d'::"char"`, '"database"."datdba"')}
    FROM "pg_catalog"."pg_database" AS "database" WHERE "database"."datname" = current_database()
    UNION ALL
    SELECT 'default'::text,
      format('%s|%s|%s', pg_catalog.pg_get_userbyid("default"."defaclrole"),
        COALESCE("defaultNamespace"."nspname"::text, '*'), "default"."defaclobjtype"),
      COALESCE("default"."defaclacl"::text, '')
    FROM "pg_catalog"."pg_default_acl" AS "default"
    LEFT JOIN "pg_catalog"."pg_namespace" AS "defaultNamespace"
      ON "defaultNamespace"."oid" = "default"."defaclnamespace"
    UNION ALL
    SELECT 'column'::text, format('%s.%s', "class"."relname", "attribute"."attname"),
      "attribute"."attacl"::text
    FROM "pg_catalog"."pg_attribute" AS "attribute"
    JOIN "pg_catalog"."pg_class" AS "class" ON "class"."oid" = "attribute"."attrelid"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public' AND "attribute"."attacl" IS NOT NULL
      AND "attribute"."attnum" > 0 AND NOT "attribute"."attisdropped"
    UNION ALL
    SELECT 'membership'::text,
      format('%s>%s', pg_catalog.pg_get_userbyid("member"."roleid"), pg_catalog.pg_get_userbyid("member"."member")),
      format('admin=%s,inherit=%s,set=%s,grantor=%s', "member"."admin_option", "member"."inherit_option",
        "member"."set_option", pg_catalog.pg_get_userbyid("member"."grantor"))
    FROM "pg_catalog"."pg_auth_members" AS "member"
    WHERE "member"."member" = (SELECT "oid" FROM "pg_catalog"."pg_roles" WHERE "rolname" = $1::name)
       OR "member"."roleid" = (SELECT "oid" FROM "pg_catalog"."pg_roles" WHERE "rolname" = $1::name)
  ) AS "entries"
  ORDER BY "scope" COLLATE "C", "object" COLLATE "C", "acl" COLLATE "C"`,

  // The complete effective table privilege matrix for one role ($1) across
  // every public table, including MAINTAIN and any column-level grant.
  matrix: `SELECT
    "class"."relname"::text AS "table_name",
    ${privilegeColumns("$1::name", '"class"."oid"')}
  FROM "pg_catalog"."pg_class" AS "class"
  JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
  WHERE "namespace"."nspname" = 'public' AND "class"."relkind" IN ('r', 'p')
  ORDER BY "class"."relname" COLLATE "C" ASC`,

  // Runtime role attributes in the exact shape of the runtime-role contract.
  attributes: `SELECT
    "role"."rolname"::text AS "role_name",
    "role"."rolcanlogin" AS "can_login",
    "role"."rolinherit" AS "inherit",
    "role"."rolsuper" AS "superuser",
    "role"."rolcreatedb" AS "create_database",
    "role"."rolcreaterole" AS "create_role",
    "role"."rolreplication" AS "replication",
    "role"."rolbypassrls" AS "bypass_rls",
    COALESCE((
      SELECT pg_catalog.pg_has_role("role"."oid", "admin"."oid", 'MEMBER')
      FROM "pg_catalog"."pg_roles" AS "admin" WHERE "admin"."rolname" = 'neon_superuser'
    ), FALSE) AS "neon_superuser_member",
    pg_catalog.has_database_privilege("role"."oid", current_database()::text, 'CONNECT') AS "database_connect",
    pg_catalog.has_database_privilege("role"."oid", current_database()::text, 'TEMPORARY') AS "database_temporary",
    pg_catalog.has_database_privilege("role"."oid", current_database()::text, 'CREATE') AS "database_create",
    pg_catalog.has_schema_privilege("role"."oid", 'public', 'USAGE') AS "schema_usage",
    pg_catalog.has_schema_privilege("role"."oid", 'public', 'CREATE') AS "schema_create"
  FROM "pg_catalog"."pg_roles" AS "role"
  WHERE "role"."rolname" = $1::name`,
});

export function aclRecoveryDataQuery(table: string) {
  if (!ACL_RECOVERY_DATA_TABLES.includes(table) || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(table)) {
    mismatch("data.table-not-allowlisted");
  }
  return `SELECT COUNT(*)::text AS "row_count",
    md5(COALESCE(string_agg("row"::text, E'\\n' ORDER BY ("row"::text) COLLATE "C"), '')) AS "fingerprint"
  FROM "public"."${table}" AS "row"`;
}

// Deterministic row-text output for fingerprints, independent of session defaults.
const SESSION_SETTINGS = Object.freeze([
  "SET LOCAL TimeZone = 'UTC'",
  "SET LOCAL DateStyle = 'ISO, YMD'",
  "SET LOCAL IntervalStyle = 'postgres'",
  "SET LOCAL extra_float_digits = 1",
  "SET LOCAL bytea_output = 'hex'",
  "SET LOCAL statement_timeout = '30s'",
]);

const WRITE_SETTINGS = Object.freeze([
  ...SESSION_SETTINGS,
  "SET LOCAL lock_timeout = '5s'",
  "SET LOCAL idle_in_transaction_session_timeout = '60s'",
]);

const TRANSACTION_OPTIONS = Object.freeze({ maxWait: 15_000, timeout: 120_000 });

// Sent by rehearse, inside its write transaction, after every check passes.
export const ACL_RECOVERY_REHEARSAL_ROLLBACK = "ROLLBACK";

// Shared with scripts/postgresql/persistent-beta-migration.ts (read-only use).
export const ACL_RECOVERY_WRITE_SETTINGS = WRITE_SETTINGS;
export const ACL_RECOVERY_TRANSACTION_OPTIONS = TRANSACTION_OPTIONS;

// ---------------------------------------------------------------------------
// State model
// ---------------------------------------------------------------------------

export type AclRecoveryMatrixRow = PostgresqlRuntimeRoleTablePrivilegeRow & {
  any_column_select: boolean;
  any_column_insert: boolean;
  any_column_update: boolean;
  any_column_references: boolean;
};

export type AclRecoveryState = {
  server: {
    server_version_num: number;
    database_name: string;
    role_name: string;
    session_role: string;
  };
  identity: PostgresqlDatabaseIdentityRow;
  catalog: {
    tables: string;
    application_index_count: number;
    migration_index_count: number;
    foreign_key_count: number;
    enum_count: number;
    check_count: number;
  };
  migrations: Array<{
    name: string;
    checksum: string;
    finished: boolean;
    not_rolled_back: boolean;
    applied_steps: number;
  }>;
  data: Record<string, { row_count: string; fingerprint: string }>;
  relationAcls: Array<{
    relation: string;
    kind: string;
    owner: string;
    explicit_acl: boolean;
    acl: string;
  }>;
  otherAcls: Array<{ scope: string; object: string; acl: string }>;
  runtimeMatrix: AclRecoveryMatrixRow[];
  ownerMatrix: AclRecoveryMatrixRow[];
  runtimeAttributes: PostgresqlRuntimeRoleAttributeRow;
};

export type AclRecoveryQueryClient = {
  $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<unknown>;
};

export type AclRecoveryDatabase = AclRecoveryQueryClient & {
  $transaction<T>(
    operation: (transaction: AclRecoveryQueryClient) => Promise<T>,
    options?: { maxWait?: number; timeout?: number }
  ): Promise<T>;
  $disconnect(): Promise<void>;
};

function single<T>(rows: T[], reason: string): T {
  if (!Array.isArray(rows) || rows.length !== 1) mismatch(reason);
  return rows[0] as T;
}

// Plain JSON round-trip so live rows and baseline rows compare identically.
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function readAclRecoveryState(
  client: AclRecoveryQueryClient
): Promise<AclRecoveryState> {
  const { runtimeRole, ownerRole } = ACL_RECOVERY_TARGET;
  const q = ACL_RECOVERY_QUERIES;
  const server = single(await client.$queryRawUnsafe<AclRecoveryState["server"][]>(q.server), "server");
  const identity = single(
    await client.$queryRawUnsafe<PostgresqlDatabaseIdentityRow[]>(q.identity),
    "identity"
  );
  const catalog = single(await client.$queryRawUnsafe<AclRecoveryState["catalog"][]>(q.catalog), "catalog");
  const migrations = await client.$queryRawUnsafe<AclRecoveryState["migrations"]>(q.migrations);
  const relationAcls = await client.$queryRawUnsafe<AclRecoveryState["relationAcls"]>(q.relationAcls);
  const otherAcls = await client.$queryRawUnsafe<AclRecoveryState["otherAcls"]>(q.otherAcls, runtimeRole);
  const runtimeMatrix = await client.$queryRawUnsafe<AclRecoveryMatrixRow[]>(q.matrix, runtimeRole);
  const ownerMatrix = await client.$queryRawUnsafe<AclRecoveryMatrixRow[]>(q.matrix, ownerRole);
  const runtimeAttributes = single(
    await client.$queryRawUnsafe<PostgresqlRuntimeRoleAttributeRow[]>(q.attributes, runtimeRole),
    "runtime.attributes"
  );
  const data: AclRecoveryState["data"] = {};
  for (const table of ACL_RECOVERY_DATA_TABLES) {
    data[table] = single(
      await client.$queryRawUnsafe<Array<{ row_count: string; fingerprint: string }>>(
        aclRecoveryDataQuery(table)
      ),
      `data.${table}`
    );
  }
  return plain({
    server,
    identity,
    catalog,
    migrations,
    data,
    relationAcls,
    otherAcls,
    runtimeMatrix,
    ownerMatrix,
    runtimeAttributes,
  });
}

async function assertNoTransactionId(transaction: AclRecoveryQueryClient, when: string) {
  const row = single(
    await transaction.$queryRawUnsafe<Array<{ no_transaction_id: boolean }>>(
      ACL_RECOVERY_QUERIES.transactionId
    ),
    "read-only"
  );
  if (row.no_transaction_id !== true) mismatch(`read-only.transaction-id-assigned-${when}`);
}

// Reads the state in a READ ONLY transaction that always ends with ROLLBACK,
// never COMMIT. Before any state query it proves that no transaction ID is
// assigned, so it cannot be running inside a leftover write transaction on a
// reused pooled connection. If it were, the thrown error makes Prisma send
// ROLLBACK, which discards that leftover transaction instead of committing it.
//
// `read` defaults to this tool's state reader; the Persistent Beta migration
// tool passes its own reader and keeps every other guarantee unchanged.
export async function readAclRecoveryStateReadOnly<T = AclRecoveryState>(
  database: AclRecoveryDatabase,
  read: (transaction: AclRecoveryQueryClient) => Promise<T> = readAclRecoveryState as unknown as (
    transaction: AclRecoveryQueryClient
  ) => Promise<T>,
  // "repeatable-read" makes every query in the snapshot see one consistent
  // database state. The default keeps this tool's reviewed behaviour.
  options: Readonly<{ isolation?: "read-committed" | "repeatable-read" }> = {}
): Promise<T> {
  const readOnlyRollback = new Error("read-only verification rollback");
  let captured: T | null = null;
  try {
    await database.$transaction(async (transaction) => {
      await transaction.$executeRawUnsafe(
        options.isolation === "repeatable-read"
          ? "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"
          : "SET TRANSACTION READ ONLY"
      );
      await assertNoTransactionId(transaction, "before");
      const readOnly = single(
        await transaction.$queryRawUnsafe<Array<{ transaction_read_only: string }>>(
          ACL_RECOVERY_QUERIES.readOnlyCheck
        ),
        "read-only"
      );
      if (String(readOnly.transaction_read_only).toLowerCase() !== "on") mismatch("read-only");
      for (const statement of SESSION_SETTINGS) await transaction.$executeRawUnsafe(statement);
      const state = await read(transaction);
      await assertNoTransactionId(transaction, "after");
      captured = state;
      throw readOnlyRollback;
    }, TRANSACTION_OPTIONS);
  } catch (error) {
    if (error === readOnlyRollback && captured !== null) return captured;
    throw error;
  }
  // The callback always throws, so Prisma never reaches COMMIT.
  return mismatch("read-only.unexpected-commit");
}

// ---------------------------------------------------------------------------
// State assertions
// ---------------------------------------------------------------------------

function matrixRow(rows: AclRecoveryMatrixRow[], table: string, reason: string) {
  const matches = rows.filter((row) => row.table_name === table);
  if (matches.length !== 1) mismatch(reason);
  return matches[0]!;
}

function heldPrivileges(row: AclRecoveryMatrixRow) {
  return ACL_RECOVERY_TABLE_PRIVILEGES.filter(
    (privilege) => row[privilege.toLowerCase() as keyof AclRecoveryMatrixRow] === true
  );
}

function runtimeEntries(acl: string) {
  return acl
    .split(",")
    .filter((entry) => entry.startsWith(`${ACL_RECOVERY_TARGET.runtimeRole}|`))
    .sort();
}

function nonRuntimeEntries(acl: string) {
  return acl
    .split(",")
    .filter((entry) => entry !== "" && !entry.startsWith(`${ACL_RECOVERY_TARGET.runtimeRole}|`))
    .sort();
}

function expectedRuntimeRow(table: string): Record<string, boolean> {
  const expected =
    table === MIGRATIONS_TABLE
      ? []
      : (POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES[
          table as keyof typeof POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES
        ] as readonly string[]);
  return Object.fromEntries(
    ACL_RECOVERY_TABLE_PRIVILEGES.map((privilege) => [
      privilege.toLowerCase(),
      expected.includes(privilege),
    ])
  );
}

// Invariants that must hold in every phase (before, inside, and after repair).
export function assertAclRecoveryInvariants(state: AclRecoveryState) {
  const { server, catalog, migrations, data } = state;
  if (!server || typeof server.server_version_num !== "number") mismatch("server");
  if (server.server_version_num < MINIMUM_SERVER_VERSION_NUM) mismatch("server.version");
  if (
    server.database_name !== ACL_RECOVERY_TARGET.databaseName ||
    server.role_name !== ACL_RECOVERY_TARGET.ownerRole ||
    server.session_role !== ACL_RECOVERY_TARGET.ownerRole
  ) {
    mismatch("server.session");
  }

  try {
    assertPostgresqlDatabaseIdentityRow(
      state.identity,
      {
        databaseName: ACL_RECOVERY_TARGET.databaseName,
        branchId: ACL_RECOVERY_TARGET.branchId,
        dataPartition: ACL_RECOVERY_TARGET.dataPartition,
      },
      ACL_RECOVERY_TARGET.ownerRole
    );
  } catch {
    mismatch("identity.marker");
  }

  if (!catalog || catalog.tables !== ACL_RECOVERY_DATA_TABLES.join(",")) mismatch("catalog.tables");
  for (const [key, expected] of Object.entries(ACL_RECOVERY_EXPECTED_CATALOG)) {
    if (catalog[key as keyof typeof ACL_RECOVERY_EXPECTED_CATALOG] !== expected) {
      mismatch(`catalog.${key}`);
    }
  }

  if (!Array.isArray(migrations) || migrations.length !== ACL_RECOVERY_MIGRATIONS.length) {
    mismatch("migrations.count");
  }
  ACL_RECOVERY_MIGRATIONS.forEach((expected, index) => {
    const actual = migrations[index]!;
    if (actual.name !== expected.name) mismatch(`migrations.${index}.name`);
    if (actual.checksum !== expected.checksum) mismatch(`migrations.${index}.checksum`);
    if (actual.finished !== true || actual.not_rolled_back !== true) {
      mismatch(`migrations.${index}.status`);
    }
  });

  if (
    !data ||
    JSON.stringify(Object.keys(data).sort()) !== JSON.stringify([...ACL_RECOVERY_DATA_TABLES])
  ) {
    mismatch("data.tables");
  }
  if (data[ACL_RECOVERY_TARGET.table]?.row_count !== String(ACL_RECOVERY_EXPECTED_ROLE_GRANT_COUNT)) {
    mismatch("data.TournamentRoleGrant.count");
  }
  if (data[MIGRATIONS_TABLE]?.row_count !== String(ACL_RECOVERY_MIGRATIONS.length)) {
    mismatch("data._prisma_migrations.count");
  }

  if (!Array.isArray(state.relationAcls)) mismatch("acl.relations");
  const relations = state.relationAcls.map(({ relation }) => relation);
  if (new Set(relations).size !== relations.length) mismatch("acl.relations");
  for (const table of ACL_RECOVERY_DATA_TABLES) {
    if (!relations.includes(table)) mismatch(`acl.${table}.missing`);
  }
  const target = state.relationAcls.find(({ relation }) => relation === ACL_RECOVERY_TARGET.table)!;
  if (target.kind !== "r" || target.owner !== ACL_RECOVERY_TARGET.ownerRole) {
    mismatch("acl.TournamentRoleGrant.owner");
  }
  if (state.relationAcls.some(({ owner }) => owner === ACL_RECOVERY_TARGET.runtimeRole)) {
    mismatch("acl.runtime-owns-relation");
  }
  if (!Array.isArray(state.otherAcls)) mismatch("acl.other");

  // The runtime matrix on every table except TournamentRoleGrant must already
  // be exactly the runtime-role contract, with no MAINTAIN anywhere.
  if (!Array.isArray(state.runtimeMatrix) || !Array.isArray(state.ownerMatrix)) mismatch("matrix");
  const matrixTables = state.runtimeMatrix.map(({ table_name }) => table_name);
  if (JSON.stringify(matrixTables) !== JSON.stringify([...ACL_RECOVERY_DATA_TABLES])) {
    mismatch("runtime.matrix.tables");
  }
  if (
    JSON.stringify(state.ownerMatrix.map(({ table_name }) => table_name)) !==
    JSON.stringify([...ACL_RECOVERY_DATA_TABLES])
  ) {
    mismatch("owner.matrix.tables");
  }
  for (const row of state.runtimeMatrix) {
    if (row.table_name === ACL_RECOVERY_TARGET.table) continue;
    const expected = expectedRuntimeRow(row.table_name);
    for (const [privilege, granted] of Object.entries(expected)) {
      if (row[privilege as keyof AclRecoveryMatrixRow] !== granted) {
        mismatch(`runtime.matrix.${row.table_name}`);
      }
    }
  }
  const contractCandidate = {
    role: state.runtimeAttributes,
    tablePrivileges: state.runtimeMatrix.map((row) =>
      row.table_name === ACL_RECOVERY_TARGET.table
        ? { ...row, ...expectedRuntimeRow(row.table_name) }
        : row
    ),
  };
  try {
    assertPostgresqlRuntimeRolePrivileges(
      contractCandidate,
      POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES
    );
  } catch {
    mismatch("runtime.contract");
  }
}

function targetRuntimeRow(state: AclRecoveryState) {
  return matrixRow(state.runtimeMatrix, ACL_RECOVERY_TARGET.table, "runtime.matrix.TournamentRoleGrant");
}

function targetRelationAcl(state: AclRecoveryState) {
  return state.relationAcls.find(({ relation }) => relation === ACL_RECOVERY_TARGET.table)!;
}

export function isAclRecoveryRepaired(state: AclRecoveryState) {
  try {
    assertAclRecoveryRepairedState(state);
    return true;
  } catch {
    return false;
  }
}

// Before repair: the runtime role holds nothing at all on TournamentRoleGrant.
export function assertAclRecoveryPreRepairState(state: AclRecoveryState) {
  assertAclRecoveryInvariants(state);
  const row = targetRuntimeRow(state);
  const anyHeld =
    heldPrivileges(row).length > 0 ||
    row.any_column_select ||
    row.any_column_insert ||
    row.any_column_update ||
    row.any_column_references;
  if (anyHeld) {
    mismatch(isAclRecoveryRepaired(state) ? "already-repaired" : "runtime.TournamentRoleGrant.pre-not-empty");
  }
  if (runtimeEntries(targetRelationAcl(state).acl).length > 0) {
    mismatch("acl.TournamentRoleGrant.pre-runtime-entry");
  }
}

// After repair: exactly SELECT, INSERT, DELETE; nothing else, no grant option.
export function assertAclRecoveryRepairedState(state: AclRecoveryState) {
  assertAclRecoveryInvariants(state);
  const row = targetRuntimeRow(state);
  if (JSON.stringify(heldPrivileges(row)) !== JSON.stringify(["SELECT", "INSERT", "DELETE"])) {
    mismatch("runtime.TournamentRoleGrant.post-privileges");
  }
  if (
    row.any_column_select !== true ||
    row.any_column_insert !== true ||
    row.any_column_update !== false ||
    row.any_column_references !== false
  ) {
    mismatch("runtime.TournamentRoleGrant.post-column-privileges");
  }
  if (
    JSON.stringify(runtimeEntries(targetRelationAcl(state).acl)) !==
    JSON.stringify([...ACL_RECOVERY_EXPECTED_RUNTIME_ENTRIES])
  ) {
    mismatch("acl.TournamentRoleGrant.post-runtime-entry");
  }
  try {
    assertPostgresqlRuntimeRolePrivileges(
      {
        role: state.runtimeAttributes,
        tablePrivileges: state.runtimeMatrix,
      },
      POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES
    );
  } catch {
    mismatch("runtime.contract");
  }
}

function labelFor(item: unknown, index: number) {
  const record = plainObject(item);
  for (const key of ["relation", "table_name", "name", "object"]) {
    if (record && typeof record[key] === "string") return String(record[key]);
  }
  return String(index);
}

// The first path at which two JSON values differ, or null when identical.
export function firstAclRecoveryDifference(a: unknown, b: unknown, path = ""): string | null {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}.length`;
    for (let index = 0; index < a.length; index += 1) {
      const difference = firstAclRecoveryDifference(a[index], b[index], `${path}.${labelFor(a[index], index)}`);
      if (difference) return difference;
    }
    return null;
  }
  const left = plainObject(a);
  const right = plainObject(b);
  if (left && right) {
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    for (const key of keys) {
      if (!(key in left) || !(key in right)) return `${path}.${key}`;
      const difference = firstAclRecoveryDifference(left[key], right[key], `${path}.${key}`);
      if (difference) return difference;
    }
    return null;
  }
  return Object.is(a, b) ? null : path || ".";
}

function maskTargetAcl(state: AclRecoveryState) {
  const masked = plain(state);
  masked.relationAcls = masked.relationAcls.map((entry) =>
    entry.relation === ACL_RECOVERY_TARGET.table
      ? { ...entry, explicit_acl: false, acl: nonRuntimeEntries(entry.acl).join(",") }
      : entry
  );
  masked.runtimeMatrix = masked.runtimeMatrix.filter(
    ({ table_name }) => table_name !== ACL_RECOVERY_TARGET.table
  );
  return masked;
}

// Everything except the runtime role's own ACL entries on TournamentRoleGrant
// (and the resulting runtime privileges on that one table) must be identical:
// migrations, data, marker, catalog, every other relation ACL, column ACLs,
// schema/database/default ACLs, role memberships, the owner's effective
// matrix (including on TournamentRoleGrant), and runtime role attributes.
export function assertOnlyTargetAclChanged(baseline: AclRecoveryState, current: AclRecoveryState) {
  const difference = firstAclRecoveryDifference(maskTargetAcl(baseline), maskTargetAcl(current));
  if (difference) mismatch(`unchanged${difference}`);
}

export function assertAclRecoveryStatesEqual(expected: AclRecoveryState, actual: AclRecoveryState) {
  const difference = firstAclRecoveryDifference(expected, actual);
  if (difference) mismatch(`unchanged${difference}`);
}

// The owner's privileges on TournamentRoleGrant. A pre-7b87dc3 harness run
// could have revoked UPDATE/TRUNCATE/REFERENCES/TRIGGER from the owner. This
// tool reports that but deliberately never changes the owner's ACL.
export function ownerTargetPrivileges(state: AclRecoveryState) {
  const row = matrixRow(state.ownerMatrix, ACL_RECOVERY_TARGET.table, "owner.matrix.TournamentRoleGrant");
  const held = heldPrivileges(row);
  return {
    held,
    missing: ACL_RECOVERY_TABLE_PRIVILEGES.filter((privilege) => !held.includes(privilege)),
  };
}

// ---------------------------------------------------------------------------
// Owner ACL repair (B.6.9 follow-up)
// ---------------------------------------------------------------------------
//
// Root cause: every migration-acceptance harness version before 7b87dc3 passed
// the owner role to applyRuntimeGrantAcl and therefore executed
//   REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON "TournamentRoleGrant" FROM "neondb_owner"
// leaving the owner's ACL entry with only SELECT, INSERT, DELETE, MAINTAIN.
// UPDATE still works effectively through role membership, but is missing from
// the ACL entry. The repair restores the full owner default with one GRANT and
// changes nothing else: the runtime role's entries and privileges must be
// byte-for-byte identical before and after.

const OWNER_IDENTIFIER = `"${ACL_RECOVERY_TARGET.ownerRole}"`;

export const OWNER_ACL_REPAIR_STATEMENT =
  `GRANT UPDATE, TRUNCATE, REFERENCES, TRIGGER ON TABLE ${TABLE_IDENTIFIER} TO ${OWNER_IDENTIFIER}`;

export const OWNER_ACL_REPAIR_CONFIRMATION =
  `OWNER-ACL-REPAIR:${ACL_RECOVERY_TARGET.ownerRole}:${ACL_RECOVERY_TARGET.table}` +
  `@${ACL_RECOVERY_TARGET.databaseName}@${ACL_RECOVERY_TARGET.branchId}`;

// Observed pre-repair state: ACL entry and effective privileges differ.
export const OWNER_PRE_REPAIR_ACL_ENTRY = Object.freeze(["SELECT", "INSERT", "DELETE", "MAINTAIN"]);
export const OWNER_PRE_REPAIR_EFFECTIVE = Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE", "MAINTAIN"]);

function ownerAclEntries(privileges: readonly string[]) {
  return privileges.map(
    (privilege) => `${ACL_RECOVERY_TARGET.ownerRole}|${ACL_RECOVERY_TARGET.ownerRole}|${privilege}|plain`
  );
}

function ownerEntriesOf(acl: string) {
  return acl
    .split(",")
    .filter((entry) => entry.startsWith(`${ACL_RECOVERY_TARGET.ownerRole}|`))
    .sort();
}

// The complete normalized TournamentRoleGrant ACL: the owner entries plus the
// already-repaired runtime entries, and nothing else (no PUBLIC, no other
// grantee, no grant option).
export function ownerRepairTargetAcl(ownerPrivileges: readonly string[]) {
  return [...ownerAclEntries(ownerPrivileges), ...ACL_RECOVERY_EXPECTED_RUNTIME_ENTRIES].sort().join(",");
}

const FULL_OWNER_ENTRIES = JSON.stringify(ownerAclEntries(ACL_RECOVERY_TABLE_PRIVILEGES).sort());

// The owner must already hold all eight privileges, effectively and in its
// ACL entry, on every other application table.
function assertOwnerFullOnOtherTables(state: AclRecoveryState) {
  for (const row of state.ownerMatrix) {
    if (row.table_name === ACL_RECOVERY_TARGET.table) continue;
    if (heldPrivileges(row).length !== ACL_RECOVERY_TABLE_PRIVILEGES.length) {
      mismatch(`owner.matrix.${row.table_name}`);
    }
  }
  for (const entry of state.relationAcls) {
    if (entry.relation === ACL_RECOVERY_TARGET.table || !ACL_RECOVERY_DATA_TABLES.includes(entry.relation)) {
      continue;
    }
    if (JSON.stringify(ownerEntriesOf(entry.acl)) !== FULL_OWNER_ENTRIES) {
      mismatch(`owner.acl.${entry.relation}`);
    }
  }
}

function ownerTargetRow(state: AclRecoveryState) {
  return matrixRow(state.ownerMatrix, ACL_RECOVERY_TARGET.table, "owner.matrix.TournamentRoleGrant");
}

export function assertOwnerAclPreRepairState(state: AclRecoveryState) {
  // The runtime repair must already be exact; this repair never touches it.
  assertAclRecoveryRepairedState(state);
  assertOwnerFullOnOtherTables(state);
  const acl = targetRelationAcl(state);
  if (acl.explicit_acl !== true) mismatch("owner.TournamentRoleGrant.pre-acl-not-explicit");
  if (JSON.stringify(ownerEntriesOf(acl.acl)) === FULL_OWNER_ENTRIES) mismatch("already-repaired");
  if (acl.acl !== ownerRepairTargetAcl(OWNER_PRE_REPAIR_ACL_ENTRY)) {
    mismatch("owner.TournamentRoleGrant.pre-acl-entry");
  }
  const row = ownerTargetRow(state);
  if (JSON.stringify(heldPrivileges(row)) !== JSON.stringify([...OWNER_PRE_REPAIR_EFFECTIVE])) {
    mismatch("owner.TournamentRoleGrant.pre-effective");
  }
  if (
    row.any_column_select !== true ||
    row.any_column_insert !== true ||
    row.any_column_update !== true ||
    row.any_column_references !== false
  ) {
    mismatch("owner.TournamentRoleGrant.pre-column-privileges");
  }
}

export function assertOwnerAclRepairedState(state: AclRecoveryState) {
  assertAclRecoveryRepairedState(state);
  assertOwnerFullOnOtherTables(state);
  const acl = targetRelationAcl(state);
  if (acl.explicit_acl !== true || acl.acl !== ownerRepairTargetAcl(ACL_RECOVERY_TABLE_PRIVILEGES)) {
    mismatch("owner.TournamentRoleGrant.post-acl-entry");
  }
  const row = ownerTargetRow(state);
  if (heldPrivileges(row).length !== ACL_RECOVERY_TABLE_PRIVILEGES.length) {
    mismatch("owner.TournamentRoleGrant.post-effective");
  }
  if (
    row.any_column_select !== true ||
    row.any_column_insert !== true ||
    row.any_column_update !== true ||
    row.any_column_references !== true
  ) {
    mismatch("owner.TournamentRoleGrant.post-column-privileges");
  }
}

// Only the owner's own entries on TournamentRoleGrant (and the owner's
// resulting privileges on that one table) may differ. The runtime entries,
// the runtime matrix on every table, explicit_acl, every other relation,
// column, schema, database, default ACL, membership, migration, marker, and
// data fingerprint must be identical.
function maskOwnerTargetAcl(state: AclRecoveryState) {
  const masked = plain(state);
  masked.relationAcls = masked.relationAcls.map((entry) =>
    entry.relation === ACL_RECOVERY_TARGET.table
      ? {
          ...entry,
          acl: entry.acl
            .split(",")
            .filter((item) => item !== "" && !item.startsWith(`${ACL_RECOVERY_TARGET.ownerRole}|`))
            .sort()
            .join(","),
        }
      : entry
  );
  masked.ownerMatrix = masked.ownerMatrix.filter(
    ({ table_name }) => table_name !== ACL_RECOVERY_TARGET.table
  );
  return masked;
}

export function assertOnlyOwnerTargetAclChanged(baseline: AclRecoveryState, current: AclRecoveryState) {
  const difference = firstAclRecoveryDifference(maskOwnerTargetAcl(baseline), maskOwnerTargetAcl(current));
  if (difference) mismatch(`unchanged${difference}`);
}

// ---------------------------------------------------------------------------
// Repair profiles
// ---------------------------------------------------------------------------

export type AclRepairProfile = Readonly<{
  id: "runtime" | "owner";
  label: string;
  baselineFormat: string;
  confirmation: string;
  phraseTag: string;
  statements: readonly string[];
  ownerWarningNote: string;
  assertPreRepair(state: AclRecoveryState): void;
  assertRepaired(state: AclRecoveryState): void;
  assertOnlyIntendedChange(baseline: AclRecoveryState, current: AclRecoveryState): void;
}>;

export const RUNTIME_ACL_REPAIR: AclRepairProfile = Object.freeze({
  id: "runtime",
  label: "runtime ACL",
  baselineFormat: "trialtab.runtime-acl-recovery.baseline",
  confirmation: ACL_RECOVERY_CONFIRMATION,
  phraseTag: "ACL-ONLY",
  statements: Object.freeze([ACL_RECOVERY_STATEMENTS.grant, ACL_RECOVERY_STATEMENTS.revoke]),
  ownerWarningNote: "(reported only; this procedure never changes the owner ACL)",
  assertPreRepair: assertAclRecoveryPreRepairState,
  assertRepaired: assertAclRecoveryRepairedState,
  assertOnlyIntendedChange: assertOnlyTargetAclChanged,
});

export const OWNER_ACL_REPAIR: AclRepairProfile = Object.freeze({
  id: "owner",
  label: "owner ACL",
  baselineFormat: "trialtab.owner-acl-recovery.baseline",
  confirmation: OWNER_ACL_REPAIR_CONFIRMATION,
  phraseTag: "OWNER-ACL",
  statements: Object.freeze([OWNER_ACL_REPAIR_STATEMENT]),
  ownerWarningNote: "(expected before the owner repair; this procedure restores it)",
  assertPreRepair: assertOwnerAclPreRepairState,
  assertRepaired: assertOwnerAclRepairedState,
  assertOnlyIntendedChange: assertOnlyOwnerTargetAclChanged,
});

// ---------------------------------------------------------------------------
// Baseline
// ---------------------------------------------------------------------------

export type AclRecoveryBaseline = Readonly<{
  format: string;
  version: 1;
  target: typeof ACL_RECOVERY_TARGET & { endpointId: string; directHost: string };
  capturedAt: string;
  state: AclRecoveryState;
}>;

function baselineTarget(config: AclRecoveryConfig) {
  return { ...ACL_RECOVERY_TARGET, endpointId: config.endpointId, directHost: config.directHost };
}

export function createAclRecoveryBaseline(
  config: AclRecoveryConfig,
  state: AclRecoveryState,
  now = new Date(),
  profile: AclRepairProfile = RUNTIME_ACL_REPAIR
): AclRecoveryBaseline {
  return {
    format: profile.baselineFormat,
    version: 1,
    target: baselineTarget(config),
    capturedAt: now.toISOString(),
    state: plain(state),
  };
}

export function parseAclRecoveryBaseline(
  value: unknown,
  config: AclRecoveryConfig,
  profile: AclRepairProfile = RUNTIME_ACL_REPAIR
): AclRecoveryBaseline {
  const record = plainObject(value);
  // A baseline is bound to one repair profile; the other profile rejects it.
  if (!record || record.format !== profile.baselineFormat || record.version !== 1) {
    mismatch("baseline.format");
  }
  if (firstAclRecoveryDifference(record.target, baselineTarget(config))) {
    mismatch("baseline.target");
  }
  if (typeof record.capturedAt !== "string" || !plainObject(record.state)) {
    mismatch("baseline.shape");
  }
  const state = record.state as AclRecoveryState;
  try {
    profile.assertPreRepair(state);
  } catch (error) {
    mismatch(error instanceof AclRecoveryMismatch ? `baseline.${error.reason}` : "baseline.shape");
  }
  return record as unknown as AclRecoveryBaseline;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export type AclRecoveryOutcome =
  | "PREFLIGHT_PASS"
  | "REHEARSAL_PASS"
  | "APPLY_PASS"
  | "POSTFLIGHT_PASS";

export type AclRecoveryDependencies = Readonly<{
  mode: string;
  environment: Environment;
  readSecrets(): Promise<AclRecoverySecrets>;
  confirm(prompt: string): Promise<string>;
  connect(connectionString: string): Promise<AclRecoveryDatabase>;
  fetchImpl?: typeof fetch;
  localMigrationChecksums(): Promise<readonly string[]>;
  loadBaseline?(): Promise<unknown>;
  saveBaseline?(baseline: AclRecoveryBaseline): Promise<void>;
  log(line: string): void;
  // Which single ACL repair to run. Defaults to the runtime repair.
  profile?: AclRepairProfile;
}>;

async function connectVerified(
  deps: AclRecoveryDependencies,
  connectionString: string,
  writes: AclRecoveryWrites
): Promise<AclRecoveryDatabase> {
  const database = await inStage("DATABASE_CONNECT_FAILED", writes, () => deps.connect(connectionString));
  try {
    // The first round trip is where authentication and connectivity fail.
    const server = await inStage("DATABASE_CONNECT_FAILED", writes, async () =>
      single(
        await database.$queryRawUnsafe<AclRecoveryState["server"][]>(ACL_RECOVERY_QUERIES.server),
        "server"
      )
    );
    await inStage("IDENTITY_MISMATCH", writes, async () => {
      if (
        server.database_name !== ACL_RECOVERY_TARGET.databaseName ||
        server.role_name !== ACL_RECOVERY_TARGET.ownerRole ||
        server.session_role !== ACL_RECOVERY_TARGET.ownerRole
      ) {
        mismatch("server.session");
      }
      if (server.server_version_num < MINIMUM_SERVER_VERSION_NUM) mismatch("server.version");
      const identity = single(
        await database.$queryRawUnsafe<PostgresqlDatabaseIdentityRow[]>(ACL_RECOVERY_QUERIES.identity),
        "identity"
      );
      try {
        assertPostgresqlDatabaseIdentityRow(
          identity,
          {
            databaseName: ACL_RECOVERY_TARGET.databaseName,
            branchId: ACL_RECOVERY_TARGET.branchId,
            dataPartition: ACL_RECOVERY_TARGET.dataPartition,
          },
          ACL_RECOVERY_TARGET.ownerRole
        );
      } catch {
        mismatch("identity.marker");
      }
    });
    return database;
  } catch (error) {
    await database.$disconnect().catch(() => undefined);
    throw error;
  }
}

function logStateSummary(
  deps: AclRecoveryDependencies,
  state: AclRecoveryState,
  profile: AclRepairProfile
) {
  const runtime = heldPrivileges(targetRuntimeRow(state));
  const owner = ownerTargetPrivileges(state);
  const ownerEntryPrivileges = ACL_RECOVERY_TABLE_PRIVILEGES.filter((privilege) =>
    ownerEntriesOf(targetRelationAcl(state).acl).some((entry) => entry.split("|")[2] === privilege)
  );
  deps.log(
    `acl-recovery: catalog=PASS tables=${ACL_RECOVERY_APPLICATION_TABLES.length} ` +
      `application_indexes=${state.catalog.application_index_count} foreign_keys=${state.catalog.foreign_key_count} ` +
      `enums=${state.catalog.enum_count} checks=${state.catalog.check_count}`
  );
  deps.log(
    `acl-recovery: migrations=PASS ` +
      state.migrations.map(({ name, checksum }) => `${name}=${checksum.slice(0, 12)}`).join(" ")
  );
  deps.log(`acl-recovery: marker=PASS branch=${ACL_RECOVERY_TARGET.branchId} partition=beta`);
  deps.log(`acl-recovery: role_grants=${state.data[ACL_RECOVERY_TARGET.table]!.row_count}`);
  deps.log(`acl-recovery: runtime_other_tables=CONTRACT runtime_maintain_anywhere=${state.runtimeMatrix.some((row) => row.maintain)}`);
  deps.log(`acl-recovery: runtime_TournamentRoleGrant=${runtime.join(",") || "(none)"}`);
  deps.log(`acl-recovery: owner_TournamentRoleGrant=${owner.held.join(",") || "(none)"}`);
  deps.log(`acl-recovery: owner_TournamentRoleGrant_acl_entry=${ownerEntryPrivileges.join(",") || "(none)"}`);
  if (owner.missing.length > 0) {
    deps.log(
      `acl-recovery: WARNING owner_TournamentRoleGrant_acl=degraded missing=${owner.missing.join(",")} ` +
        profile.ownerWarningNote
    );
  }
}

export async function runAclRecovery(deps: AclRecoveryDependencies): Promise<AclRecoveryOutcome> {
  const profile = deps.profile ?? RUNTIME_ACL_REPAIR;
  const config = await inStage("CONFIG_INVALID", "none", () =>
    resolveAclRecoveryConfig(deps.mode, deps.environment, profile)
  );

  let baseline: AclRecoveryBaseline | null = null;
  if (config.mode !== "preflight") {
    if (!deps.loadBaseline) fail("CONFIG_INVALID", "baseline-required");
    let rawBaseline: unknown;
    try {
      rawBaseline = await deps.loadBaseline();
    } catch (error) {
      if (error instanceof AclRecoveryError) throw error;
      // Never echo the path, the file contents, or the underlying I/O or
      // JSON error: a stable, sanitized reason only.
      fail("BASELINE_INVALID", "baseline.unreadable");
    }
    baseline = await inStage("BASELINE_INVALID", "none", () =>
      parseAclRecoveryBaseline(rawBaseline, config, profile)
    );
  } else if (!deps.saveBaseline) {
    fail("CONFIG_INVALID", "baseline-output-required");
  }

  await inStage("LOCAL_CHECKSUM_MISMATCH", "none", async () => {
    const checksums = await deps.localMigrationChecksums();
    if (
      JSON.stringify([...checksums]) !==
      JSON.stringify(ACL_RECOVERY_MIGRATIONS.map(({ checksum }) => checksum))
    ) {
      mismatch("local-migration-files");
    }
  });

  const secrets = await inStage("CONFIG_INVALID", "none", async () => {
    const value = await deps.readSecrets();
    assertSecret(value.ownerPassword, "secret.owner-password");
    assertSecret(value.neonApiKey, "secret.neon-api-key");
    return value;
  });
  const fetchImpl = deps.fetchImpl ?? fetch;

  await inStage("NEON_BRANCH_VERIFICATION_FAILED", "none", () =>
    verifyNeonBranch(secrets.neonApiKey, fetchImpl)
  );
  deps.log(
    `acl-recovery: neon_branch=PASS project=${ACL_RECOVERY_TARGET.projectId} ` +
      `branch=${ACL_RECOVERY_TARGET.branchId} parent=${ACL_RECOVERY_TARGET.parentBranchId}`
  );
  await inStage("NEON_ENDPOINT_VERIFICATION_FAILED", "none", () =>
    verifyNeonEndpoint(config, secrets.neonApiKey, fetchImpl)
  );
  deps.log(`acl-recovery: neon_endpoint=PASS endpoint=${config.endpointId} type=read_write`);

  const connectionString = ownerConnectionString(config, secrets.ownerPassword);
  let database: AclRecoveryDatabase | null = await connectVerified(deps, connectionString, "none");
  deps.log(
    `acl-recovery: identity=PASS database=${ACL_RECOVERY_TARGET.databaseName} role=${ACL_RECOVERY_TARGET.ownerRole}`
  );

  try {
    const stateStage = config.mode === "postflight" ? "POSTFLIGHT_FAILED" : "PREFLIGHT_STATE_MISMATCH";
    const current = await inStage(stateStage, "none", () => readAclRecoveryStateReadOnly(database!));

    if (config.mode === "postflight") {
      await inStage("POSTFLIGHT_FAILED", "none", () => {
        profile.assertRepaired(current);
        profile.assertOnlyIntendedChange(baseline!.state, current);
      });
      logStateSummary(deps, current, profile);
      deps.log(`acl-recovery: POSTFLIGHT PASS (${profile.label} exact; all other state identical to baseline)`);
      return "POSTFLIGHT_PASS";
    }

    await inStage("PREFLIGHT_STATE_MISMATCH", "none", () => profile.assertPreRepair(current));
    logStateSummary(deps, current, profile);

    if (config.mode === "preflight") {
      await inStage("CONFIG_INVALID", "none", () =>
        deps.saveBaseline!(createAclRecoveryBaseline(config, current, new Date(), profile))
      );
      deps.log("acl-recovery: PREFLIGHT PASS (read-only; no write statement sent)");
      return "PREFLIGHT_PASS";
    }

    await inStage("BASELINE_MISMATCH", "none", () =>
      assertAclRecoveryStatesEqual(baseline!.state, current)
    );
    deps.log("acl-recovery: baseline=MATCH");

    const mode = config.mode;
    const phrase = aclRecoveryTypedPhrase(mode, profile);
    profile.statements.forEach((statement, index) => {
      deps.log(`acl-recovery: plan statement_${index + 1}=${statement}`);
    });
    deps.log(
      mode === "rehearse"
        ? "acl-recovery: plan outcome=ALWAYS ROLL BACK"
        : "acl-recovery: plan outcome=COMMIT ONLY IF EVERY IN-TRANSACTION CHECK PASSES"
    );
    const typed = await inStage("CONFIRMATION_REJECTED", "none", () =>
      deps.confirm(`Type exactly "${phrase}" to continue: `)
    );
    if (typed !== phrase) fail("CONFIRMATION_REJECTED", "typed-phrase");

    let callbackCompleted = false;
    // Rehearsal ends its own transaction with an explicit ROLLBACK so the
    // acknowledgement is observed. Prisma swallows failures of its own
    // ROLLBACK, so that alone cannot prove the rollback happened.
    let rehearsalRollbackAcknowledged = false;
    const rehearsalRollback = new Error("rehearsal rollback");
    try {
      await database.$transaction(async (transaction) => {
        for (const statement of WRITE_SETTINGS) await transaction.$executeRawUnsafe(statement);
        const before = await readAclRecoveryState(transaction);
        profile.assertPreRepair(before);
        assertAclRecoveryStatesEqual(baseline!.state, before);

        for (const statement of profile.statements) {
          await transaction.$executeRawUnsafe(statement);
        }

        const after = await readAclRecoveryState(transaction);
        profile.assertRepaired(after);
        profile.assertOnlyIntendedChange(baseline!.state, after);

        if (mode === "rehearse") {
          try {
            await transaction.$executeRawUnsafe(ACL_RECOVERY_REHEARSAL_ROLLBACK);
            rehearsalRollbackAcknowledged = true;
          } catch {
            // Lost connection or failed ROLLBACK: the outcome is unknown.
          }
          // Always throw, so Prisma never sends COMMIT for a rehearsal.
          throw rehearsalRollback;
        }
        callbackCompleted = true;
      }, TRANSACTION_OPTIONS);
    } catch (error) {
      if (mode === "rehearse" && error === rehearsalRollback) {
        // Only the tool's own sentinel counts as the deliberate rollback.
        if (!rehearsalRollbackAcknowledged) {
          fail("ROLLBACK_VERIFICATION_FAILED", "rollback-unacknowledged", "unknown");
        }
      } else if (callbackCompleted) {
        fail("COMMIT_OUTCOME_UNKNOWN", aclRecoveryErrorReason(error), "unknown");
      } else if (error instanceof AclRecoveryMismatch) {
        fail("ACL_VERIFICATION_FAILED", error.reason, "not-committed");
      } else {
        fail("ACL_TRANSACTION_FAILED", aclRecoveryErrorReason(error), "not-committed");
      }
    }

    if (mode === "rehearse") {
      deps.log("acl-recovery: in_transaction_checks=PASS transaction=ROLLED BACK");
      // Never verify through the pool that ran the write transaction: destroy
      // the client, adapter, and pool first, then verify on a brand-new,
      // re-verified connection. Until that verification passes, the outcome
      // is reported as unknown.
      const writeClient = database!;
      database = null;
      await writeClient.$disconnect().catch(() => undefined);
      deps.log("acl-recovery: write_connection=CLOSED verification_connection=NEW");
      database = await inStage("ROLLBACK_VERIFICATION_FAILED", "unknown", () =>
        connectVerified(deps, connectionString, "unknown")
      );
      await inStage("ROLLBACK_VERIFICATION_FAILED", "unknown", async () => {
        assertAclRecoveryStatesEqual(baseline!.state, await readAclRecoveryStateReadOnly(database!));
      });
      deps.log("acl-recovery: REHEARSAL PASS (state identical to baseline after rollback)");
      return "REHEARSAL_PASS";
    }

    deps.log("acl-recovery: in_transaction_checks=PASS transaction=COMMITTED");
    await database.$disconnect().catch(() => undefined);
    database = null;

    // Re-verify through a brand-new connection.
    database = await inStage("POST_COMMIT_VERIFICATION_FAILED", "committed", () =>
      connectVerified(deps, connectionString, "committed")
    );
    await inStage("POST_COMMIT_VERIFICATION_FAILED", "committed", async () => {
      const after = await readAclRecoveryStateReadOnly(database!);
      profile.assertRepaired(after);
      profile.assertOnlyIntendedChange(baseline!.state, after);
    });
    deps.log("acl-recovery: APPLY PASS (committed; now run postflight in a new process)");
    return "APPLY_PASS";
  } finally {
    if (database) await database.$disconnect().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Terminal I/O
// ---------------------------------------------------------------------------

type HiddenInput = Pick<NodeJS.ReadStream, "on" | "off" | "resume" | "pause" | "setEncoding"> & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
};

// Reads one line from a TTY without echoing it. Ctrl-C / Ctrl-D cancel.
export function readHiddenLine(
  prompt: string,
  input: HiddenInput = process.stdin,
  output: Pick<NodeJS.WriteStream, "write"> = process.stderr
): Promise<string> {
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    return Promise.reject(new AclRecoveryError("CONFIG_INVALID", "secret-input-requires-tty", "none"));
  }
  output.write(prompt);
  input.setRawMode(true);
  input.setEncoding("utf8");
  input.resume();
  return new Promise((resolvePromise, rejectPromise) => {
    let value = "";
    const cleanup = () => {
      input.off("data", onData);
      input.setRawMode!(false);
      input.pause();
      output.write("\n");
    };
    const onData = (chunk: string | Buffer) => {
      for (const character of String(chunk)) {
        if (character === "\r" || character === "\n") {
          cleanup();
          resolvePromise(value);
          return;
        }
        if (character === "\u0003" || character === "\u0004") {
          cleanup();
          rejectPromise(new AclRecoveryError("CONFIG_INVALID", "secret-input-cancelled", "none"));
          return;
        }
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };
    input.on("data", onData);
  });
}

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));

export function assertBaselinePath(path: string | undefined) {
  if (!path || !isAbsolute(path)) fail("CONFIG_INVALID", "baseline-path-absolute");
  const fromRepository = relative(REPOSITORY_ROOT, resolve(path));
  if (!fromRepository.startsWith("..") && !isAbsolute(fromRepository)) {
    // Keep baselines out of the working tree so they cannot be committed.
    fail("CONFIG_INVALID", "baseline-path-inside-repository");
  }
  return resolve(path);
}

function errorCode(error: unknown) {
  const code = safeGet(error, "code");
  return typeof code === "string" ? code : null;
}

// Preflight evidence is never overwritten. Any existing directory entry at the
// output path (file, directory, or even a dangling symlink) is rejected before
// any Neon API request or PostgreSQL connection, and the parent directory must
// already exist. The later exclusive ("wx") write still guards the race.
export function assertBaselineOutputAvailable(path: string) {
  try {
    lstatSync(path);
    fail("CONFIG_INVALID", "baseline-output-exists");
  } catch (error) {
    if (error instanceof AclRecoveryError) throw error;
    if (errorCode(error) !== "ENOENT") fail("CONFIG_INVALID", "baseline-output-unavailable");
  }
  let parentIsDirectory = false;
  try {
    parentIsDirectory = statSync(dirname(path)).isDirectory();
  } catch {
    parentIsDirectory = false;
  }
  if (!parentIsDirectory) fail("CONFIG_INVALID", "baseline-output-directory-missing");
  return path;
}

export function parseAclRecoveryArguments(argv: readonly string[]) {
  const [mode, ...rest] = argv;
  const flags = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (
      (flag !== "--baseline" && flag !== "--baseline-out") ||
      !value ||
      value.startsWith("--") ||
      flags.has(flag)
    ) {
      fail("CONFIG_INVALID", "arguments");
    }
    flags.set(flag, value);
  }
  if (mode === "preflight") {
    if (flags.has("--baseline") || !flags.has("--baseline-out")) fail("CONFIG_INVALID", "arguments");
    return {
      mode,
      baselineOut: assertBaselineOutputAvailable(assertBaselinePath(flags.get("--baseline-out"))),
    };
  }
  if (flags.has("--baseline-out") || !flags.has("--baseline")) fail("CONFIG_INVALID", "arguments");
  return { mode: mode ?? "", baselineIn: assertBaselinePath(flags.get("--baseline")) };
}

async function localMigrationChecksums() {
  const checksums: string[] = [];
  for (const { name } of ACL_RECOVERY_MIGRATIONS) {
    const contents = await readFile(
      resolve(REPOSITORY_ROOT, "prisma/postgresql/migrations", name, "migration.sql")
    );
    checksums.push(createHash("sha256").update(contents).digest("hex"));
  }
  return checksums;
}

async function main(profile: AclRepairProfile, argv: readonly string[]) {
  const args = parseAclRecoveryArguments(argv);
  const outcome = await runAclRecovery({
    profile,
    mode: args.mode,
    environment: process.env,
    async readSecrets() {
      const ownerPassword = await readHiddenLine(
        `${ACL_RECOVERY_TARGET.ownerRole} password (hidden): `
      );
      const neonApiKey = await readHiddenLine("Neon API key (hidden): ");
      return { ownerPassword, neonApiKey };
    },
    async confirm(prompt) {
      if (!process.stdin.isTTY) fail("CONFIRMATION_REJECTED", "confirmation-requires-tty");
      const terminal = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await terminal.question(prompt);
      } finally {
        terminal.close();
      }
    },
    async connect(connectionString) {
      const { PrismaNeon } = await import("@prisma/adapter-neon");
      const { PrismaClient } = await import("../../app/generated/prisma-postgresql/client");
      return new PrismaClient({
        adapter: new PrismaNeon({ connectionString }),
      }) as unknown as AclRecoveryDatabase;
    },
    localMigrationChecksums,
    loadBaseline:
      "baselineIn" in args
        ? async () => JSON.parse(await readFile(args.baselineIn!, "utf8"))
        : undefined,
    saveBaseline:
      "baselineOut" in args
        ? async (baseline) => {
            try {
              await writeFile(args.baselineOut!, `${JSON.stringify(baseline, null, 2)}\n`, {
                flag: "wx",
                mode: 0o600,
              });
            } catch (error) {
              fail(
                "CONFIG_INVALID",
                errorCode(error) === "EEXIST" ? "baseline-output-exists" : "baseline-output-unwritable"
              );
            }
          }
        : undefined,
    log: (line) => process.stdout.write(`${line}\n`),
  });
  process.stdout.write(`acl-recovery: OUTCOME=${outcome}\n`);
}

// Shared CLI entry point for both repair profiles. The owner repair is run
// through scripts/postgresql/owner-acl-recovery.ts.
export function runAclRecoveryCli(
  profile: AclRepairProfile,
  argv: readonly string[] = process.argv.slice(2)
) {
  return main(profile, argv).then(
    () => {
      process.exitCode = 0;
    },
    (error) => {
      process.stderr.write(formatAclRecoveryFailure(error));
      process.exitCode = 1;
    }
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runAclRecoveryCli(RUNTIME_ACL_REPAIR);
}
