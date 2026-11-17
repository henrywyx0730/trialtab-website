// PostgreSQL Persistent Beta 0001 -> 0002 guarded migration (B.6.10b).
//
// The only target this tool can reach is Neon project broad-water-07781056,
// branch br-sweet-bonus-b8zw7grz (persistent-beta-20261103), database neondb,
// connected as neondb_owner. Every identifier is pinned below; environment
// variables can only confirm the pinned values.
//
// Modes (each run is a separate process):
//   preflight          read-only; exact pre-migration state; writes a baseline
//   checkpoint-verify  read-only; verifies the operator-created recovery
//                      checkpoint branch; writes a checkpoint record
//   dry-run            read-only; every migrate precondition, no write
//   migrate            runs the guarded 0002 deploy exactly once
//   acl-rehearse       GRANT runtime SELECT/INSERT/DELETE, always rolled back
//   acl-apply          the same GRANT, committed only if every check passes
//   postflight         read-only; fresh-process acceptance of the final state
//   validate           read-only; reports which phase the database is in
//
// The only write statements are the guarded `prisma migrate deploy` of 0002
// (through scripts/postgresql/migrate-deploy.ts) and
//   GRANT SELECT, INSERT, DELETE ON TABLE "public"."TournamentRoleGrant"
//   TO "trialtab_beta_runtime_01"
// There is no REVOKE, no marker change, no fixture, and no retry.

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { writeSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  assertPostgresqlDatabaseIdentityRow,
  createPostgresqlDatabaseIdentityComment,
  type PostgresqlDatabaseIdentityRow,
} from "../../lib/database/postgresql-database-identity";
import {
  POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002 as POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES,
  type PostgresqlRuntimeRoleAttributeRow,
} from "../../tests/support/postgresql-runtime-role-target";

import {
  POSTGRESQL_MIGRATION_LOCK_FILE,
  POSTGRESQL_MIGRATION_SQL_FILE,
  approvedPostgresqlMigration,
  approvedPostgresqlMigrationsThrough,
} from "./migration-registry";
import {
  ACL_RECOVERY_DATA_TABLES,
  ACL_RECOVERY_EXPECTED_CATALOG,
  ACL_RECOVERY_MIGRATIONS,
  ACL_RECOVERY_QUERIES,
  ACL_RECOVERY_REHEARSAL_ROLLBACK,
  ACL_RECOVERY_TABLE_PRIVILEGES,
  ACL_RECOVERY_TRANSACTION_OPTIONS,
  ACL_RECOVERY_WRITE_SETTINGS,
  AclRecoveryError,
  AclRecoveryMismatch,
  aclRecoveryDataQuery,
  aclRecoveryErrorReason,
  assertBaselineOutputAvailable,
  assertBaselinePath,
  classifyAclRecoveryError,
  firstAclRecoveryDifference,
  readAclRecoveryStateReadOnly,
  readHiddenLine,
  type AclRecoveryDatabase,
  type AclRecoveryMatrixRow,
  type AclRecoveryQueryClient,
} from "./runtime-acl-recovery";

// ---------------------------------------------------------------------------
// Pinned target
// ---------------------------------------------------------------------------

export const PB_TARGET = Object.freeze({
  projectId: "broad-water-07781056",
  branchId: "br-sweet-bonus-b8zw7grz",
  branchName: "persistent-beta-20261103",
  parentBranchId: "br-steep-violet-b83z6msb",
  databaseName: "neondb",
  ownerRole: "neondb_owner",
  runtimeRole: "trialtab_beta_runtime_01",
  dataPartition: "beta",
  table: "TournamentRoleGrant",
} as const);

// Branches that must never be used as the migration target or as the checkpoint.
const FORBIDDEN_CHECKPOINT_BRANCH_IDS = Object.freeze([
  PB_TARGET.branchId,
  PB_TARGET.parentBranchId,
  "br-small-butterfly-b8p5kh9q",
  "br-cold-brook-b8fp04vp",
]);
const CHECKPOINT_NAME_PREFIX = "persistent-beta-pre-0002-";

export const PB_IDENTITY_MARKER = createPostgresqlDatabaseIdentityComment({
  databaseName: PB_TARGET.databaseName,
  branchId: PB_TARGET.branchId,
  dataPartition: PB_TARGET.dataPartition,
});

const MIGRATIONS_TABLE = "_prisma_migrations";
const [MIGRATION_0001, MIGRATION_0002] = ACL_RECOVERY_MIGRATIONS;
export const PB_MIGRATION_NAME = MIGRATION_0002!.name;
const MINIMUM_SERVER_VERSION_NUM = 170000;
const MIGRATIONS_DIRECTORY = "prisma/postgresql/migrations";

export const PB_PRE_TABLES = Object.freeze(
  ACL_RECOVERY_DATA_TABLES.filter((table) => table !== PB_TARGET.table)
);
export const PB_POST_TABLES = ACL_RECOVERY_DATA_TABLES;

// This runner applies exactly 0002 onto the 0001 baseline. Both catalog states
// derive from the reviewed registry and stay pinned to those two migrations.
const PB_PRE_CATALOG_AFTER = approvedPostgresqlMigration(MIGRATION_0001!.name).catalogAfter;
export const PB_PRE_CATALOG = Object.freeze({
  application_index_count: PB_PRE_CATALOG_AFTER.application_index_count,
  migration_index_count: 1,
  foreign_key_count: PB_PRE_CATALOG_AFTER.foreign_key_count,
  enum_count: PB_PRE_CATALOG_AFTER.enum_count,
  check_count: PB_PRE_CATALOG_AFTER.check_count,
});
export const PB_POST_CATALOG = ACL_RECOVERY_EXPECTED_CATALOG;

export const PB_RUNTIME_GRANT_STATEMENT =
  `GRANT SELECT, INSERT, DELETE ON TABLE "public"."${PB_TARGET.table}" TO "${PB_TARGET.runtimeRole}"`;

// Separate, non-interchangeable authorizations.
export const PB_MIGRATE_CONFIRMATION = `MIGRATE-0002:${PB_TARGET.databaseName}@${PB_TARGET.branchId}`;
export const PB_ACL_CONFIRMATION =
  `RUNTIME-GRANT:${PB_TARGET.runtimeRole}:${PB_TARGET.table}@${PB_TARGET.databaseName}@${PB_TARGET.branchId}`;
export const PB_WRITE_FREE_ATTESTATION = `WRITE-FREE ${PB_TARGET.branchId}`;
// Prisma 7.8.0 passes the migration URL (with the owner password) to its
// schema engine as a process argument; migrate requires this attestation.
export const PB_CONTROLLED_HOST_ATTESTATION = `CONTROLLED-HOST ${PB_TARGET.branchId}`;

export function pbTypedPhrase(mode: "migrate" | "acl-rehearse" | "acl-apply") {
  if (mode === "migrate") return `MIGRATE 0002 ${PB_TARGET.branchId}`;
  return `${mode === "acl-rehearse" ? "REHEARSE" : "APPLY"} RUNTIME-GRANT ${PB_TARGET.branchId}`;
}

// The write-free window: migrate needs a baseline that is old enough to have
// observed a quiet period, and recent enough to still describe the database.
export const PB_MINIMUM_WINDOW_MS = 10 * 60 * 1000;
export const PB_MAXIMUM_BASELINE_AGE_MS = 12 * 60 * 60 * 1000;

// Extensions known to be harmless here. Anything else stops the run for review.
export const PB_ALLOWED_EXTENSIONS = Object.freeze(["plpgsql"]);

const PRIVILEGES = ACL_RECOVERY_TABLE_PRIVILEGES;
const RUNTIME_GRANT_PRIVILEGES = Object.freeze(["SELECT", "INSERT", "DELETE"]);

// ---------------------------------------------------------------------------
// Errors and diagnostics
// ---------------------------------------------------------------------------

export const PB_STAGES = [
  "CONFIG_INVALID",
  "LOCAL_MIGRATION_MISMATCH",
  "BASELINE_INVALID",
  "CHECKPOINT_RECORD_INVALID",
  "NEON_BRANCH_VERIFICATION_FAILED",
  "NEON_ENDPOINT_VERIFICATION_FAILED",
  "CHECKPOINT_VERIFICATION_FAILED",
  "DATABASE_CONNECT_FAILED",
  "DATABASE_QUERY_FAILED",
  "IDENTITY_MISMATCH",
  "PREFLIGHT_STATE_MISMATCH",
  "BASELINE_MISMATCH",
  "WRITE_FREE_WINDOW_INVALID",
  "CONFIRMATION_REJECTED",
  "MIGRATION_OUTCOME_UNKNOWN",
  "POST_MIGRATION_VERIFICATION_FAILED",
  "ACL_STATE_MISMATCH",
  "ACL_VERIFICATION_FAILED",
  "ACL_TRANSACTION_FAILED",
  "COMMIT_OUTCOME_UNKNOWN",
  "ROLLBACK_VERIFICATION_FAILED",
  "POST_COMMIT_VERIFICATION_FAILED",
  "POSTFLIGHT_FAILED",
  "VALIDATION_UNEXPECTED_STATE",
] as const;
export type PbStage = (typeof PB_STAGES)[number];

// none:          no write was sent.
// not-committed: a write ran only inside a transaction that was never
//                committed (rolled back, or aborted when the tool closed it).
// committed:     the write committed, but a later check failed.
// unknown:       the outcome of a write is not known; investigate read-only.
export type PbWrites = "none" | "not-committed" | "committed" | "unknown";

// Reasons are built only from pinned names and catalog metadata (table,
// role, extension, and ACL-object names), never from row data or secrets.
// Characters outside the allowlist are replaced so a reason stays readable.
const safeReason = (reason: string) => reason.replace(/[^A-Za-z0-9_.:-]/gu, "_").slice(0, 96) || "unspecified";

// A state assertion failure inside this tool, converted to a stage by the caller.
export class PbMismatch extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super("PostgreSQL Persistent Beta migration state mismatch.");
    this.name = "PbMismatch";
    this.reason = safeReason(reason);
  }
}

const isMismatch = (error: unknown): error is PbMismatch | AclRecoveryMismatch =>
  error instanceof PbMismatch || error instanceof AclRecoveryMismatch;

export class PbMigrationError extends Error {
  readonly stage: PbStage;
  readonly reason: string;
  readonly writes: PbWrites;
  constructor(stage: PbStage, reason: string, writes: PbWrites) {
    super("PostgreSQL Persistent Beta migration stopped.");
    this.name = "PbMigrationError";
    this.stage = stage;
    this.reason = safeReason(reason);
    this.writes = writes;
  }
}

function fail(stage: PbStage, reason: string, writes: PbWrites = "none"): never {
  throw new PbMigrationError(stage, reason, writes);
}

function mismatch(reason: string): never {
  throw new PbMismatch(reason);
}

const DATABASE_READ_STAGES: readonly PbStage[] = [
  "DATABASE_CONNECT_FAILED",
  "IDENTITY_MISMATCH",
  "PREFLIGHT_STATE_MISMATCH",
  "BASELINE_MISMATCH",
  "CHECKPOINT_VERIFICATION_FAILED",
  "POSTFLIGHT_FAILED",
  "VALIDATION_UNEXPECTED_STATE",
  "ACL_STATE_MISMATCH",
];

function stageForThrownError(stage: PbStage, error: unknown): PbStage {
  if (!DATABASE_READ_STAGES.includes(stage)) return stage;
  const { category, sqlstate } = classifyAclRecoveryError(error);
  const connectionFailure =
    category === "authentication" ||
    category === "connectivity" ||
    (category === "timeout" && sqlstate === null);
  return connectionFailure ? "DATABASE_CONNECT_FAILED" : "DATABASE_QUERY_FAILED";
}

async function inStage<T>(stage: PbStage, writes: PbWrites, operation: () => Promise<T> | T): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof PbMigrationError) throw error;
    if (isMismatch(error) || error instanceof AclRecoveryError) fail(stage, error.reason, writes);
    fail(stageForThrownError(stage, error), aclRecoveryErrorReason(error), writes);
  }
}

export function formatPbMigrationFailure(error: unknown) {
  const failure =
    error instanceof PbMigrationError
      ? error
      : { stage: "CONFIG_INVALID", reason: "unexpected-error", writes: "unknown" as PbWrites };
  const action =
    failure.writes === "unknown" || failure.writes === "committed"
      ? " action=run-validate-read-only-before-anything-else"
      : "";
  return `pb-migration: FAIL stage=${failure.stage} reason=${failure.reason} writes=${failure.writes}${action}\n`;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type PbMode =
  | "preflight"
  | "checkpoint-verify"
  | "dry-run"
  | "migrate"
  | "acl-rehearse"
  | "acl-apply"
  | "postflight"
  | "validate";

export const PB_MODES: readonly PbMode[] = Object.freeze([
  "preflight",
  "checkpoint-verify",
  "dry-run",
  "migrate",
  "acl-rehearse",
  "acl-apply",
  "postflight",
  "validate",
]);

const ENVIRONMENT_PREFIX = "TRIALTAB_PB_MIGRATION_";

const PINNED_ENVIRONMENT = Object.freeze({
  TRIALTAB_PB_MIGRATION_PROJECT_ID: PB_TARGET.projectId,
  TRIALTAB_PB_MIGRATION_BRANCH_ID: PB_TARGET.branchId,
  TRIALTAB_PB_MIGRATION_PARENT_BRANCH_ID: PB_TARGET.parentBranchId,
  TRIALTAB_PB_MIGRATION_DATABASE: PB_TARGET.databaseName,
  TRIALTAB_PB_MIGRATION_OWNER_ROLE: PB_TARGET.ownerRole,
  TRIALTAB_PB_MIGRATION_RUNTIME_ROLE: PB_TARGET.runtimeRole,
});

const CHECKPOINT_VARIABLES = Object.freeze([
  "TRIALTAB_PB_MIGRATION_CHECKPOINT_BRANCH_ID",
  "TRIALTAB_PB_MIGRATION_CHECKPOINT_ENDPOINT_ID",
  "TRIALTAB_PB_MIGRATION_CHECKPOINT_HOST",
]);

export const PB_ENVIRONMENT_VARIABLES = Object.freeze([
  ...Object.keys(PINNED_ENVIRONMENT),
  "TRIALTAB_PB_MIGRATION_ENDPOINT_ID",
  "TRIALTAB_PB_MIGRATION_HOST",
  "TRIALTAB_PB_MIGRATION_CONFIRM",
  ...CHECKPOINT_VARIABLES,
]);

// Variables that could redirect, authenticate, or alter a connection, inject
// code into child processes, or confuse this tool with another workflow.
const FORBIDDEN_ENVIRONMENT = [
  /^PG[A-Z_]*$/u,
  /^NODE_OPTIONS$/u,
  /^NODE_TLS_REJECT_UNAUTHORIZED$/u,
  /^NODE_EXTRA_CA_CERTS$/u,
  /^NODE_USE_ENV_PROXY$/u,
  /^(HTTPS?|ALL)_PROXY$/iu,
  /^DATABASE_URL$/u,
  /^TRIALTAB_POSTGRES_/u,
  /^TRIALTAB_ACL_RECOVERY_/u,
  /^TRIALTAB_MIGRATION_ACCEPTANCE_/u,
  /^TRIALTAB_RUNTIME_ROLE_/u,
];

export type PbConfig = Readonly<{
  mode: PbMode;
  endpointId: string;
  directHost: string;
  checkpoint: Readonly<{ branchId: string; endpointId: string; host: string }> | null;
}>;

type Environment = Readonly<Record<string, string | undefined>>;

function exactValue(environment: Environment, name: string) {
  const value = environment[name];
  if (!value || value.trim() !== value) fail("CONFIG_INVALID", `env.${name}`);
  return value;
}

function validEndpoint(endpointId: string, host: string) {
  return (
    /^ep-[a-z0-9-]+$/u.test(endpointId) &&
    !endpointId.endsWith("-pooler") &&
    /^ep-[a-z0-9-]+(\.[a-z0-9-]+)+\.neon\.tech$/u.test(host) &&
    host.split(".")[0] === endpointId &&
    !host.includes("-pooler")
  );
}

export function confirmationForMode(mode: PbMode) {
  if (mode === "migrate") return PB_MIGRATE_CONFIRMATION;
  if (mode === "acl-rehearse" || mode === "acl-apply") return PB_ACL_CONFIRMATION;
  return null;
}

export function resolvePbConfig(mode: string, environment: Environment): PbConfig {
  if (!PB_MODES.includes(mode as PbMode)) fail("CONFIG_INVALID", "mode");
  const pbMode = mode as PbMode;
  for (const name of Object.keys(environment)) {
    if (environment[name] === undefined) continue;
    if (FORBIDDEN_ENVIRONMENT.some((pattern) => pattern.test(name))) {
      fail("CONFIG_INVALID", "env.forbidden-variable");
    }
    if (name.startsWith(ENVIRONMENT_PREFIX) && !PB_ENVIRONMENT_VARIABLES.includes(name)) {
      fail("CONFIG_INVALID", "env.unexpected-variable");
    }
  }
  for (const [name, expected] of Object.entries(PINNED_ENVIRONMENT)) {
    if (exactValue(environment, name) !== expected) fail("CONFIG_INVALID", `env.${name}`);
  }
  const endpointId = exactValue(environment, "TRIALTAB_PB_MIGRATION_ENDPOINT_ID");
  const directHost = exactValue(environment, "TRIALTAB_PB_MIGRATION_HOST");
  if (!validEndpoint(endpointId, directHost)) fail("CONFIG_INVALID", "env.endpoint");

  let checkpoint: PbConfig["checkpoint"] = null;
  const checkpointSet = CHECKPOINT_VARIABLES.filter((name) => environment[name] !== undefined);
  if (pbMode === "checkpoint-verify") {
    const branchId = exactValue(environment, "TRIALTAB_PB_MIGRATION_CHECKPOINT_BRANCH_ID");
    const checkpointEndpoint = exactValue(environment, "TRIALTAB_PB_MIGRATION_CHECKPOINT_ENDPOINT_ID");
    const host = exactValue(environment, "TRIALTAB_PB_MIGRATION_CHECKPOINT_HOST");
    if (
      !/^br-[a-z0-9-]{8,}$/u.test(branchId) ||
      FORBIDDEN_CHECKPOINT_BRANCH_IDS.includes(branchId) ||
      !validEndpoint(checkpointEndpoint, host) ||
      checkpointEndpoint === endpointId ||
      host === directHost
    ) {
      fail("CONFIG_INVALID", "env.checkpoint");
    }
    checkpoint = Object.freeze({ branchId, endpointId: checkpointEndpoint, host });
  } else if (checkpointSet.length > 0) {
    fail("CONFIG_INVALID", "env.checkpoint-not-allowed");
  }

  const confirmation = environment.TRIALTAB_PB_MIGRATION_CONFIRM;
  const required = confirmationForMode(pbMode);
  if (required) {
    if (confirmation !== required) fail("CONFIG_INVALID", "env.TRIALTAB_PB_MIGRATION_CONFIRM");
  } else if (confirmation !== undefined) {
    fail("CONFIG_INVALID", "env.TRIALTAB_PB_MIGRATION_CONFIRM-not-allowed");
  }
  return Object.freeze({ mode: pbMode, endpointId, directHost, checkpoint });
}

export function pbOwnerConnectionString(host: string, ownerPassword: string, applicationName?: string) {
  if (applicationName !== undefined && !PB_APPLICATION_NAME_PATTERN.test(applicationName)) {
    fail("CONFIG_INVALID", "application-name");
  }
  return (
    `postgresql://${PB_TARGET.ownerRole}:${encodeURIComponent(ownerPassword)}` +
    `@${host}/${PB_TARGET.databaseName}?sslmode=require` +
    (applicationName ? `&application_name=${applicationName}` : "")
  );
}

// Every connection this tool opens carries a per-run application_name, so the
// tool's own sessions are never mistaken for an unexpected owner session.
// The migration child's URL never carries it: Prisma's sessions always count.
const PB_APPLICATION_NAME_PATTERN = /^trialtab-pb-migration-[0-9a-f]{12}$/u;
export function createPbApplicationName() {
  return `trialtab-pb-migration-${randomBytes(6).toString("hex")}`;
}

// The environment handed to scripts/postgresql/migrate-deploy.ts. Only these
// keys reach the child; the URL never appears in process arguments or output.
export function pbMigrationChildEnvironment(
  config: PbConfig,
  ownerPassword: string,
  parent: Environment
): Readonly<Record<string, string>> {
  return Object.freeze({
    PATH: parent.PATH ?? "",
    HOME: parent.HOME ?? "",
    TRIALTAB_POSTGRES_DIRECT_URL: pbOwnerConnectionString(config.directHost, ownerPassword),
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: PB_TARGET.databaseName,
    TRIALTAB_POSTGRES_EXPECTED_HOST: config.directHost,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: PB_TARGET.ownerRole,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: PB_TARGET.branchId,
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: PB_TARGET.dataPartition,
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:${PB_TARGET.databaseName}@${config.directHost}`,
    // Prisma 7.8.0 otherwise forks node_modules/prisma/build/child.js for every
    // command (runCheckpointClientCheck), detached into its own session and
    // with this whole environment, including the URL above. It escapes the
    // supervised process group. CHECKPOINT_DISABLE stops that fork before it
    // happens. It does not change the schema engine's --datasource argument.
    CHECKPOINT_DISABLE: "1",
  });
}

function assertSecret(value: string, reason: string) {
  if (!value || /[\s\u0000-\u001f\u007f]/u.test(value) || value.length > 512) {
    fail("CONFIG_INVALID", reason);
  }
}

// ---------------------------------------------------------------------------
// Local migration files
// ---------------------------------------------------------------------------

export type PbLocalMigrations = Readonly<{
  directories: readonly string[];
  checksums: Readonly<Record<string, string>>;
  lockProvider: string | null;
  // Every entry under the migrations directory (relative paths), so an extra
  // migration, a stray file, or a non-regular file is refused.
  migrationEntries: readonly string[];
  // sha256 of the migration runner, its imports, the Prisma config, schema,
  // migration lock, and the installed Prisma CLI.
  fileDigests: Readonly<Record<string, string>>;
  prismaVersion: string | null;
}>;

export const PB_PRISMA_VERSION = "7.8.0";
export const PB_MIGRATION_ENTRIES = Object.freeze([
  ...approvedPostgresqlMigrationsThrough(PB_MIGRATION_NAME).map(
    ({ name }) => `${name}/${POSTGRESQL_MIGRATION_SQL_FILE}`
  ),
  POSTGRESQL_MIGRATION_LOCK_FILE,
]);
// Reviewed SHA-256 digests of the files that decide what `migrate deploy`
// runs: the tracked runner, the reviewed migration registry it enforces,
// config and schema (as committed); the installed
// Prisma 7.8.0 CLI, its schema WebAssembly and config entry point; the
// @prisma/config loader; @prisma/engines, which selects the schema-engine
// binary; and the macOS arm64 schema engine itself. Any other value, including
// a different platform's engine, stops the run before Prisma starts.
// Not pinned, and covered only by the controlled-host attestation: the
// transitive dependencies of these packages (c12, deepmerge-ts, effect,
// empathic, @prisma/engines-version, @prisma/debug, @prisma/get-platform,
// @prisma/fetch-engine, and the rest of node_modules), the generated client,
// @prisma/adapter-neon, @neondatabase/serverless, tsx, and Node itself.
export const PB_INTEGRITY_DIGESTS: Readonly<Record<string, string>> = Object.freeze({
  "lib/database/postgresql-database-identity.ts": "f36840637bd68996655d4854afadee2eb9d419f66d2a3a06a2ab028309ab77f7",
  "node_modules/@prisma/config/dist/index.js": "1a7606a3891da2927d1de4bd41e578dd30799508b005ef76e731a95a421ce8eb",
  "node_modules/@prisma/engines/dist/index.js": "d182f6810a123ac2b40bf70944b814f3669155d91a60ebb5164866a8682bbd00",
  "node_modules/@prisma/engines/package.json": "784a712ce257b17064fded59957b8001104fa3760339c0c5c52c462e4f874e60",
  "node_modules/@prisma/engines/schema-engine-darwin-arm64": "59cb8708e6871db327b4b2e231846a9f6af3fdc44a5a8f2d251f79b87e4506db",
  "node_modules/prisma/build/child.js": "237ba8edc4bc636f9045ca89a7b349faf845c235c03bcefcbb6c67a297da021d",
  "node_modules/prisma/build/index.js": "0367633ed980170cac67d10f9c4fecbc495806d3465af2bf5b8018bf1232470d",
  "node_modules/prisma/build/prisma_schema_build_bg.wasm": "9952b9c4a41e134e6d8b3306bd1d7e4058b63749d8f743bdcd0408c6d35616b0",
  "node_modules/prisma/config.js": "c1bf15f0ca63cc6059e4725fc3dd7a207ae3c0269a3b71d7a8049d6a296d2e71",
  "node_modules/prisma/package.json": "d98a88695435d693b66c27d9e8e1b083fc5e544890ce2bdfe755b9f90846e35b",
  "prisma/postgresql/migrations/migration_lock.toml": "1db17a8d051aa136110736752c5e1f8b7ed92b6ea8e803112fbbe2497047c210",
  "prisma/postgresql/prisma.migrate.config.ts": "21e91d63e70d13cf0206e04e0e77700bd8107095305cbc1c3548ab44c0cad298",
  "prisma/postgresql/schema.prisma": "9bc206178d3c2895314cb26332beec0ec886c9951f8a8c17184d22b256ddb5d2",
  "scripts/postgresql/migrate-deploy.ts": "a32829c4ab77ba5fd11701d8525227cc596f3ebf89b6068d23113d5925a82c14",
  "scripts/postgresql/migration-registry.ts": "6bd2537b85312acccdd976729a4bd1893ca2235447a227a03c42c3d411c58a26",
  "scripts/postgresql/migration-target.ts": "538b0dccbc52df3355fd0c0a904bf69749fcbfe807961e180aa6155fb311a2c3",
  "tsconfig.json": "e8dd007231551d97a6a05d752655c3c08e84418a049de329147cb2c15233acfb",
});
export const PB_INTEGRITY_FILES = Object.freeze(Object.keys(PB_INTEGRITY_DIGESTS).sort());

// The migrations directory must contain exactly 0001 and 0002 with the pinned
// checksums, so `prisma migrate deploy` can only ever apply 0002.
export function assertLocalMigrations(local: PbLocalMigrations) {
  const expected = [MIGRATION_0001!.name, MIGRATION_0002!.name];
  if (JSON.stringify([...local.directories].sort()) !== JSON.stringify(expected)) {
    fail("LOCAL_MIGRATION_MISMATCH", "migration-directories");
  }
  for (const { name, checksum } of ACL_RECOVERY_MIGRATIONS) {
    if (local.checksums[name] !== checksum) fail("LOCAL_MIGRATION_MISMATCH", `checksum.${name}`);
  }
  if (local.lockProvider !== "postgresql") fail("LOCAL_MIGRATION_MISMATCH", "migration-lock");
  if (JSON.stringify([...local.migrationEntries].sort()) !== JSON.stringify([...PB_MIGRATION_ENTRIES])) {
    fail("LOCAL_MIGRATION_MISMATCH", "migration-entries");
  }
  if (local.prismaVersion !== PB_PRISMA_VERSION) fail("LOCAL_MIGRATION_MISMATCH", "prisma-version");
  if (JSON.stringify(Object.keys(local.fileDigests).sort()) !== JSON.stringify([...PB_INTEGRITY_FILES])) {
    fail("LOCAL_MIGRATION_MISMATCH", "integrity-files");
  }
  for (const [path, digest] of Object.entries(local.fileDigests)) {
    if (!/^[0-9a-f]{64}$/u.test(digest)) fail("LOCAL_MIGRATION_MISMATCH", `unreadable.${path}`);
    if (digest !== PB_INTEGRITY_DIGESTS[path]) fail("LOCAL_MIGRATION_MISMATCH", `digest.${path}`);
  }
}

// The local files Prisma will read must be byte-identical to what was checked
// when the run started (a checkout, pull, or edit while prompts are open).
export function assertLocalFilesUnchanged(before: PbLocalMigrations, after: PbLocalMigrations) {
  assertLocalMigrations(after);
  const difference = firstAclRecoveryDifference(before, after, "local");
  if (difference) fail("LOCAL_MIGRATION_MISMATCH", `changed-during-confirmation${difference.replace(/^local/u, "")}`);
}

// ---------------------------------------------------------------------------
// Neon control plane (independent identity checks)
// ---------------------------------------------------------------------------

const NEON_API = "https://console.neon.tech/api/v2";

async function neonGet(path: string, apiKey: string, fetchImpl: typeof fetch, stage: PbStage) {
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
  const record = plainObject(payload);
  if (!record) fail(stage, "invalid-response");
  return record;
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export type PbNeonBranch = Readonly<{
  id: string;
  name: string;
  parentId: string;
  createdAt: string;
  currentState: string;
  protected: boolean;
  parentLsn: string | null;
  parentTimestamp: string | null;
}>;

async function getNeonBranch(
  branchId: string,
  apiKey: string,
  fetchImpl: typeof fetch,
  stage: PbStage
): Promise<PbNeonBranch> {
  const payload = await neonGet(`/projects/${PB_TARGET.projectId}/branches/${branchId}`, apiKey, fetchImpl, stage);
  const branch = plainObject(payload.branch);
  if (!branch) fail(stage, "invalid-response");
  if (branch.id !== branchId) fail(stage, "branch-id");
  if (branch.project_id !== PB_TARGET.projectId) fail(stage, "project-id");
  if (typeof branch.created_at !== "string" || Number.isNaN(Date.parse(branch.created_at))) {
    fail(stage, "created-at");
  }
  return {
    id: branch.id as string,
    name: typeof branch.name === "string" ? branch.name : "",
    parentId: typeof branch.parent_id === "string" ? branch.parent_id : "",
    createdAt: branch.created_at,
    currentState: typeof branch.current_state === "string" ? branch.current_state : "",
    protected: branch.protected === true,
    parentLsn: typeof branch.parent_lsn === "string" ? branch.parent_lsn : null,
    parentTimestamp: typeof branch.parent_timestamp === "string" ? branch.parent_timestamp : null,
  };
}

export async function verifyPbNeonBranch(apiKey: string, fetchImpl: typeof fetch = fetch) {
  const stage = "NEON_BRANCH_VERIFICATION_FAILED";
  const branch = await getNeonBranch(PB_TARGET.branchId, apiKey, fetchImpl, stage);
  if (branch.parentId !== PB_TARGET.parentBranchId) fail(stage, "parent-id");
  if (branch.name !== PB_TARGET.branchName) fail(stage, "branch-name");
  if (branch.currentState !== "ready") fail(stage, "branch-state");
  return branch;
}

async function verifyEndpoint(
  branchId: string,
  endpointId: string,
  host: string,
  allowedTypes: readonly string[],
  apiKey: string,
  fetchImpl: typeof fetch,
  stage: PbStage
) {
  const payload = await neonGet(
    `/projects/${PB_TARGET.projectId}/branches/${branchId}/endpoints`,
    apiKey,
    fetchImpl,
    stage
  );
  if (!Array.isArray(payload.endpoints)) fail(stage, "invalid-response");
  const endpoints = payload.endpoints.map(plainObject);
  if (endpoints.some((endpoint) => endpoint === null)) fail(stage, "invalid-response");
  for (const endpoint of endpoints) {
    if (endpoint!.branch_id !== branchId || endpoint!.project_id !== PB_TARGET.projectId) {
      fail(stage, "foreign-endpoint");
    }
  }
  const matches = endpoints.filter((endpoint) => endpoint!.id === endpointId);
  if (matches.length !== 1) fail(stage, "endpoint-not-found");
  const endpoint = matches[0]!;
  if (endpoint.host !== host) fail(stage, "endpoint-host");
  if (!allowedTypes.includes(String(endpoint.type))) fail(stage, "endpoint-type");
  return String(endpoint.type);
}

export async function verifyPbNeonEndpoint(config: PbConfig, apiKey: string, fetchImpl: typeof fetch = fetch) {
  return verifyEndpoint(
    PB_TARGET.branchId,
    config.endpointId,
    config.directHost,
    ["read_write"],
    apiKey,
    fetchImpl,
    "NEON_ENDPOINT_VERIFICATION_FAILED"
  );
}

function assertCheckpointBranch(branch: PbNeonBranch, baselineCapturedAt: string, now: Date) {
  const stage = "CHECKPOINT_VERIFICATION_FAILED";
  if (FORBIDDEN_CHECKPOINT_BRANCH_IDS.includes(branch.id)) fail(stage, "checkpoint-forbidden-branch");
  if (branch.parentId !== PB_TARGET.branchId) fail(stage, "checkpoint-parent");
  if (!branch.name.startsWith(CHECKPOINT_NAME_PREFIX)) fail(stage, "checkpoint-name");
  if (branch.currentState !== "ready") fail(stage, "checkpoint-state");
  const created = Date.parse(branch.createdAt);
  if (created < Date.parse(baselineCapturedAt)) fail(stage, "checkpoint-before-baseline");
  if (created > now.getTime()) fail(stage, "checkpoint-in-future");
}

// ---------------------------------------------------------------------------
// State model and queries
// ---------------------------------------------------------------------------

export const PB_QUERIES = Object.freeze({
  // Read-only snapshots run in REPEATABLE READ; this proves it on the server.
  isolation: "SHOW transaction_isolation",

  extras: `SELECT "kind", "name" FROM (
    SELECT 'event_trigger'::text AS "kind", "trigger"."evtname"::text AS "name"
    FROM "pg_catalog"."pg_event_trigger" AS "trigger"
    UNION ALL
    SELECT 'policy'::text, format('%s.%s', "class"."relname", "policy"."polname")
    FROM "pg_catalog"."pg_policy" AS "policy"
    JOIN "pg_catalog"."pg_class" AS "class" ON "class"."oid" = "policy"."polrelid"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public'
    UNION ALL
    SELECT 'row_security'::text, "class"."relname"::text
    FROM "pg_catalog"."pg_class" AS "class"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public' AND ("class"."relrowsecurity" OR "class"."relforcerowsecurity")
    UNION ALL
    SELECT 'publication'::text, "publication"."pubname"::text
    FROM "pg_catalog"."pg_publication" AS "publication"
    UNION ALL
    SELECT 'rule'::text, format('%s.%s', "rule"."tablename", "rule"."rulename")
    FROM "pg_catalog"."pg_rules" AS "rule" WHERE "rule"."schemaname" = 'public'
    UNION ALL
    SELECT 'trigger'::text, format('%s.%s', "class"."relname", "trigger"."tgname")
    FROM "pg_catalog"."pg_trigger" AS "trigger"
    JOIN "pg_catalog"."pg_class" AS "class" ON "class"."oid" = "trigger"."tgrelid"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public' AND NOT "trigger"."tgisinternal"
    UNION ALL
    SELECT 'extension'::text, "extension"."extname"::text
    FROM "pg_catalog"."pg_extension" AS "extension"
  ) AS "objects"
  ORDER BY "kind" COLLATE "C", "name" COLLATE "C"`,

  memberships: `SELECT "membership"."role"::text AS "role", COUNT(*)::int AS "count"
  FROM "public"."TournamentMembership" AS "membership"
  GROUP BY "membership"."role"
  ORDER BY "membership"."role"::text COLLATE "C"`,

  // Backfill facts for the one-grant-per-membership rule. Counts only.
  roleGrants: `SELECT
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant") AS "grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentMembership") AS "memberships",
    (SELECT COUNT(*)::int
       FROM "public"."TournamentMembership" AS "membership"
       JOIN "public"."TournamentRoleGrant" AS "grant"
         ON "grant"."membershipId" = "membership"."id"
        AND "grant"."role" = "membership"."role"
        AND "grant"."id" = 'legacy:' || "membership"."id" || ':' || "membership"."role"::text
        AND "grant"."createdAt" = "membership"."createdAt") AS "exact_legacy_grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant" AS "grant"
       WHERE NOT EXISTS (SELECT 1 FROM "public"."TournamentMembership" AS "membership"
                         WHERE "membership"."id" = "grant"."membershipId")) AS "orphan_grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentMembership" AS "membership"
       WHERE NOT EXISTS (SELECT 1 FROM "public"."TournamentRoleGrant" AS "grant"
                         WHERE "grant"."membershipId" = "membership"."id")) AS "memberships_without_grant",
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant" WHERE "role"::text = 'ADMIN') AS "admin_grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant" WHERE "role"::text <> 'ADMIN') AS "non_admin_grants",
    (SELECT COUNT(*)::int FROM (
       SELECT 1 FROM "public"."TournamentRoleGrant"
       GROUP BY "membershipId", "role" HAVING COUNT(*) > 1) AS "duplicates") AS "duplicate_grants"`,

  // Activity on this database other than this session. $1 = runtime role,
  // $2 = owner role, $3 = this run's application_name (the tool's own
  // sessions, counted separately and never as unexpected owner sessions). Supporting evidence only: zero sessions never proves a
  // write freeze. Prepared transactions and advisory locks (Prisma Migrate
  // holds one while migrating) must be zero before any write and before a
  // recovery decision.
  activity: `SELECT
    (COUNT(*) FILTER (WHERE "activity"."usename" = $1::name))::int AS "runtime_sessions",
    (COUNT(*) FILTER (WHERE "activity"."usename" = $2::name
                        AND "activity"."application_name" IS DISTINCT FROM $3::text))::int AS "other_owner_sessions",
    (COUNT(*) FILTER (WHERE "activity"."usename" = $2::name
                        AND "activity"."application_name" = $3::text))::int AS "own_tool_sessions",
    (COUNT(*) FILTER (WHERE "activity"."usename" IS DISTINCT FROM $1::name
                        AND "activity"."usename" IS DISTINCT FROM $2::name))::int AS "other_sessions",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_prepared_xacts" AS "prepared"
       WHERE "prepared"."database" = current_database()) AS "prepared_transactions",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_locks" AS "lock"
       WHERE "lock"."locktype" = 'advisory'
         AND "lock"."database" = (SELECT "oid" FROM "pg_catalog"."pg_database" WHERE "datname" = current_database())
    ) AS "advisory_locks"
  FROM "pg_catalog"."pg_stat_activity" AS "activity"
  WHERE "activity"."datname" = current_database() AND "activity"."pid" <> pg_catalog.pg_backend_pid()`,
});

export type PbRoleGrantFacts = {
  grants: number;
  memberships: number;
  exact_legacy_grants: number;
  orphan_grants: number;
  memberships_without_grant: number;
  admin_grants: number;
  non_admin_grants: number;
  duplicate_grants: number;
};

export type PbState = {
  server: { server_version_num: number; database_name: string; role_name: string; session_role: string };
  identity: PostgresqlDatabaseIdentityRow;
  catalog: {
    tables: string;
    application_index_count: number;
    migration_index_count: number;
    foreign_key_count: number;
    enum_count: number;
    check_count: number;
  };
  migrations: Array<{ name: string; checksum: string; finished: boolean; not_rolled_back: boolean; applied_steps: number }>;
  relationAcls: Array<{ relation: string; kind: string; owner: string; explicit_acl: boolean; acl: string }>;
  otherAcls: Array<{ scope: string; object: string; acl: string }>;
  ownerMemberships: Array<{ scope: string; object: string; acl: string }>;
  runtimeMatrix: AclRecoveryMatrixRow[];
  ownerMatrix: AclRecoveryMatrixRow[];
  runtimeAttributes: PostgresqlRuntimeRoleAttributeRow;
  ownerAttributes: PostgresqlRuntimeRoleAttributeRow;
  extras: Array<{ kind: string; name: string }>;
  memberships: Array<{ role: string; count: number }>;
  roleGrants: PbRoleGrantFacts | null;
  data: Record<string, { row_count: string; fingerprint: string }>;
};

export type PbActivity = {
  runtime_sessions: number;
  other_owner_sessions: number;
  own_tool_sessions: number;
  other_sessions: number;
  prepared_transactions: number;
  advisory_locks: number;
};
export type PbSnapshot = { state: PbState; activity: PbActivity };

function single<T>(rows: T[], reason: string): T {
  if (!Array.isArray(rows) || rows.length !== 1) mismatch(reason);
  return rows[0] as T;
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function readPbSnapshot(
  client: AclRecoveryQueryClient,
  applicationName: string
): Promise<PbSnapshot> {
  const { runtimeRole, ownerRole, table } = PB_TARGET;
  const q = ACL_RECOVERY_QUERIES;
  const server = single(await client.$queryRawUnsafe<PbState["server"][]>(q.server), "server");
  const identity = single(await client.$queryRawUnsafe<PostgresqlDatabaseIdentityRow[]>(q.identity), "identity");
  const catalog = single(await client.$queryRawUnsafe<PbState["catalog"][]>(q.catalog), "catalog");
  const tables = catalog.tables ? catalog.tables.split(",") : [];
  // Never read a table outside the reviewed allowlist.
  if (tables.some((name) => !ACL_RECOVERY_DATA_TABLES.includes(name))) mismatch("catalog.unexpected-table");
  const migrations = await client.$queryRawUnsafe<PbState["migrations"]>(q.migrations);
  const relationAcls = await client.$queryRawUnsafe<PbState["relationAcls"]>(q.relationAcls);
  const otherAcls = await client.$queryRawUnsafe<PbState["otherAcls"]>(q.otherAcls, runtimeRole);
  const ownerOther = await client.$queryRawUnsafe<PbState["otherAcls"]>(q.otherAcls, ownerRole);
  const runtimeMatrix = await client.$queryRawUnsafe<AclRecoveryMatrixRow[]>(q.matrix, runtimeRole);
  const ownerMatrix = await client.$queryRawUnsafe<AclRecoveryMatrixRow[]>(q.matrix, ownerRole);
  const runtimeAttributes = single(
    await client.$queryRawUnsafe<PostgresqlRuntimeRoleAttributeRow[]>(q.attributes, runtimeRole),
    "runtime.attributes"
  );
  const ownerAttributes = single(
    await client.$queryRawUnsafe<PostgresqlRuntimeRoleAttributeRow[]>(q.attributes, ownerRole),
    "owner.attributes"
  );
  const extras = await client.$queryRawUnsafe<PbState["extras"]>(PB_QUERIES.extras);
  const memberships = await client.$queryRawUnsafe<PbState["memberships"]>(PB_QUERIES.memberships);
  const roleGrants = tables.includes(table)
    ? single(await client.$queryRawUnsafe<PbRoleGrantFacts[]>(PB_QUERIES.roleGrants), "role-grants")
    : null;
  const data: PbState["data"] = {};
  for (const name of tables) {
    data[name] = single(
      await client.$queryRawUnsafe<Array<{ row_count: string; fingerprint: string }>>(aclRecoveryDataQuery(name)),
      `data.${name}`
    );
  }
  const activity = single(
    await client.$queryRawUnsafe<PbActivity[]>(PB_QUERIES.activity, runtimeRole, ownerRole, applicationName),
    "activity"
  );
  return plain({
    state: {
      server,
      identity,
      catalog,
      migrations,
      relationAcls,
      otherAcls,
      ownerMemberships: ownerOther.filter(({ scope }) => scope === "membership"),
      runtimeMatrix,
      ownerMatrix,
      runtimeAttributes,
      ownerAttributes,
      extras,
      memberships,
      roleGrants,
      data,
    },
    activity,
  });
}

// ---------------------------------------------------------------------------
// Expected state
// ---------------------------------------------------------------------------

const ownerEntries = () =>
  PRIVILEGES.map((privilege) => `${PB_TARGET.ownerRole}|${PB_TARGET.ownerRole}|${privilege}|plain`);
const runtimeEntries = (privileges: readonly string[]) =>
  privileges.map((privilege) => `${PB_TARGET.runtimeRole}|${PB_TARGET.ownerRole}|${privilege}|plain`);
const aclString = (entries: string[]) => [...entries].sort().join(",");

export const PB_OWNER_DEFAULT_ACL = aclString(ownerEntries());
export const PB_TARGET_COMPLETE_ACL = aclString([...ownerEntries(), ...runtimeEntries(RUNTIME_GRANT_PRIVILEGES)]);

function contractFor(table: string): readonly string[] {
  if (table === MIGRATIONS_TABLE) return [];
  const privileges = POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES[table as keyof typeof POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES];
  if (!privileges) mismatch(`contract.${table}`);
  return privileges;
}

function matrixRowFor(table: string, held: readonly string[]): AclRecoveryMatrixRow {
  const has = (privilege: string) => held.includes(privilege);
  return {
    table_name: table,
    select: has("SELECT"),
    insert: has("INSERT"),
    update: has("UPDATE"),
    delete: has("DELETE"),
    truncate: has("TRUNCATE"),
    references: has("REFERENCES"),
    trigger: has("TRIGGER"),
    maintain: has("MAINTAIN"),
    any_column_select: has("SELECT"),
    any_column_insert: has("INSERT"),
    any_column_update: has("UPDATE"),
    any_column_references: has("REFERENCES"),
  } as AclRecoveryMatrixRow;
}

function relationAclFor(table: string, runtimePrivileges: readonly string[], explicit: boolean) {
  return {
    relation: table,
    kind: "r",
    owner: PB_TARGET.ownerRole,
    explicit_acl: explicit,
    acl: aclString([...ownerEntries(), ...runtimeEntries(runtimePrivileges)]),
  };
}

// Pinned from the reviewed evidence (B.6.9 baseline of a child of Persistent
// Beta, and the B.6.10a Persistent Beta audit): schema, database, and default
// ACLs, and the runtime role's single membership row.
export const PB_EXPECTED_OTHER_ACLS: PbState["otherAcls"] = Object.freeze([
  {
    scope: "database",
    object: "neondb",
    acl: [
      "PUBLIC|neondb_owner|CONNECT|plain",
      "neon_superuser|neondb_owner|CONNECT|plain",
      "neon_superuser|neondb_owner|CREATE|plain",
      "neon_superuser|neondb_owner|TEMPORARY|plain",
      "neondb_owner|neondb_owner|CONNECT|plain",
      "neondb_owner|neondb_owner|CREATE|plain",
      "neondb_owner|neondb_owner|TEMPORARY|plain",
      "trialtab_beta_runtime_01|neondb_owner|CONNECT|plain",
    ].join(","),
  },
  { scope: "default", object: "cloud_admin|public|S", acl: "{neon_superuser=r*w*U*/cloud_admin}" },
  { scope: "default", object: "cloud_admin|public|r", acl: "{neon_superuser=a*r*w*d*D*m*/cloud_admin}" },
  {
    scope: "membership",
    object: "trialtab_beta_runtime_01>neondb_owner",
    acl: "admin=t,inherit=f,set=f,grantor=cloud_admin",
  },
  {
    scope: "namespace",
    object: "public",
    acl: [
      "PUBLIC|pg_database_owner|USAGE|plain",
      "pg_database_owner|pg_database_owner|CREATE|plain",
      "pg_database_owner|pg_database_owner|USAGE|plain",
      "trialtab_beta_runtime_01|pg_database_owner|USAGE|plain",
    ].join(","),
  },
]) as PbState["otherAcls"];

export const PB_EXPECTED_RUNTIME_ATTRIBUTES: PostgresqlRuntimeRoleAttributeRow = Object.freeze({
  role_name: PB_TARGET.runtimeRole,
  can_login: true,
  inherit: false,
  superuser: false,
  create_database: false,
  create_role: false,
  replication: false,
  bypass_rls: false,
  neon_superuser_member: false,
  database_connect: true,
  database_temporary: false,
  database_create: false,
  schema_usage: true,
  schema_create: false,
}) as PostgresqlRuntimeRoleAttributeRow;

function expectEqual(path: string, expected: unknown, actual: unknown) {
  const difference = firstAclRecoveryDifference(expected, actual, path);
  if (difference) mismatch(difference.replace(/^\./u, ""));
}

function assertSharedInvariants(state: PbState) {
  const { server, identity } = state;
  if (
    server.database_name !== PB_TARGET.databaseName ||
    server.role_name !== PB_TARGET.ownerRole ||
    server.session_role !== PB_TARGET.ownerRole ||
    !(server.server_version_num >= MINIMUM_SERVER_VERSION_NUM)
  ) {
    mismatch("server");
  }
  if (identity.identity_marker !== PB_IDENTITY_MARKER) mismatch("identity.marker");
  expectEqual("otherAcls", PB_EXPECTED_OTHER_ACLS, state.otherAcls);
  expectEqual("runtimeAttributes", PB_EXPECTED_RUNTIME_ATTRIBUTES, state.runtimeAttributes);
  const owner = state.ownerAttributes;
  if (owner.role_name !== PB_TARGET.ownerRole || owner.superuser !== false || owner.can_login !== true) {
    mismatch("ownerAttributes");
  }
  for (const { kind, name } of state.extras) {
    if (kind !== "extension") mismatch(`extras.${kind}`);
    if (!PB_ALLOWED_EXTENSIONS.includes(name)) mismatch("extras.extension-not-allowlisted");
  }
  expectEqual("memberships", [{ role: "ADMIN", count: 1 }], state.memberships);
}

function expectedRelationAcls(tables: readonly string[], targetAcl: "absent" | "default" | "complete") {
  const rows = [];
  for (const table of tables) {
    if (table === PB_TARGET.table) {
      if (targetAcl === "absent") continue;
      rows.push(
        targetAcl === "default"
          ? { relation: table, kind: "r", owner: PB_TARGET.ownerRole, explicit_acl: false, acl: PB_OWNER_DEFAULT_ACL }
          : { relation: table, kind: "r", owner: PB_TARGET.ownerRole, explicit_acl: true, acl: PB_TARGET_COMPLETE_ACL }
      );
    } else if (table === MIGRATIONS_TABLE) {
      rows.push({ relation: table, kind: "r", owner: PB_TARGET.ownerRole, explicit_acl: false, acl: PB_OWNER_DEFAULT_ACL });
    } else {
      rows.push(relationAclFor(table, contractFor(table), true));
    }
  }
  return rows;
}

function expectedRuntimeMatrix(tables: readonly string[], targetGranted: boolean) {
  return tables.map((table) =>
    matrixRowFor(table, table === PB_TARGET.table ? (targetGranted ? RUNTIME_GRANT_PRIVILEGES : []) : contractFor(table))
  );
}

const expectedOwnerMatrix = (tables: readonly string[]) => tables.map((table) => matrixRowFor(table, PRIVILEGES));

const migrationRow = (migration: { name: string; checksum: string }) => ({
  name: migration.name,
  checksum: migration.checksum,
  finished: true,
  not_rolled_back: true,
  applied_steps: 1,
});

// Exactly the observed Persistent Beta state before 0002 (B.6.10a).
export function assertPbPreMigrationState(state: PbState) {
  assertSharedInvariants(state);
  if (state.migrations.some(({ name }) => name === PB_MIGRATION_NAME)) mismatch("already-migrated");
  expectEqual("catalog", { tables: PB_PRE_TABLES.join(","), ...PB_PRE_CATALOG }, state.catalog);
  expectEqual("migrations", [migrationRow(MIGRATION_0001!)], state.migrations);
  expectEqual("relationAcls", expectedRelationAcls(PB_PRE_TABLES, "absent"), state.relationAcls);
  expectEqual("runtimeMatrix", expectedRuntimeMatrix(PB_PRE_TABLES, false), state.runtimeMatrix);
  expectEqual("ownerMatrix", expectedOwnerMatrix(PB_PRE_TABLES), state.ownerMatrix);
  if (state.roleGrants !== null) mismatch("roleGrants.present");
  expectEqual("data.tables", [...PB_PRE_TABLES], Object.keys(state.data).sort());
  if (state.data.TournamentMembership?.row_count !== "1") mismatch("data.TournamentMembership.count");
  if (state.data[MIGRATIONS_TABLE]?.row_count !== "1") mismatch("data._prisma_migrations.count");
}

const majorVersion = (versionNum: number) => Math.floor(versionNum / 10000);

// A Neon compute restart can apply a PostgreSQL minor update. The baseline is
// compared with the live state at the live minor version, but only within the
// same supported major version (>= 17); a major-version change stops the run.
// Every catalog, ACL, and data comparison still applies in full.
export function alignServerVersion(baseline: PbState, current: PbState): PbState {
  const expected = plain(baseline);
  const before = baseline.server.server_version_num;
  const after = current.server.server_version_num;
  if (
    !(before >= MINIMUM_SERVER_VERSION_NUM) ||
    !(after >= MINIMUM_SERVER_VERSION_NUM) ||
    majorVersion(before) !== majorVersion(after)
  ) {
    mismatch("server.major-version-changed");
  }
  expected.server.server_version_num = after;
  return expected;
}

function assertUnchanged(path: string, baseline: PbState, current: PbState) {
  expectEqual(path, alignServerVersion(baseline, current), current);
}

export const PB_EXPECTED_ROLE_GRANTS: PbRoleGrantFacts = Object.freeze({
  grants: 1,
  memberships: 1,
  exact_legacy_grants: 1,
  orphan_grants: 0,
  memberships_without_grant: 0,
  admin_grants: 1,
  non_admin_grants: 0,
  duplicate_grants: 0,
});

// The exact expected state after 0002 (and, with targetGranted, after the
// runtime GRANT), derived from the pre-migration baseline. Only the migration
// history table and the new table's data may differ from the baseline data.
export function expectedPbPostState(baseline: PbState, observed: PbState, targetGranted: boolean): PbState {
  const expected = alignServerVersion(baseline, observed);
  expected.catalog = { tables: PB_POST_TABLES.join(","), ...PB_POST_CATALOG };
  expected.migrations = [...baseline.migrations, migrationRow(MIGRATION_0002!)];
  expected.relationAcls = expectedRelationAcls(PB_POST_TABLES, targetGranted ? "complete" : "default");
  expected.runtimeMatrix = expectedRuntimeMatrix(PB_POST_TABLES, targetGranted);
  expected.ownerMatrix = expectedOwnerMatrix(PB_POST_TABLES);
  expected.roleGrants = { ...PB_EXPECTED_ROLE_GRANTS };
  const migrationsData = observed.data[MIGRATIONS_TABLE];
  const grantData = observed.data[PB_TARGET.table];
  if (migrationsData?.row_count !== "2") mismatch("data._prisma_migrations.count");
  if (grantData?.row_count !== "1") mismatch("data.TournamentRoleGrant.count");
  expected.data = { ...baseline.data, [MIGRATIONS_TABLE]: migrationsData, [PB_TARGET.table]: grantData };
  return expected;
}

export function assertPbMigratedState(baseline: PbState, state: PbState) {
  assertSharedInvariants(state);
  expectEqual("", expectedPbPostState(baseline, state, false), state);
}

export function assertPbCompleteState(baseline: PbState, state: PbState) {
  assertSharedInvariants(state);
  expectEqual("", expectedPbPostState(baseline, state, true), state);
}

export type PbPhase =
  | "PRE_MIGRATION"
  | "MIGRATION_FAILED_RECORDED"
  | "MIGRATED_ACL_PENDING"
  | "COMPLETE"
  | "UNEXPECTED";

export function classifyPbState(baseline: PbState, state: PbState): { phase: PbPhase; reason: string | null } {
  const attempt = (check: () => void) => {
    try {
      check();
      return null;
    } catch (error) {
      if (isMismatch(error)) return error.reason;
      throw error;
    }
  };
  const pre = attempt(() => {
    assertPbPreMigrationState(state);
    assertUnchanged("unchanged", baseline, state);
  });
  if (pre === null) return { phase: "PRE_MIGRATION", reason: null };
  const recorded = state.migrations.find(({ name }) => name === PB_MIGRATION_NAME);
  if (recorded && (!recorded.finished || !recorded.not_rolled_back)) {
    return { phase: "MIGRATION_FAILED_RECORDED", reason: "migration-0002-not-finished" };
  }
  if (attempt(() => assertPbMigratedState(baseline, state)) === null) {
    return { phase: "MIGRATED_ACL_PENDING", reason: null };
  }
  const complete = attempt(() => assertPbCompleteState(baseline, state));
  if (complete === null) return { phase: "COMPLETE", reason: null };
  return { phase: "UNEXPECTED", reason: recorded ? complete : pre };
}

// ---------------------------------------------------------------------------
// Baseline and checkpoint record
// ---------------------------------------------------------------------------

export const PB_BASELINE_FORMAT = "trialtab.persistent-beta-migration.baseline";
export const PB_CHECKPOINT_FORMAT = "trialtab.persistent-beta-migration.checkpoint";

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = plainObject(value);
  if (record) {
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function pbStateDigest(state: PbState) {
  return createHash("sha256").update(stableStringify(state)).digest("hex");
}

export type PbBaseline = Readonly<{
  format: string;
  version: 1;
  target: typeof PB_TARGET & { endpointId: string; directHost: string };
  capturedAt: string;
  branch: { createdAt: string; protected: boolean };
  stateDigest: string;
  state: PbState;
}>;

function baselineTarget(config: PbConfig) {
  return { ...PB_TARGET, endpointId: config.endpointId, directHost: config.directHost };
}

export function createPbBaseline(config: PbConfig, state: PbState, branch: PbNeonBranch, now: Date): PbBaseline {
  return {
    format: PB_BASELINE_FORMAT,
    version: 1,
    target: baselineTarget(config),
    capturedAt: now.toISOString(),
    branch: { createdAt: branch.createdAt, protected: branch.protected },
    stateDigest: pbStateDigest(state),
    state: plain(state),
  };
}

export function parsePbBaseline(value: unknown, config: PbConfig): PbBaseline {
  const record = plainObject(value);
  if (!record || record.format !== PB_BASELINE_FORMAT || record.version !== 1) mismatch("baseline.format");
  if (firstAclRecoveryDifference(record.target, baselineTarget(config))) mismatch("baseline.target");
  if (typeof record.capturedAt !== "string" || Number.isNaN(Date.parse(record.capturedAt))) {
    mismatch("baseline.captured-at");
  }
  const state = record.state as PbState;
  if (!plainObject(state) || record.stateDigest !== pbStateDigest(state)) mismatch("baseline.digest");
  try {
    assertPbPreMigrationState(state);
  } catch (error) {
    mismatch(isMismatch(error) ? `baseline.${error.reason}` : "baseline.shape");
  }
  return record as unknown as PbBaseline;
}

export type PbCheckpointRecord = Readonly<{
  format: string;
  version: 1;
  baselineDigest: string;
  verifiedAt: string;
  checkpoint: {
    branchId: string;
    name: string;
    parentId: string;
    createdAt: string;
    parentLsn: string | null;
    parentTimestamp: string | null;
    protected: boolean;
    endpointId: string;
    endpointType: string;
    host: string;
  };
}>;

export function parsePbCheckpointRecord(value: unknown, baseline: PbBaseline): PbCheckpointRecord {
  const record = plainObject(value);
  if (!record || record.format !== PB_CHECKPOINT_FORMAT || record.version !== 1) mismatch("checkpoint.format");
  if (record.baselineDigest !== baseline.stateDigest) mismatch("checkpoint.baseline");
  const checkpoint = plainObject(record.checkpoint);
  if (
    !checkpoint ||
    typeof checkpoint.branchId !== "string" ||
    FORBIDDEN_CHECKPOINT_BRANCH_IDS.includes(checkpoint.branchId) ||
    checkpoint.parentId !== PB_TARGET.branchId ||
    typeof checkpoint.createdAt !== "string" ||
    Date.parse(checkpoint.createdAt) < Date.parse(baseline.capturedAt) ||
    typeof record.verifiedAt !== "string" ||
    Date.parse(record.verifiedAt) < Date.parse(checkpoint.createdAt)
  ) {
    mismatch("checkpoint.shape");
  }
  return record as unknown as PbCheckpointRecord;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export type PbOutcome =
  | "PREFLIGHT_PASS"
  | "CHECKPOINT_VERIFIED"
  | "DRY_RUN_PASS"
  | "MIGRATE_PASS"
  | "ACL_REHEARSAL_PASS"
  | "ACL_APPLY_PASS"
  | "POSTFLIGHT_PASS"
  | `VALIDATE_${Exclude<PbPhase, "UNEXPECTED">}`;

export type PbMigrationResult = Readonly<{
  code: number | null;
  signal: string | null;
  // The process could not be started or failed before exiting.
  error?: boolean;
  // The tool's own timeout fired and the process group was terminated.
  timedOut?: boolean;
  // SIGINT, SIGTERM, or SIGHUP reached the tool; the group was terminated.
  interrupted?: string | null;
  // The wrapper exited but other processes in its group were still running.
  descendantsOutlivedWrapper?: boolean;
  // Processes in the group were still alive after SIGKILL.
  survivors?: boolean;
  // The supervisor's hard deadline expired before a definitive result.
  deadlineExceeded?: boolean;
}>;

// Every result other than a clean exit 0 with no surviving descendant is an
// unknown migration outcome. Nothing is retried.
export function migrationOutcomeReason(result: PbMigrationResult): string | null {
  if (result.survivors) return "migration-processes-survived";
  if (result.deadlineExceeded) return "migration-supervision-deadline-exceeded";
  if (result.interrupted) return `migration-interrupted-${result.interrupted}`;
  if (result.timedOut) return "migration-timeout";
  if (result.error) return "migration-process-error";
  if (result.signal !== null) return `migration-signal-${result.signal}`;
  if (result.code !== 0) return `migration-exit-${result.code}`;
  if (result.descendantsOutlivedWrapper) return "migration-descendants-outlived-wrapper";
  return null;
}

export type PbDependencies = Readonly<{
  mode: string;
  environment: Environment;
  readSecrets(): Promise<{ ownerPassword: string; neonApiKey: string }>;
  confirm(prompt: string): Promise<string>;
  connect(connectionString: string): Promise<AclRecoveryDatabase>;
  fetchImpl?: typeof fetch;
  localMigrations(): Promise<PbLocalMigrations>;
  loadBaseline?(): Promise<unknown>;
  saveBaseline?(baseline: PbBaseline): Promise<void>;
  loadCheckpoint?(): Promise<unknown>;
  saveCheckpoint?(record: PbCheckpointRecord): Promise<void>;
  // Calls onStarted exactly when the migration process has actually been
  // spawned (it has a PID), never for a spawn that failed.
  runGuardedMigration(environment: Readonly<Record<string, string>>, onStarted: () => void): Promise<PbMigrationResult>;
  // The operator host; defaults to this process. Tests inject other hosts.
  host?(): { platform: string; arch: string };
  now(): Date;
  log(line: string): void;
  // Waiting between read-only activity checks after the migration process ends.
  sleep?(ms: number): Promise<void>;
  // Per-run application_name for this tool's own connections (tests inject one).
  applicationName?: string;
}>;

async function connectVerified(
  deps: PbDependencies,
  connectionString: string,
  writes: PbWrites
): Promise<AclRecoveryDatabase> {
  const database = await inStage("DATABASE_CONNECT_FAILED", writes, () => deps.connect(connectionString));
  try {
    const server = await inStage("DATABASE_CONNECT_FAILED", writes, async () =>
      single(await database.$queryRawUnsafe<PbState["server"][]>(ACL_RECOVERY_QUERIES.server), "server")
    );
    await inStage("IDENTITY_MISMATCH", writes, async () => {
      if (
        server.database_name !== PB_TARGET.databaseName ||
        server.role_name !== PB_TARGET.ownerRole ||
        server.session_role !== PB_TARGET.ownerRole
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
          { databaseName: PB_TARGET.databaseName, branchId: PB_TARGET.branchId, dataPartition: PB_TARGET.dataPartition },
          PB_TARGET.ownerRole
        );
      } catch {
        mismatch("identity.marker");
      }
      if (identity.identity_marker !== PB_IDENTITY_MARKER) mismatch("identity.marker");
    });
    return database;
  } catch (error) {
    await database.$disconnect().catch(() => undefined);
    throw error;
  }
}

// Read-only snapshots: REPEATABLE READ, READ ONLY, no transaction ID before or
// after, always ROLLBACK (shared reviewed reader), and the isolation level is
// confirmed on the server before any state query.
const readSnapshot = (database: AclRecoveryDatabase, applicationName: string) =>
  readAclRecoveryStateReadOnly(
    database,
    async (transaction) => {
      const isolation = single(
        await transaction.$queryRawUnsafe<Array<{ transaction_isolation: string }>>(PB_QUERIES.isolation),
        "isolation"
      );
      if (isolation.transaction_isolation !== "repeatable read") mismatch("read-only.isolation");
      return readPbSnapshot(transaction, applicationName);
    },
    { isolation: "repeatable-read" }
  );

function logSummary(deps: PbDependencies, snapshot: PbSnapshot) {
  const { state, activity } = snapshot;
  const runtimeTarget = state.runtimeMatrix.find(({ table_name }) => table_name === PB_TARGET.table);
  deps.log(
    `pb-migration: catalog tables=${state.catalog.tables.split(",").length - 1} application_indexes=${state.catalog.application_index_count} ` +
      `foreign_keys=${state.catalog.foreign_key_count} enums=${state.catalog.enum_count} checks=${state.catalog.check_count}`
  );
  deps.log(`pb-migration: server_version_num=${state.server.server_version_num}`);
  deps.log(`pb-migration: migrations=${state.migrations.map(({ name, finished }) => `${name}${finished ? "" : "(unfinished)"}`).join(",")}`);
  deps.log(`pb-migration: marker=${state.identity.identity_marker === PB_IDENTITY_MARKER ? "PERSISTENT_BETA" : "MISMATCH"} memberships=${state.memberships.map(({ role, count }) => `${role}:${count}`).join(",")}`);
  deps.log(
    `pb-migration: role_grants=${state.roleGrants ? state.roleGrants.grants : "absent"} runtime_TournamentRoleGrant=${
      runtimeTarget
        ? PRIVILEGES.filter((privilege) => runtimeTarget[privilege.toLowerCase() as keyof AclRecoveryMatrixRow] === true).join(",") || "(none)"
        : "absent"
    }`
  );
  deps.log(`pb-migration: extensions=${state.extras.filter(({ kind }) => kind === "extension").map(({ name }) => name).join(",") || "(none)"}`);
  deps.log(
    `pb-migration: activity runtime_sessions=${activity.runtime_sessions} other_owner_sessions=${activity.other_owner_sessions} own_tool_sessions=${activity.own_tool_sessions} ` +
      `other_sessions=${activity.other_sessions} prepared_transactions=${activity.prepared_transactions} advisory_locks=${activity.advisory_locks} ` +
      "(supporting evidence only; never proof of a write freeze)"
  );
}

// preflight: no prepared transaction.
// write and recovery: additionally no runtime session, no advisory lock, and
// no owner session other than this tool's own (tagged) connections.
function activityProblem(activity: PbActivity, requirement: "preflight" | "write" | "recovery"): string | null {
  if (activity.prepared_transactions !== 0) return "prepared-transactions-present";
  if (requirement === "preflight") return null;
  if (activity.runtime_sessions !== 0) return "runtime-sessions-present";
  if (activity.advisory_locks !== 0) return "advisory-locks-present";
  if (activity.other_owner_sessions !== 0) return "other-owner-sessions-present";
  return null;
}

function assertActivity(
  activity: PbActivity,
  requirement: "preflight" | "write" | "recovery",
  stage: PbStage,
  writes: PbWrites = "none"
) {
  const problem = activityProblem(activity, requirement);
  if (problem) fail(stage, problem, writes);
}

const isQuiet = (activity: PbActivity) => activityProblem(activity, "write") === null;

// After the migration process group is gone, its server sessions may take a
// moment to end. Read-only snapshots are repeated a bounded number of times
// until the database is quiet; nothing is ever written or retried.
export const PB_POST_MIGRATION_QUIET_ATTEMPTS = 5;
export const PB_POST_MIGRATION_QUIET_INTERVAL_MS = 2_000;

function assertBaselineAge(baseline: PbBaseline, now: Date) {
  const age = now.getTime() - Date.parse(baseline.capturedAt);
  if (age < PB_MINIMUM_WINDOW_MS) fail("WRITE_FREE_WINDOW_INVALID", "baseline-too-recent");
  if (age > PB_MAXIMUM_BASELINE_AGE_MS) fail("WRITE_FREE_WINDOW_INVALID", "baseline-too-old");
}

type PbContext = Readonly<{
  deps: PbDependencies;
  config: PbConfig;
  local: PbLocalMigrations;
  applicationName: string;
  baseline: PbBaseline | null;
  checkpointRecord: PbCheckpointRecord | null;
  secrets: { ownerPassword: string; neonApiKey: string };
  fetchImpl: typeof fetch;
  connectionString: string;
}>;

async function verifyPbIdentity(context: PbContext) {
  const { deps, config, baseline, secrets, fetchImpl } = context;
  const branch = await verifyPbNeonBranch(secrets.neonApiKey, fetchImpl);
  await verifyPbNeonEndpoint(config, secrets.neonApiKey, fetchImpl);
  deps.log(`pb-migration: neon branch=${branch.id} parent=${branch.parentId} state=${branch.currentState} endpoint=${config.endpointId} type=read_write`);
  if (baseline && (baseline.branch.createdAt !== branch.createdAt || baseline.branch.protected !== branch.protected)) {
    fail("NEON_BRANCH_VERIFICATION_FAILED", "branch-changed-since-baseline");
  }
  return branch;
}

// The recovery checkpoint is re-verified from scratch every time it is relied
// on: Neon metadata, its endpoint, and a fresh read-only snapshot of its data,
// which must still equal the baseline. A read-write checkpoint endpoint is
// therefore acceptable: any write to it is detected before migration.
async function verifyCheckpointState(context: PbContext) {
  const { deps, baseline, checkpointRecord, secrets, fetchImpl } = context;
  const recorded = checkpointRecord!.checkpoint;
  const stage = "CHECKPOINT_VERIFICATION_FAILED";
  const current = await getNeonBranch(recorded.branchId, secrets.neonApiKey, fetchImpl, stage);
  assertCheckpointBranch(current, baseline!.capturedAt, deps.now());
  if (
    current.createdAt !== recorded.createdAt ||
    current.name !== recorded.name ||
    current.parentId !== recorded.parentId
  ) {
    fail(stage, "checkpoint-changed");
  }
  const endpointType = await verifyEndpoint(
    recorded.branchId,
    recorded.endpointId,
    recorded.host,
    ["read_only", "read_write"],
    secrets.neonApiKey,
    fetchImpl,
    stage
  );
  if (endpointType !== recorded.endpointType) fail(stage, "checkpoint-endpoint-changed");
  const database = await connectVerified(
    deps,
    pbOwnerConnectionString(recorded.host, secrets.ownerPassword, context.applicationName),
    "none"
  );
  try {
    const snapshot = await inStage(stage, "none", () => readSnapshot(database, context.applicationName));
    await inStage(stage, "none", () => {
      assertPbPreMigrationState(snapshot.state);
      assertUnchanged("checkpoint", baseline!.state, snapshot.state);
    });
  } finally {
    await database.$disconnect().catch(() => undefined);
  }
  deps.log(`pb-migration: checkpoint=${recorded.branchId} endpoint_type=${endpointType} data=MATCH`);
}

// Every dry-run/migrate precondition, on fresh connections. migrate runs it
// twice: before the confirmations and again after them, immediately before
// the migration process starts.
async function verifyMigratePreconditions(context: PbContext, phase: "before-confirmation" | "after-confirmation") {
  const { deps, baseline, connectionString } = context;
  await verifyPbIdentity(context);
  await verifyCheckpointState(context);
  const database = await connectVerified(deps, connectionString, "none");
  try {
    const snapshot = await inStage("PREFLIGHT_STATE_MISMATCH", "none", () =>
      readSnapshot(database, context.applicationName)
    );
    logSummary(deps, snapshot);
    await inStage("PREFLIGHT_STATE_MISMATCH", "none", () => assertPbPreMigrationState(snapshot.state));
    // Any write since the baseline (including a sign-in, which changes
    // Session and AuthenticationChallenge) stops the run.
    await inStage("BASELINE_MISMATCH", "none", () => assertUnchanged("unchanged", baseline!.state, snapshot.state));
    assertActivity(snapshot.activity, "write", "WRITE_FREE_WINDOW_INVALID");
    assertBaselineAge(baseline!, deps.now());
  } finally {
    await database.$disconnect().catch(() => undefined);
  }
  deps.log(
    `pb-migration: ${phase} checks=PASS (identity, checkpoint data, baseline=MATCH, ` +
      "no runtime or other owner session, no prepared transaction, no advisory lock, window)"
  );
}

async function runMigrateMode(context: PbContext): Promise<PbOutcome> {
  const { deps, config, baseline, secrets, connectionString } = context;
  await verifyMigratePreconditions(context, "before-confirmation");
  deps.log(`pb-migration: plan statement=guarded prisma migrate deploy of ${PB_MIGRATION_NAME} (exactly once, no retry)`);
  deps.log("pb-migration: plan runtime_grant=NOT IN THIS STEP (acl-apply is separately authorized)");
  if (config.mode === "dry-run") {
    deps.log("pb-migration: DRY RUN PASS (read-only; no write statement sent; migration not run)");
    return "DRY_RUN_PASS";
  }

  deps.log("pb-migration: staging runs ad7577f (pre-4e29a12). Confirm it is not attached to this branch and no client can write.");
  deps.log(
    "pb-migration: Prisma passes the owner connection URL, including the password, to its schema engine as a process argument. " +
      "Run only on a controlled single-operator host; rotate the neondb_owner password after acceptance (separately authorized)."
  );
  const confirmations: Array<[string, string, string]> = [
    [PB_WRITE_FREE_ATTESTATION, "to attest the write-free window", "write-free-attestation"],
    [PB_CONTROLLED_HOST_ATTESTATION, "to attest a controlled single-operator host", "controlled-host-attestation"],
    [pbTypedPhrase("migrate"), "to run the migration once", "typed-phrase"],
  ];
  for (const [expected, purpose, reason] of confirmations) {
    const typed = await inStage("CONFIRMATION_REJECTED", "none", () =>
      deps.confirm(`Type exactly "${expected}" ${purpose}: `)
    );
    if (typed !== expected) fail("CONFIRMATION_REJECTED", reason);
  }

  // The prompts can stay open indefinitely: re-verify everything now. The
  // local files are re-read last, immediately before Prisma starts.
  await verifyMigratePreconditions(context, "after-confirmation");
  const localNow = await inStage("LOCAL_MIGRATION_MISMATCH", "none", () => deps.localMigrations());
  assertLocalFilesUnchanged(context.local, localNow);
  deps.log("pb-migration: local_files=PASS (re-read last; migrations, checksums and pinned digests unchanged)");
  deps.log("pb-migration: pre_spawn_checks=PASS (the migration process has NOT been started yet)");

  let result: PbMigrationResult;
  let started = false;
  try {
    result = await deps.runGuardedMigration(
      pbMigrationChildEnvironment(config, secrets.ownerPassword, deps.environment),
      () => {
        if (started) return;
        started = true;
        deps.log(
          "pb-migration: migration_process=STARTED (the owner password has been handed to the migration process; " +
            "rotate neondb_owner after the outcome is settled, whatever the result)"
        );
      }
    );
  } catch {
    fail("MIGRATION_OUTCOME_UNKNOWN", "migration-process-error", "unknown");
  }
  const reason = migrationOutcomeReason(result);
  if (reason) fail("MIGRATION_OUTCOME_UNKNOWN", reason, "unknown");
  deps.log("pb-migration: guarded migration process group exited 0 with no surviving process; verifying on a new connection");

  const database = await connectVerified(deps, connectionString, "committed");
  try {
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolvePromise) => setTimeout(resolvePromise, ms)));
    let after = await inStage("POST_MIGRATION_VERIFICATION_FAILED", "committed", () =>
      readSnapshot(database, context.applicationName)
    );
    for (let attempt = 1; attempt < PB_POST_MIGRATION_QUIET_ATTEMPTS && !isQuiet(after.activity); attempt += 1) {
      await sleep(PB_POST_MIGRATION_QUIET_INTERVAL_MS);
      after = await inStage("POST_MIGRATION_VERIFICATION_FAILED", "committed", () =>
        readSnapshot(database, context.applicationName)
      );
    }
    logSummary(deps, after);
    // No migration session, advisory lock, or prepared transaction may remain.
    assertActivity(after.activity, "recovery", "POST_MIGRATION_VERIFICATION_FAILED", "committed");
    await inStage("POST_MIGRATION_VERIFICATION_FAILED", "committed", () =>
      assertPbMigratedState(baseline!.state, after.state)
    );
  } finally {
    await database.$disconnect().catch(() => undefined);
  }
  deps.log("pb-migration: MIGRATE PASS (0002 applied once; one ADMIN grant; runtime has NO access to TournamentRoleGrant until acl-apply)");
  return "MIGRATE_PASS";
}

// The pinned schema engine is the macOS arm64 binary; Prisma would select a
// different, unpinned engine on any other host (including x64 under Rosetta).
export const PB_REQUIRED_HOST = Object.freeze({ platform: "darwin", arch: "arm64" });

export async function runPersistentBetaMigration(deps: PbDependencies): Promise<PbOutcome> {
  const host = deps.host ? deps.host() : { platform: process.platform, arch: process.arch };
  if (host.platform !== PB_REQUIRED_HOST.platform || host.arch !== PB_REQUIRED_HOST.arch) {
    fail("LOCAL_MIGRATION_MISMATCH", "platform");
  }
  const config = await inStage("CONFIG_INVALID", "none", () => resolvePbConfig(deps.mode, deps.environment));
  const local = await inStage("LOCAL_MIGRATION_MISMATCH", "none", () => deps.localMigrations());
  assertLocalMigrations(local);
  const applicationName = deps.applicationName ?? createPbApplicationName();
  if (!PB_APPLICATION_NAME_PATTERN.test(applicationName)) fail("CONFIG_INVALID", "application-name");

  let baseline: PbBaseline | null = null;
  if (config.mode !== "preflight") {
    if (!deps.loadBaseline) fail("CONFIG_INVALID", "baseline-required");
    let raw: unknown;
    try {
      raw = await deps.loadBaseline();
    } catch {
      fail("BASELINE_INVALID", "baseline.unreadable");
    }
    baseline = await inStage("BASELINE_INVALID", "none", () => parsePbBaseline(raw, config));
  } else if (!deps.saveBaseline) {
    fail("CONFIG_INVALID", "baseline-output-required");
  }
  if (config.mode === "checkpoint-verify" && !deps.saveCheckpoint) fail("CONFIG_INVALID", "checkpoint-output-required");
  let checkpointRecord: PbCheckpointRecord | null = null;
  if (config.mode === "dry-run" || config.mode === "migrate") {
    if (!deps.loadCheckpoint) fail("CONFIG_INVALID", "checkpoint-required");
    let raw: unknown;
    try {
      raw = await deps.loadCheckpoint();
    } catch {
      fail("CHECKPOINT_RECORD_INVALID", "checkpoint.unreadable");
    }
    checkpointRecord = await inStage("CHECKPOINT_RECORD_INVALID", "none", () =>
      parsePbCheckpointRecord(raw, baseline!)
    );
  }

  const secrets = await inStage("CONFIG_INVALID", "none", () => deps.readSecrets());
  assertSecret(secrets.ownerPassword, "owner-password");
  assertSecret(secrets.neonApiKey, "neon-api-key");
  const context: PbContext = {
    deps,
    config,
    local,
    applicationName,
    baseline,
    checkpointRecord,
    secrets,
    fetchImpl: deps.fetchImpl ?? fetch,
    connectionString: pbOwnerConnectionString(config.directHost, secrets.ownerPassword, applicationName),
  };

  if (config.mode === "dry-run" || config.mode === "migrate") return runMigrateMode(context);

  const branch = await verifyPbIdentity(context);
  let database: AclRecoveryDatabase | null = await connectVerified(deps, context.connectionString, "none");
  try {
    const snapshot = await inStage(
      config.mode === "postflight" ? "POSTFLIGHT_FAILED" : "PREFLIGHT_STATE_MISMATCH",
      "none",
      () => readSnapshot(database!, applicationName)
    );
    logSummary(deps, snapshot);
    const current = snapshot.state;

    if (config.mode === "validate") {
      // A recovery decision needs a quiet database: no surviving migration
      // session, advisory lock, or prepared transaction.
      assertActivity(snapshot.activity, "recovery", "VALIDATION_UNEXPECTED_STATE");
      const { phase, reason } = classifyPbState(baseline!.state, current);
      deps.log(`pb-migration: phase=${phase}${reason ? ` first_difference=${safeReason(reason)}` : ""}`);
      if (phase === "UNEXPECTED") fail("VALIDATION_UNEXPECTED_STATE", reason ?? "unspecified");
      return `VALIDATE_${phase}`;
    }

    if (config.mode === "postflight") {
      assertActivity(snapshot.activity, "preflight", "POSTFLIGHT_FAILED");
      await inStage("POSTFLIGHT_FAILED", "none", () => assertPbCompleteState(baseline!.state, current));
      deps.log("pb-migration: POSTFLIGHT PASS (24 tables, 0002 recorded, one ADMIN grant, runtime SELECT,INSERT,DELETE, owner all eight, all other data identical to baseline)");
      deps.log("pb-migration: NOT AUTHORIZED BY THIS RESULT: reopening traffic, changing Vercel variables, deploying, or rotating credentials. Staging still runs ad7577f (pre-4e29a12, reads TournamentMembership.role).");
      return "POSTFLIGHT_PASS";
    }

    if (config.mode === "acl-rehearse" || config.mode === "acl-apply") {
      await inStage("ACL_STATE_MISMATCH", "none", () => assertPbMigratedState(baseline!.state, current));
      assertActivity(snapshot.activity, "write", "WRITE_FREE_WINDOW_INVALID");
      return await runRuntimeGrant(deps, config.mode, baseline!, current, context, () => database, (next) => {
        database = next;
      });
    }

    // preflight and checkpoint-verify: the exact pre-migration state.
    await inStage("PREFLIGHT_STATE_MISMATCH", "none", () => assertPbPreMigrationState(current));
    assertActivity(snapshot.activity, "preflight", "PREFLIGHT_STATE_MISMATCH");

    if (config.mode === "preflight") {
      await inStage("CONFIG_INVALID", "none", () =>
        deps.saveBaseline!(createPbBaseline(config, current, branch, deps.now()))
      );
      deps.log("pb-migration: PREFLIGHT PASS (read-only; no write statement sent; a write freeze is NOT verified by this step)");
      return "PREFLIGHT_PASS";
    }

    await inStage("BASELINE_MISMATCH", "none", () => assertUnchanged("unchanged", baseline!.state, current));
    deps.log("pb-migration: baseline=MATCH (no write observed since the baseline)");
    return await verifyCheckpoint(deps, config, baseline!, context.secrets, applicationName);
  } finally {
    if (database) await database.$disconnect().catch(() => undefined);
  }
}

async function verifyCheckpoint(
  deps: PbDependencies,
  config: PbConfig,
  baseline: PbBaseline,
  secrets: { ownerPassword: string; neonApiKey: string },
  applicationName: string
): Promise<PbOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const target = config.checkpoint!;
  const branch = await getNeonBranch(target.branchId, secrets.neonApiKey, fetchImpl, "CHECKPOINT_VERIFICATION_FAILED");
  assertCheckpointBranch(branch, baseline.capturedAt, deps.now());
  const endpointType = await verifyEndpoint(
    target.branchId,
    target.endpointId,
    target.host,
    ["read_only", "read_write"],
    secrets.neonApiKey,
    fetchImpl,
    "CHECKPOINT_VERIFICATION_FAILED"
  );
  // The checkpoint inherits the Persistent Beta marker; its own identity is the
  // Neon branch ID verified above.
  const checkpointDatabase = await connectVerified(
    deps,
    pbOwnerConnectionString(target.host, secrets.ownerPassword, applicationName),
    "none"
  );
  try {
    const snapshot = await inStage("CHECKPOINT_VERIFICATION_FAILED", "none", () =>
      readSnapshot(checkpointDatabase, applicationName)
    );
    await inStage("CHECKPOINT_VERIFICATION_FAILED", "none", () => {
      assertPbPreMigrationState(snapshot.state);
      assertUnchanged("checkpoint", baseline.state, snapshot.state);
    });
  } finally {
    await checkpointDatabase.$disconnect().catch(() => undefined);
  }
  const verifiedAt = deps.now();
  await inStage("CONFIG_INVALID", "none", () =>
    deps.saveCheckpoint!({
      format: PB_CHECKPOINT_FORMAT,
      version: 1,
      baselineDigest: baseline.stateDigest,
      verifiedAt: verifiedAt.toISOString(),
      checkpoint: {
        branchId: branch.id,
        name: branch.name,
        parentId: branch.parentId,
        createdAt: branch.createdAt,
        parentLsn: branch.parentLsn,
        parentTimestamp: branch.parentTimestamp,
        protected: branch.protected,
        endpointId: target.endpointId,
        endpointType,
        host: target.host,
      },
    })
  );
  deps.log(`pb-migration: CHECKPOINT VERIFIED (branch=${branch.id} endpoint_type=${endpointType}; identical to baseline and to live Persistent Beta)`);
  return "CHECKPOINT_VERIFIED";
}

async function runRuntimeGrant(
  deps: PbDependencies,
  mode: "acl-rehearse" | "acl-apply",
  baseline: PbBaseline,
  migrated: PbState,
  context: PbContext,
  getDatabase: () => AclRecoveryDatabase | null,
  setDatabase: (database: AclRecoveryDatabase | null) => void
): Promise<PbOutcome> {
  const phrase = pbTypedPhrase(mode);
  deps.log(`pb-migration: plan statement_1=${PB_RUNTIME_GRANT_STATEMENT}`);
  deps.log(
    mode === "acl-rehearse"
      ? "pb-migration: plan outcome=ALWAYS ROLL BACK"
      : "pb-migration: plan outcome=COMMIT ONLY IF EVERY IN-TRANSACTION CHECK PASSES"
  );
  const typed = await inStage("CONFIRMATION_REJECTED", "none", () =>
    deps.confirm(`Type exactly "${phrase}" to continue: `)
  );
  if (typed !== phrase) fail("CONFIRMATION_REJECTED", "typed-phrase");

  let callbackCompleted = false;
  let rollbackAcknowledged = false;
  const rehearsalRollback = new Error("rehearsal rollback");
  try {
    await getDatabase()!.$transaction(async (transaction) => {
      for (const statement of ACL_RECOVERY_WRITE_SETTINGS) await transaction.$executeRawUnsafe(statement);
      const before = await readPbSnapshot(transaction, context.applicationName);
      assertPbMigratedState(baseline.state, before.state);
      expectEqual("unchanged", migrated, before.state);
      // The prompt can stay open indefinitely: a session that appeared since
      // the pre-prompt check stops the GRANT before it is sent.
      const busy = activityProblem(before.activity, "write");
      if (busy) mismatch(`activity.${busy}`);
      await transaction.$executeRawUnsafe(PB_RUNTIME_GRANT_STATEMENT);
      const after = await readPbSnapshot(transaction, context.applicationName);
      assertPbCompleteState(baseline.state, after.state);
      if (mode === "acl-rehearse") {
        try {
          await transaction.$executeRawUnsafe(ACL_RECOVERY_REHEARSAL_ROLLBACK);
          rollbackAcknowledged = true;
        } catch {
          // Outcome unknown; reported below.
        }
        throw rehearsalRollback;
      }
      callbackCompleted = true;
    }, ACL_RECOVERY_TRANSACTION_OPTIONS);
  } catch (error) {
    if (mode === "acl-rehearse" && error === rehearsalRollback) {
      if (!rollbackAcknowledged) fail("ROLLBACK_VERIFICATION_FAILED", "rollback-unacknowledged", "unknown");
    } else if (callbackCompleted) {
      fail("COMMIT_OUTCOME_UNKNOWN", aclRecoveryErrorReason(error), "unknown");
    } else if (isMismatch(error)) {
      fail("ACL_VERIFICATION_FAILED", error.reason, "not-committed");
    } else {
      fail("ACL_TRANSACTION_FAILED", aclRecoveryErrorReason(error), "not-committed");
    }
  }

  // Never verify through the pool that ran the write transaction.
  const writeClient = getDatabase()!;
  setDatabase(null);
  await writeClient.$disconnect().catch(() => undefined);
  deps.log(
    `pb-migration: in_transaction_checks=PASS transaction=${mode === "acl-rehearse" ? "ROLLED BACK" : "COMMITTED"} write_connection=CLOSED verification_connection=NEW`
  );
  const writes: PbWrites = mode === "acl-rehearse" ? "unknown" : "committed";
  const stage = mode === "acl-rehearse" ? "ROLLBACK_VERIFICATION_FAILED" : "POST_COMMIT_VERIFICATION_FAILED";
  const fresh = await connectVerified(deps, context.connectionString, writes);
  setDatabase(fresh);
  const verified = await inStage(stage, writes, () => readSnapshot(fresh, context.applicationName));
  await inStage(stage, writes, () => {
    if (mode === "acl-rehearse") assertUnchanged("unchanged", migrated, verified.state);
    else assertPbCompleteState(baseline.state, verified.state);
  });
  if (mode === "acl-apply") assertActivity(verified.activity, "recovery", stage, writes);
  if (mode === "acl-rehearse") {
    deps.log("pb-migration: ACL REHEARSAL PASS (state identical to the migrated state after rollback)");
    return "ACL_REHEARSAL_PASS";
  }
  deps.log("pb-migration: ACL APPLY PASS (runtime SELECT,INSERT,DELETE; owner all eight; now run postflight in a new process)");
  return "ACL_APPLY_PASS";
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function parsePbArguments(argv: readonly string[]) {
  const [mode, ...rest] = argv;
  const flags = new Map<string, string>();
  const allowed = ["--baseline", "--baseline-out", "--checkpoint", "--checkpoint-out"];
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index]!;
    const value = rest[index + 1];
    if (!allowed.includes(flag) || value === undefined || flags.has(flag)) fail("CONFIG_INVALID", "arguments");
    flags.set(flag, value);
  }
  const expected: Record<string, readonly string[]> = {
    preflight: ["--baseline-out"],
    "checkpoint-verify": ["--baseline", "--checkpoint-out"],
    "dry-run": ["--baseline", "--checkpoint"],
    migrate: ["--baseline", "--checkpoint"],
    "acl-rehearse": ["--baseline"],
    "acl-apply": ["--baseline"],
    postflight: ["--baseline"],
    validate: ["--baseline"],
  };
  const required = expected[mode ?? ""];
  if (!required || JSON.stringify([...flags.keys()].sort()) !== JSON.stringify([...required].sort())) {
    fail("CONFIG_INVALID", "arguments");
  }
  const path = (flag: string) => {
    const value = flags.get(flag);
    if (value === undefined) return undefined;
    try {
      return assertBaselinePath(value);
    } catch (error) {
      if (error instanceof AclRecoveryError) fail("CONFIG_INVALID", error.reason);
      throw error;
    }
  };
  const output = (flag: string) => {
    const value = path(flag);
    if (value === undefined) return undefined;
    try {
      return assertBaselineOutputAvailable(value);
    } catch (error) {
      if (error instanceof AclRecoveryError) fail("CONFIG_INVALID", error.reason);
      throw error;
    }
  };
  return {
    mode: mode!,
    baselineIn: path("--baseline"),
    baselineOut: output("--baseline-out"),
    checkpointIn: path("--checkpoint"),
    checkpointOut: output("--checkpoint-out"),
  };
}

export async function readLocalMigrations(): Promise<PbLocalMigrations> {
  const directory = join(REPOSITORY_ROOT, MIGRATIONS_DIRECTORY);
  const entries = await readdir(directory, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const checksums: Record<string, string> = {};
  for (const name of directories) {
    try {
      const sql = await readFile(join(directory, name, "migration.sql"));
      checksums[name] = createHash("sha256").update(sql).digest("hex");
    } catch {
      checksums[name] = "unreadable";
    }
  }
  let lockProvider: string | null = null;
  try {
    const lock = await readFile(join(directory, "migration_lock.toml"), "utf8");
    lockProvider = /^provider\s*=\s*"([a-z]+)"\s*$/mu.exec(lock)?.[1] ?? null;
  } catch {
    lockProvider = null;
  }
  const migrationEntries: string[] = [];
  const walk = async (relative: string) => {
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path);
      else migrationEntries.push(entry.isFile() ? path : `${path}:not-a-regular-file`);
    }
  };
  await walk("");
  const fileDigests: Record<string, string> = {};
  for (const path of PB_INTEGRITY_FILES) {
    try {
      fileDigests[path] = createHash("sha256").update(await readFile(join(REPOSITORY_ROOT, path))).digest("hex");
    } catch {
      fileDigests[path] = "unreadable";
    }
  }
  let prismaVersion: string | null = null;
  try {
    const manifest = JSON.parse(await readFile(join(REPOSITORY_ROOT, "node_modules/prisma/package.json"), "utf8")) as {
      version?: unknown;
    };
    prismaVersion = typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    prismaVersion = null;
  }
  return { directories, checksums, lockProvider, migrationEntries, fileDigests, prismaVersion };
}

export type PbProcessApi = Readonly<{
  // process.kill semantics; a negative pid addresses the whole process group.
  kill(pid: number, signal: NodeJS.Signals | 0): void;
}>;

export type PbProcessGroupOptions = Readonly<{
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  timeoutMs: number;
  // How long the group gets after SIGTERM before SIGKILL, and after SIGKILL
  // before it is reported as surviving.
  graceMs: number;
  // How long descendants may outlive a wrapper that exited on its own.
  settleMs: number;
  signalSource?: Pick<NodeJS.EventEmitter, "on" | "off">;
  processApi?: PbProcessApi;
  platform?: NodeJS.Platform;
  // Absolute supervision limit. Defaults to timeout + settle + 3 x grace. When
  // it expires the group is terminated and the result is never a success.
  hardDeadlineMs?: number;
  // Test hook: the process-group leader's pid.
  onSpawn?: (pid: number) => void;
}>;

const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

const delay = (ms: number) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function waitUntil(condition: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await delay(25);
  }
  return condition();
}

// Runs a command as the leader of its own process group (setsid on macOS and
// Linux) so that a timeout or an operator interrupt can terminate the whole
// tree, not only the wrapper. Output is never forwarded: Prisma diagnostics may
// name the host. The tool's own SIGINT/SIGTERM/SIGHUP are intercepted while
// the group runs; they terminate the group and are reported as interrupted.
export function runProcessGroup(options: PbProcessGroupOptions): Promise<PbMigrationResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "linux") {
    return Promise.resolve({ code: null, signal: null, error: true });
  }
  const api = options.processApi ?? { kill: (pid: number, signal: NodeJS.Signals | 0) => process.kill(pid, signal) };
  const signals = options.signalSource ?? process;

  return new Promise((resolvePromise) => {
    let child: ChildProcess;
    try {
      child = spawn(options.command, [...options.args], {
        cwd: options.cwd,
        env: { ...options.env } as unknown as NodeJS.ProcessEnv,
        stdio: "ignore",
        shell: false,
        detached: true,
      });
    } catch {
      resolvePromise({ code: null, signal: null, error: true });
      return;
    }
    const groupId = child.pid;
    if (groupId !== undefined) options.onSpawn?.(groupId);
    let timedOut = false;
    let interrupted: string | null = null;
    let terminating: Promise<void> | null = null;

    const groupAlive = () => {
      if (groupId === undefined) return false;
      try {
        api.kill(-groupId, 0);
        return true;
      } catch (error) {
        return (error as { code?: unknown } | null)?.code === "EPERM";
      }
    };
    const signalGroup = (signal: NodeJS.Signals) => {
      if (groupId === undefined) return;
      try {
        api.kill(-groupId, signal);
      } catch {
        // Already gone.
      }
    };
    const terminate = () => {
      terminating ??= (async () => {
        signalGroup("SIGTERM");
        if (await waitUntil(() => !groupAlive(), options.graceMs)) return;
        signalGroup("SIGKILL");
        await waitUntil(() => !groupAlive(), options.graceMs);
      })();
      return terminating;
    };
    const onSignal = (signal: NodeJS.Signals) => {
      interrupted ??= signal;
      void terminate();
    };
    const listeners = FORWARDED_SIGNALS.map((signal) => {
      const listener = () => onSignal(signal);
      signals.on(signal, listener);
      return [signal, listener] as const;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      void terminate();
    }, options.timeoutMs);
    let deadlineExceeded = false;
    // Never wait forever for a leader whose exit is never observed.
    const hardDeadline = setTimeout(() => {
      if (settled) return;
      settled = true;
      deadlineExceeded = true;
      void finish(null, null, false);
    }, options.hardDeadlineMs ?? options.timeoutMs + options.settleMs + 3 * options.graceMs);

    const finish = async (code: number | null, signal: NodeJS.Signals | null, error: boolean) => {
      clearTimeout(timer);
      clearTimeout(hardDeadline);
      if (deadlineExceeded) await terminate();
      let descendantsOutlivedWrapper = false;
      if (!terminating && groupAlive()) {
        // The wrapper exited, but something it started is still running.
        if (!(await waitUntil(() => !groupAlive(), options.settleMs))) {
          descendantsOutlivedWrapper = true;
          await terminate();
        }
      }
      if (terminating) await terminating;
      const survivors = groupAlive();
      for (const [name, listener] of listeners) signals.off(name, listener);
      // An unkillable or unobserved leader must not keep this process alive
      // after the failure has been reported.
      if (survivors || deadlineExceeded) child.unref();
      resolvePromise({ code, signal, error, timedOut, interrupted, descendantsOutlivedWrapper, survivors, deadlineExceeded });
    };
    let settled = false;
    child.once("error", () => {
      if (settled) return;
      settled = true;
      void finish(null, null, true);
    });
    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      void finish(code, signal, false);
    });
  });
}

export const PB_MIGRATION_TIMEOUT_MS = 10 * 60 * 1000;
export const PB_MIGRATION_GRACE_MS = 30 * 1000;

export function spawnGuardedMigration(
  environment: Readonly<Record<string, string>>,
  onStarted: () => void
): Promise<PbMigrationResult> {
  return runProcessGroup({
    command: process.execPath,
    args: ["--import", "tsx", "scripts/postgresql/migrate-deploy.ts"],
    cwd: REPOSITORY_ROOT,
    env: environment,
    timeoutMs: PB_MIGRATION_TIMEOUT_MS,
    graceMs: PB_MIGRATION_GRACE_MS,
    settleMs: PB_MIGRATION_GRACE_MS,
    onSpawn: () => onStarted(),
  });
}

async function writeExclusive(path: string, value: unknown) {
  try {
    await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    fail("CONFIG_INVALID", code === "EEXIST" ? "output-exists" : "output-unwritable");
  }
}

// Once the migration process has been started, the run must end with a
// definitive OUTCOME or FAIL line. If the tool exits, or receives a signal
// outside the supervised window, without one, it prints writes=unknown.
export function createPbOutcomeGuard() {
  let spawned = false;
  let supervising = false;
  let reported = false;
  const line = (reason: string) =>
    `pb-migration: FAIL stage=MIGRATION_OUTCOME_UNKNOWN reason=${safeReason(reason)} writes=unknown ` +
    "action=run-validate-read-only-before-anything-else\n";
  return {
    spawnStarted() {
      spawned = true;
      supervising = true;
    },
    spawnFinished() {
      supervising = false;
    },
    reported() {
      reported = true;
    },
    // What to print when the process exits; null when nothing is owed.
    exitLine() {
      return spawned && !reported ? line("ended-without-definitive-result") : null;
    },
    // What to do on a signal: the supervisor handles signals while it runs.
    signalAction(signal: string): { exit: boolean; line: string | null } {
      if (supervising) return { exit: false, line: null };
      return { exit: true, line: spawned && !reported ? line(`interrupted-${signal}`) : null };
    },
  };
}

const outcomeGuard = createPbOutcomeGuard();

async function main(argv: readonly string[]) {
  const args = parsePbArguments(argv);
  const outcome = await runPersistentBetaMigration({
    mode: args.mode,
    environment: process.env,
    async readSecrets() {
      const ownerPassword = await readHiddenLine(`${PB_TARGET.ownerRole} password (hidden): `);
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
      return new PrismaClient({ adapter: new PrismaNeon({ connectionString }) }) as unknown as AclRecoveryDatabase;
    },
    localMigrations: readLocalMigrations,
    loadBaseline: args.baselineIn ? async () => JSON.parse(await readFile(args.baselineIn!, "utf8")) : undefined,
    saveBaseline: args.baselineOut ? (baseline) => writeExclusive(args.baselineOut!, baseline) : undefined,
    loadCheckpoint: args.checkpointIn ? async () => JSON.parse(await readFile(args.checkpointIn!, "utf8")) : undefined,
    saveCheckpoint: args.checkpointOut ? (record) => writeExclusive(args.checkpointOut!, record) : undefined,
    async runGuardedMigration(environment, onStarted) {
      outcomeGuard.spawnStarted();
      const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
      for (const signal of signals) {
        process.on(signal, () => {
          const action = outcomeGuard.signalAction(signal);
          if (action.line) {
            writeSync(2, action.line);
            outcomeGuard.reported();
          }
          if (action.exit) process.exit(1);
        });
      }
      process.on("exit", () => {
        const line = outcomeGuard.exitLine();
        if (line) writeSync(2, line);
      });
      try {
        return await spawnGuardedMigration(environment, onStarted);
      } finally {
        outcomeGuard.spawnFinished();
      }
    },
    now: () => new Date(),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  process.stdout.write(`pb-migration: OUTCOME=${outcome}\n`);
  outcomeGuard.reported();
}

export function runPersistentBetaMigrationCli(argv: readonly string[] = process.argv.slice(2)) {
  return main(argv).then(
    () => {
      process.exitCode = 0;
    },
    (error) => {
      process.stderr.write(formatPbMigrationFailure(error));
      outcomeGuard.reported();
      process.exitCode = 1;
    }
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runPersistentBetaMigrationCli();
}
