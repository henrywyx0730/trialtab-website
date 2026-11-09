// PostgreSQL migration acceptance harness (0001 -> 0002).
//
// An operator-controlled, fail-closed acceptance tool for migrating an
// inherited `neondb` database to the multi-role schema. It is deliberately
// separate from the disposable-write runtime contract: this harness requires
// the exact new child branch, its direct endpoint, the exact `neondb` database,
// an explicit Beta partition, and an explicit confirmation, and it rejects the
// Persistent Beta and Official targets outright.
//
// Secret handling: credentials arrive only through process environment
// variables supplied by the operator's local Terminal session. This module
// never prints or persists a connection string, password, or token.

import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

import {
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  assertPostgresqlDatabaseIdentityRow,
  createPostgresqlDatabaseIdentityComment,
  type PostgresqlDatabaseIdentityRow,
} from "../../lib/database/postgresql-database-identity";

import { approvedPostgresqlMigration } from "./migration-registry";

// This harness accepts exactly the 0001 -> 0002 migration. Its pins derive from
// the reviewed registry by name, so later registry entries never widen it.
const ACCEPTANCE_BASELINE_MIGRATION = approvedPostgresqlMigration("0001_complete_foundation");
const ACCEPTANCE_TARGET_MIGRATION = approvedPostgresqlMigration("0002_add_tournament_role_grants");

const CONFIGURATION_ERROR = "PostgreSQL migration acceptance configuration is invalid.";
const VERIFICATION_ERROR = "PostgreSQL migration acceptance verification failed.";

const PERSISTENT_BETA_BRANCH_ID = "br-sweet-bonus-b8zw7grz";
const PREVIOUS_DISPOSABLE_BRANCH_ID = "br-cold-brook-b8fp04vp";
const EXPECTED_DATABASE = "neondb";
const EXPECTED_RUNTIME_ROLE = "trialtab_beta_runtime_01";

export const MIGRATION_ACCEPTANCE_STAGES = [
  "CONFIG_INVALID",
  "NEON_PARENT_VERIFICATION_FAILED",
  "DATABASE_CONNECT_FAILED",
  "INHERITED_MARKER_MISMATCH",
  "PRE_SNAPSHOT_FAILED",
  "FIXTURE_PREPARATION_FAILED",
  "CHILD_MARKER_UPDATE_FAILED",
  "GUARDED_MIGRATION_FAILED",
  "RUNTIME_ACL_APPLY_FAILED",
  "RUNTIME_ACL_VERIFY_FAILED",
  "BACKFILL_VERIFICATION_FAILED",
  "CATALOG_VERIFICATION_FAILED",
  "POSTFLIGHT_FAILED",
] as const;

export type MigrationAcceptanceStage =
  (typeof MIGRATION_ACCEPTANCE_STAGES)[number];

export const MIGRATION_ACCEPTANCE_ERROR_CATEGORIES = [
  "CONFIGURATION",
  "AUTHENTICATION",
  "TIMEOUT",
  "CONNECTIVITY",
  "UPSTREAM_RESPONSE",
  "IDENTITY_MISMATCH",
  "READ_FAILED",
  "TRANSACTION_FAILED",
  "WRITE_FAILED",
  "SUBPROCESS_FAILED",
  "AUTHORIZATION_MISMATCH",
  "BACKFILL_MISMATCH",
  "CATALOG_MISMATCH",
  "UNKNOWN",
] as const;

export type MigrationAcceptanceErrorCategory =
  (typeof MIGRATION_ACCEPTANCE_ERROR_CATEGORIES)[number];

export type MigrationAcceptanceFailure = Readonly<{
  stage: MigrationAcceptanceStage;
  category: MigrationAcceptanceErrorCategory;
  persistentWritesMayHaveOccurred: boolean;
  operatorInvestigationRequired: boolean;
}>;

// The 23 pre-0002 application tables plus the new TournamentRoleGrant table.
export const EXPECTED_PRE_MIGRATION_TABLES = Object.freeze([
  ...ACCEPTANCE_BASELINE_MIGRATION.introducedTables,
]);

if (ACCEPTANCE_TARGET_MIGRATION.introducedTables.length !== 1) {
  throw new Error("Migration acceptance expects exactly one new table.");
}
export const NEW_MIGRATION_TABLE = ACCEPTANCE_TARGET_MIGRATION.introducedTables[0]!;

// Deterministic synthetic legacy fixtures used only on the verified child
// branch when the inherited database lacks the required legacy roles. Their
// IDs carry this prefix so real inherited rows stay distinguishable.
export const SYNTHETIC_FIXTURE_PREFIX = "synthetic-acceptance-" as const;

export const SYNTHETIC_FIXTURE_ROLES = [
  "ADMIN",
  "JUDGE",
  "PARTICIPANT",
] as const;

export const EXPECTED_POST_MIGRATION_TABLES = Object.freeze([
  ...EXPECTED_PRE_MIGRATION_TABLES,
  NEW_MIGRATION_TABLE,
] as const);

export type MigrationAcceptanceTarget = Readonly<{
  branchId: string;
  parentBranchId: typeof PERSISTENT_BETA_BRANCH_ID;
  projectId: string;
  apiKey: string;
  directHost: string;
  databaseName: typeof EXPECTED_DATABASE;
  dataPartition: "beta";
  role: string;
  runtimeRole: typeof EXPECTED_RUNTIME_ROLE;
  directUrl: string;
  confirmation: string;
}>;

export type MembershipSnapshotRow = Readonly<{
  id: string;
  userId: string;
  tournamentId: string;
  role: "ADMIN" | "JUDGE" | "PARTICIPANT";
}>;

export type MigrationSnapshot = Readonly<{
  tableCounts: Readonly<Record<string, number>>;
  memberships: readonly MembershipSnapshotRow[];
  migrationNames: readonly string[];
  roleGrants: readonly GrantRow[];
}>;

export type GrantRow = Readonly<{
  membershipId: string;
  role: string;
}>;

export class MigrationAcceptanceError extends Error {
  readonly safeCategory?: MigrationAcceptanceErrorCategory;

  constructor(
    message = CONFIGURATION_ERROR,
    safeCategory?: MigrationAcceptanceErrorCategory
  ) {
    super(message);
    this.name = "MigrationAcceptanceError";
    this.safeCategory = safeCategory;
  }
}

export class MigrationAcceptanceDiagnosticError extends Error {
  readonly failure: MigrationAcceptanceFailure;

  constructor(failure: MigrationAcceptanceFailure) {
    super("PostgreSQL migration acceptance stage failed.");
    this.name = "MigrationAcceptanceDiagnosticError";
    this.failure = Object.freeze({ ...failure });
  }
}

export async function runMigrationAcceptanceStage<T>(
  stage: MigrationAcceptanceStage,
  persistentWritesMayHaveOccurred: boolean,
  operation: () => Promise<T> | T
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof MigrationAcceptanceDiagnosticError) throw error;
    throw new MigrationAcceptanceDiagnosticError({
      stage,
      category: classifyMigrationAcceptanceError(stage, error),
      persistentWritesMayHaveOccurred,
      operatorInvestigationRequired: true,
    });
  }
}

export function formatMigrationAcceptanceFailure(error: unknown): string {
  const failure =
    error instanceof MigrationAcceptanceDiagnosticError
      ? error.failure
      : {
          stage: "CONFIG_INVALID" as const,
          category: "UNKNOWN" as const,
          persistentWritesMayHaveOccurred: false,
          operatorInvestigationRequired: true,
        };
  return [
    "migration-acceptance: FAIL",
    `stage=${failure.stage}`,
    `category=${failure.category}`,
    `persistent_writes=${failure.persistentWritesMayHaveOccurred ? "possible" : "not-indicated"}`,
    `operator_investigation=${failure.operatorInvestigationRequired ? "required" : "not-required"}`,
  ].join(" ") + "\n";
}

export async function runMigrationAcceptanceCli(
  operation: () => Promise<void>,
  writeError: (message: string) => void = (message) =>
    process.stderr.write(message)
): Promise<0 | 1> {
  try {
    await operation();
    return 0;
  } catch (error) {
    writeError(formatMigrationAcceptanceFailure(error));
    return 1;
  }
}

function defaultCategoryForStage(
  stage: MigrationAcceptanceStage
): MigrationAcceptanceErrorCategory {
  switch (stage) {
    case "CONFIG_INVALID":
      return "CONFIGURATION";
    case "NEON_PARENT_VERIFICATION_FAILED":
      return "UPSTREAM_RESPONSE";
    case "DATABASE_CONNECT_FAILED":
      return "CONNECTIVITY";
    case "INHERITED_MARKER_MISMATCH":
      return "IDENTITY_MISMATCH";
    case "PRE_SNAPSHOT_FAILED":
    case "POSTFLIGHT_FAILED":
      return "READ_FAILED";
    case "FIXTURE_PREPARATION_FAILED":
      return "TRANSACTION_FAILED";
    case "CHILD_MARKER_UPDATE_FAILED":
    case "RUNTIME_ACL_APPLY_FAILED":
      return "WRITE_FAILED";
    case "GUARDED_MIGRATION_FAILED":
      return "SUBPROCESS_FAILED";
    case "RUNTIME_ACL_VERIFY_FAILED":
      return "AUTHORIZATION_MISMATCH";
    case "BACKFILL_VERIFICATION_FAILED":
      return "BACKFILL_MISMATCH";
    case "CATALOG_VERIFICATION_FAILED":
      return "CATALOG_MISMATCH";
  }
}

function structuredErrorSignals(error: unknown): Set<string | number> {
  const signals = new Set<string | number>();
  const queue: Array<{ value: unknown; depth: number }> = [
    { value: error, depth: 0 },
  ];
  const seen = new Set<object>();
  while (queue.length > 0 && seen.size < 12) {
    const current = queue.shift();
    if (
      !current ||
      current.depth > 4 ||
      typeof current.value !== "object" ||
      current.value === null
    ) {
      continue;
    }
    if (seen.has(current.value)) continue;
    seen.add(current.value);
    const record = current.value as Record<string, unknown>;
    for (const key of ["code", "name", "status", "statusCode"] as const) {
      const value = record[key];
      if (typeof value === "string" || typeof value === "number") {
        signals.add(value);
      }
    }
    for (const key of ["cause", "meta", "error"] as const) {
      if (record[key] !== undefined) {
        queue.push({ value: record[key], depth: current.depth + 1 });
      }
    }
  }
  return signals;
}

function classifyMigrationAcceptanceError(
  stage: MigrationAcceptanceStage,
  error: unknown
): MigrationAcceptanceErrorCategory {
  if (error instanceof MigrationAcceptanceError && error.safeCategory) {
    return error.safeCategory;
  }
  const signals = structuredErrorSignals(error);
  if (
    signals.has(401) ||
    signals.has(403) ||
    signals.has("P1000") ||
    signals.has("28P01")
  ) {
    return "AUTHENTICATION";
  }
  if (
    signals.has("ETIMEDOUT") ||
    signals.has("UND_ERR_CONNECT_TIMEOUT") ||
    signals.has("AbortError")
  ) {
    return "TIMEOUT";
  }
  if (
    signals.has("ECONNREFUSED") ||
    signals.has("ENOTFOUND") ||
    signals.has("EAI_AGAIN") ||
    signals.has("P1001")
  ) {
    return "CONNECTIVITY";
  }
  return defaultCategoryForStage(stage);
}

function reject(
  message = CONFIGURATION_ERROR,
  safeCategory?: MigrationAcceptanceErrorCategory
): never {
  throw new MigrationAcceptanceError(message, safeCategory);
}

function required(environment: Readonly<Record<string, string | undefined>>, name: string) {
  const value = environment[name]?.trim();
  if (!value) reject();
  return value;
}

function validBranchId(value: string) {
  return /^br-[a-z0-9-]{8,}$/u.test(value);
}

function validDirectHost(value: string) {
  return (
    value.endsWith(".neon.tech") &&
    !value.includes("/") &&
    !value.includes(":") &&
    !value.split(".")[0].endsWith("-pooler")
  );
}

// The strict target guard. Fails closed on any missing, malformed, mismatched,
// persistent-Beta, old-disposable, or non-Beta value.
export function resolveMigrationAcceptanceTarget(
  environment: Readonly<Record<string, string | undefined>>
): MigrationAcceptanceTarget {
  const branchId = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_BRANCH_ID");
  const parentBranchId = required(
    environment,
    "TRIALTAB_MIGRATION_ACCEPTANCE_PARENT_BRANCH_ID"
  );
  const directHost = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_HOST");
  const databaseName = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_DATABASE");
  const dataPartition = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_PARTITION");
  const role = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_ROLE");
  const runtimeRole = required(
    environment,
    "TRIALTAB_MIGRATION_ACCEPTANCE_RUNTIME_ROLE"
  );
  const directUrl = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_DIRECT_URL");
  const confirmation = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_CONFIRM");
  const parentConfirmation = required(
    environment,
    "TRIALTAB_MIGRATION_ACCEPTANCE_PARENT_CONFIRM"
  );
  const projectId = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_PROJECT_ID");
  const apiKey = required(environment, "TRIALTAB_MIGRATION_ACCEPTANCE_NEON_API_KEY");

  let parsed: URL;
  try {
    parsed = new URL(directUrl);
  } catch {
    reject();
  }
  const urlRole = decodeURIComponent(parsed.username);
  const urlDatabase = decodeURIComponent(parsed.pathname.slice(1));
  const firstHostLabel = parsed.hostname.split(".")[0] ?? "";
  const sslModes = parsed.searchParams.getAll("sslmode");

  if (
    branchId === PERSISTENT_BETA_BRANCH_ID ||
    branchId === PREVIOUS_DISPOSABLE_BRANCH_ID ||
    !validBranchId(branchId) ||
    parentBranchId !== PERSISTENT_BETA_BRANCH_ID ||
    parentConfirmation !== `PARENT:${branchId}:${parentBranchId}` ||
    !validDirectHost(directHost) ||
    databaseName !== EXPECTED_DATABASE ||
    dataPartition !== "beta" ||
    !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/u.test(role) ||
    runtimeRole !== EXPECTED_RUNTIME_ROLE ||
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.password ||
    !parsed.hostname.endsWith(".neon.tech") ||
    firstHostLabel.endsWith("-pooler") ||
    parsed.hostname !== directHost ||
    urlDatabase !== EXPECTED_DATABASE ||
    urlRole !== role ||
    parsed.pathname.slice(1).includes("/") ||
    parsed.hash ||
    sslModes.length !== 1 ||
    !["require", "verify-full"].includes(sslModes[0] ?? "") ||
    confirmation !== `ACCEPTANCE:${databaseName}@${branchId}`
  ) {
    reject();
  }

  return Object.freeze({
    branchId,
    parentBranchId,
    projectId,
    apiKey,
    directHost,
    databaseName,
    dataPartition: "beta",
    role,
    runtimeRole: EXPECTED_RUNTIME_ROLE,
    directUrl,
    confirmation,
  });
}

// Builds the guarded migration environment for scripts/postgresql/migrate-deploy.ts.
// The acceptance harness reuses the guarded workflow; it never runs raw Prisma.
export function migrationEnvironmentForTarget(
  target: MigrationAcceptanceTarget
): Readonly<Record<string, string>> {
  return Object.freeze({
    TRIALTAB_POSTGRES_DIRECT_URL: target.directUrl,
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: target.databaseName,
    TRIALTAB_POSTGRES_EXPECTED_HOST: target.directHost,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: target.role,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: target.branchId,
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: target.dataPartition,
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "staging",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `staging:${target.databaseName}@${target.directHost}`,
  });
}

// Snapshot comparison: every pre-existing table count must be unchanged, the
// new table must contain exactly one grant per legacy membership with the
// identical role, no extra grants may exist, and migration history must extend
// from the 0001 baseline to include 0002.
export function assertMigrationAcceptance(
  pre: MigrationSnapshot,
  post: MigrationSnapshot
): void {
  assertMigrationCatalogAcceptance(pre, post);
  assertMigrationBackfillAcceptance(pre, post);
}

export function assertMigrationCatalogAcceptance(
  pre: MigrationSnapshot,
  post: MigrationSnapshot
): void {
  if (pre.memberships.length === 0) {
    reject(VERIFICATION_ERROR);
  }
  for (const table of EXPECTED_PRE_MIGRATION_TABLES) {
    if (post.tableCounts[table] !== pre.tableCounts[table]) {
      reject(VERIFICATION_ERROR);
    }
  }
  if (
    post.tableCounts[NEW_MIGRATION_TABLE] !== pre.memberships.length
  ) {
    reject(VERIFICATION_ERROR);
  }

  if (JSON.stringify(post.memberships) !== JSON.stringify(pre.memberships)) {
    reject(VERIFICATION_ERROR);
  }

  if (
    !pre.migrationNames.includes(ACCEPTANCE_BASELINE_MIGRATION.name) ||
    !post.migrationNames.includes(ACCEPTANCE_BASELINE_MIGRATION.name) ||
    !post.migrationNames.includes(ACCEPTANCE_TARGET_MIGRATION.name)
  ) {
    reject(VERIFICATION_ERROR);
  }
}

export function assertMigrationBackfillAcceptance(
  pre: MigrationSnapshot,
  post: MigrationSnapshot
): void {
  if (pre.memberships.length === 0) {
    reject(VERIFICATION_ERROR);
  }
  if (JSON.stringify(post.memberships) !== JSON.stringify(pre.memberships)) {
    reject(VERIFICATION_ERROR);
  }

  const grantsByMembership = new Map<string, string>();
  for (const grant of post.roleGrants) {
    if (
      grantsByMembership.has(grant.membershipId) ||
      !pre.memberships.some((m) => m.id === grant.membershipId)
    ) {
      reject(VERIFICATION_ERROR);
    }
    grantsByMembership.set(grant.membershipId, grant.role);
  }

  for (const membership of pre.memberships) {
    if (grantsByMembership.get(membership.id) !== membership.role) {
      reject(VERIFICATION_ERROR);
    }
  }
}

// Runtime ACL: TournamentRoleGrant must be exactly SELECT/INSERT/DELETE.
export function assertRuntimeGrantAcl(
  privileges: Readonly<Record<string, readonly string[]>>
): void {
  const grant = privileges[NEW_MIGRATION_TABLE];
  if (
    !grant ||
    JSON.stringify([...grant].sort()) !== JSON.stringify(["DELETE", "INSERT", "SELECT"])
  ) {
    reject(VERIFICATION_ERROR);
  }
}

// Verify the inherited identity marker still names the Persistent Beta parent
// branch, then replace it with the child branch ID. The guarded migration later
// re-verifies this marker against the target before it writes anything.
async function verifyInheritedMarker(
  database: { $queryRawUnsafe<T>(query: string): Promise<T> },
  target: MigrationAcceptanceTarget
): Promise<void> {
  const rows = await database.$queryRawUnsafe<PostgresqlDatabaseIdentityRow[]>(
    POSTGRESQL_DATABASE_IDENTITY_QUERY
  );
  if (rows.length !== 1) reject(VERIFICATION_ERROR);
  try {
    assertPostgresqlDatabaseIdentityRow(
      rows[0],
      {
        databaseName: target.databaseName,
        branchId: PERSISTENT_BETA_BRANCH_ID,
        dataPartition: "beta",
      },
      target.role
    );
  } catch {
    reject(VERIFICATION_ERROR);
  }
}

async function updateMarkerToChild(
  database: { $executeRawUnsafe(query: string): Promise<unknown> },
  target: MigrationAcceptanceTarget
): Promise<void> {
  const comment = createPostgresqlDatabaseIdentityComment({
    databaseName: target.databaseName,
    branchId: target.branchId,
    dataPartition: "beta",
  });
  await database.$executeRawUnsafe(
    `COMMENT ON DATABASE "${target.databaseName}" IS '${comment}'`
  );
}

// Whether the inherited memberships already cover every required legacy role.
export function requiredRolesCovered(
  memberships: readonly MembershipSnapshotRow[]
): boolean {
  const covered = new Set(memberships.map(({ role }) => role));
  return SYNTHETIC_FIXTURE_ROLES.every((role) => covered.has(role));
}

// Independently verifies the actual child branch parent_id from trusted Neon
// API metadata. The operator-supplied PARENT confirmation is not proof; this
// call must succeed against the Neon API and the branch must report exactly the
// expected parent before any write is permitted. Fails closed on any error.
export async function verifyBranchParentViaNeonApi(
  input: {
    projectId: string;
    apiKey: string;
    branchId: string;
    expectedParentId: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(
      `https://console.neon.tech/api/v2/projects/${input.projectId}/branches/${input.branchId}`,
      { headers: { Authorization: `Bearer ${input.apiKey}` } }
    );
  } catch (error) {
    reject(
      "Neon branch metadata could not be fetched",
      classifyMigrationAcceptanceError("NEON_PARENT_VERIFICATION_FAILED", error)
    );
  }
  if (!response.ok) {
    reject(
      "Neon branch metadata could not be fetched",
      response.status === 401 || response.status === 403
        ? "AUTHENTICATION"
        : "UPSTREAM_RESPONSE"
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    reject("Neon branch metadata response is invalid", "UPSTREAM_RESPONSE");
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload) ||
    !("branch" in payload) ||
    typeof payload.branch !== "object" ||
    payload.branch === null ||
    Array.isArray(payload.branch)
  ) {
    reject("Neon branch metadata response is invalid", "UPSTREAM_RESPONSE");
  }
  const branch = payload.branch as Record<string, unknown>;
  if (typeof branch.id !== "string" || typeof branch.parent_id !== "string") {
    reject("Neon branch metadata response is invalid", "UPSTREAM_RESPONSE");
  }
  if (branch.id !== input.branchId || branch.parent_id !== input.expectedParentId) {
    reject(VERIFICATION_ERROR, "IDENTITY_MISMATCH");
  }
}

// Creates deterministic, clearly-identifiable old-schema fixtures (a synthetic
// Tournament, three synthetic Users, and one ADMIN/JUDGE/PARTICIPANT membership
// each) only when the inherited database lacks coverage AND the operator
// authorized fixture writes. Real inherited rows are never modified. All writes
// run inside one transaction so a failure leaves no partial fixtures.
export async function prepareSyntheticFixtures(
  database: {
    $transaction<T>(
      operation: (transaction: {
        $executeRawUnsafe(query: string): Promise<unknown>;
      }) => Promise<T>
    ): Promise<T>;
  },
  existing: readonly MembershipSnapshotRow[],
  allowFixtures: boolean
): Promise<boolean> {
  if (requiredRolesCovered(existing)) return false;
  if (!allowFixtures) {
    reject("fixtures required but not authorized");
  }

  const now = new Date().toISOString();
  const tournamentId = `${SYNTHETIC_FIXTURE_PREFIX}tournament`;
  await database.$transaction(async (transaction) => {
    await transaction.$executeRawUnsafe(
      `INSERT INTO "Tournament" ("id", "name", "rounds", "format", "rankingFormulaVersion", "createdAt")
       VALUES ('${tournamentId}', 'Synthetic Acceptance Tournament', 4, '4v4', 'opponent_adjusted_v2', '${now}')`
    );
    for (const role of SYNTHETIC_FIXTURE_ROLES) {
      const userId = `${SYNTHETIC_FIXTURE_PREFIX}user-${role.toLowerCase()}`;
      const membershipId = `${SYNTHETIC_FIXTURE_PREFIX}membership-${role.toLowerCase()}`;
      await transaction.$executeRawUnsafe(
        `INSERT INTO "User" ("id", "createdAt", "updatedAt")
         VALUES ('${userId}', '${now}', '${now}')`
      );
      await transaction.$executeRawUnsafe(
        `INSERT INTO "TournamentMembership" ("id", "userId", "tournamentId", "role", "createdAt", "updatedAt")
         VALUES ('${membershipId}', '${userId}', '${tournamentId}', '${role}', '${now}', '${now}')`
      );
    }
  });
  return true;
}

async function verifyDatabaseConnection(
  database: { $queryRawUnsafe<T>(query: string): Promise<T> },
  target: MigrationAcceptanceTarget
) {
  const rows = await database.$queryRawUnsafe<
    Array<{ database_name: string; role_name: string }>
  >(`
    SELECT current_database()::text AS database_name,
           current_user::text AS role_name
  `);
  if (
    rows.length !== 1 ||
    rows[0]?.database_name !== target.databaseName ||
    rows[0]?.role_name !== target.role
  ) {
    reject(VERIFICATION_ERROR);
  }
}

export async function runGuardedMigration(
  environment: Readonly<Record<string, string>>,
  invoke: (
    environment: Readonly<Record<string, string>>
  ) => Promise<number> = async (childEnvironment) =>
    new Promise<number>((resolve) => {
      const child = spawn("npm", ["run", "db:migrate:postgresql"], {
        env: { ...process.env, ...childEnvironment },
        stdio: "ignore",
        shell: false,
      });
      child.once("error", () => resolve(1));
      child.once("exit", (code) => resolve(code ?? 1));
    })
): Promise<void> {
  const status = await invoke(environment);
  if (status !== 0) reject(VERIFICATION_ERROR);
}

// Applies the exact new-table runtime ACL as the owner role: only
// SELECT/INSERT/DELETE, explicitly revoking UPDATE/TRUNCATE/REFERENCES/TRIGGER.
export async function applyRuntimeGrantAcl(
  database: {
    $transaction<T>(
      operation: (transaction: {
        $executeRawUnsafe(query: string): Promise<unknown>;
      }) => Promise<T>
    ): Promise<T>;
  },
  target: Pick<MigrationAcceptanceTarget, "runtimeRole">
): Promise<void> {
  const table = `"public"."${NEW_MIGRATION_TABLE}"`;
  await database.$transaction(async (transaction) => {
    await transaction.$executeRawUnsafe(
      `GRANT SELECT, INSERT, DELETE ON ${table} TO "${target.runtimeRole}"`
    );
    await transaction.$executeRawUnsafe(
      `REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON ${table} FROM "${target.runtimeRole}"`
    );
  });
}

// Verifies the effective runtime privileges on the new table are exactly
// SELECT/INSERT/DELETE (no UPDATE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN).
export async function verifyEffectiveRuntimePrivileges(
  database: {
    $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T>;
  },
  target: Pick<MigrationAcceptanceTarget, "runtimeRole">
): Promise<void> {
  const rows = await database.$queryRawUnsafe<
    Array<{ privilege: string; granted: boolean }>
  >(
    `
      SELECT privilege.privilege, has_table_privilege($1, $2, privilege.privilege) AS granted
      FROM (VALUES ('SELECT'), ('INSERT'), ('DELETE'), ('UPDATE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) AS privilege(privilege)
    `,
    target.runtimeRole,
    `public."${NEW_MIGRATION_TABLE}"`
  );
  const granted = new Set(
    rows.filter(({ granted: flag }) => flag).map(({ privilege }) => privilege)
  );
  assertRuntimeGrantAcl({ [NEW_MIGRATION_TABLE]: [...granted] });
}

type AcceptanceDatabase = {
  $queryRawUnsafe<T>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string): Promise<unknown>;
  $transaction<T>(
    operation: (transaction: {
      $executeRawUnsafe(query: string): Promise<unknown>;
    }) => Promise<T>
  ): Promise<T>;
  $disconnect(): Promise<void>;
};

// The operator CLI. Follows the required acceptance order, never retries, and
// reports only allowlisted stage metadata.
async function executeMigrationAcceptance(): Promise<void> {
  const target = await runMigrationAcceptanceStage(
    "CONFIG_INVALID",
    false,
    () => resolveMigrationAcceptanceTarget(process.env)
  );
  const allowFixtures = process.argv.includes("--allow-fixtures");
  const environment = migrationEnvironmentForTarget(target);
  let database: AcceptanceDatabase | null = null;
  let persistentWritesMayHaveOccurred = false;

  try {
    await runMigrationAcceptanceStage(
      "NEON_PARENT_VERIFICATION_FAILED",
      false,
      () =>
        verifyBranchParentViaNeonApi({
          projectId: target.projectId,
          apiKey: target.apiKey,
          branchId: target.branchId,
          expectedParentId: target.parentBranchId,
        })
    );

    database = await runMigrationAcceptanceStage(
      "DATABASE_CONNECT_FAILED",
      false,
      async () => {
        const { PrismaNeon } = await import("@prisma/adapter-neon");
        const { PrismaClient } = await import(
          "../../app/generated/prisma-postgresql/client"
        );
        const candidate = new PrismaClient({
          adapter: new PrismaNeon({ connectionString: target.directUrl }),
        }) as unknown as AcceptanceDatabase;
        try {
          await verifyDatabaseConnection(candidate, target);
          return candidate;
        } catch (error) {
          await candidate.$disconnect().catch(() => undefined);
          throw error;
        }
      }
    );

    await runMigrationAcceptanceStage(
      "INHERITED_MARKER_MISMATCH",
      false,
      () => verifyInheritedMarker(database!, target)
    );

    const inheritedMemberships = await runMigrationAcceptanceStage(
      "PRE_SNAPSHOT_FAILED",
      false,
      () => snapshotMemberships(database!)
    );

    const fixturesCreated = await runMigrationAcceptanceStage(
      "FIXTURE_PREPARATION_FAILED",
      true,
      () => prepareSyntheticFixtures(database!, inheritedMemberships, allowFixtures)
    );
    persistentWritesMayHaveOccurred = fixturesCreated;

    const pre = await runMigrationAcceptanceStage(
      "PRE_SNAPSHOT_FAILED",
      persistentWritesMayHaveOccurred,
      async (): Promise<MigrationSnapshot> => ({
        tableCounts: await snapshotTableCounts(database!, [
          ...EXPECTED_PRE_MIGRATION_TABLES,
        ]),
        memberships: await snapshotMemberships(database!),
        migrationNames: await snapshotMigrations(database!),
        roleGrants: [],
      })
    );

    await runMigrationAcceptanceStage(
      "CHILD_MARKER_UPDATE_FAILED",
      true,
      () => updateMarkerToChild(database!, target)
    );

    await runMigrationAcceptanceStage(
      "GUARDED_MIGRATION_FAILED",
      true,
      () => runGuardedMigration(environment)
    );
    await runMigrationAcceptanceStage(
      "RUNTIME_ACL_APPLY_FAILED",
      true,
      () => applyRuntimeGrantAcl(database!, target)
    );
    await runMigrationAcceptanceStage(
      "RUNTIME_ACL_VERIFY_FAILED",
      true,
      () => verifyEffectiveRuntimePrivileges(database!, target)
    );

    const post = await runMigrationAcceptanceStage(
      "POSTFLIGHT_FAILED",
      true,
      async (): Promise<MigrationSnapshot> => ({
        tableCounts: await snapshotTableCounts(database!, [
          ...EXPECTED_POST_MIGRATION_TABLES,
        ]),
        memberships: await snapshotMemberships(database!),
        migrationNames: await snapshotMigrations(database!),
        roleGrants: await snapshotGrants(database!),
      })
    );

    await runMigrationAcceptanceStage(
      "CATALOG_VERIFICATION_FAILED",
      true,
      () => assertMigrationCatalogAcceptance(pre, post)
    );
    await runMigrationAcceptanceStage(
      "BACKFILL_VERIFICATION_FAILED",
      true,
      () => assertMigrationBackfillAcceptance(pre, post)
    );

    process.stdout.write(
      "migration-acceptance: PASS (catalog, data preservation, backfill, and ACL verified).\n"
    );
  } finally {
    if (database) await database.$disconnect().catch(() => undefined);
  }
}

async function snapshotTableCounts(
  database: { $queryRawUnsafe<T>(query: string): Promise<T> },
  tables: readonly string[]
): Promise<Readonly<Record<string, number>>> {
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const rows = await database.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*)::bigint AS count FROM "public"."${table}"`
    );
    counts[table] = Number(rows[0]?.count ?? BigInt(0));
  }
  return Object.freeze(counts);
}

async function snapshotMemberships(
  database: { $queryRawUnsafe<T>(query: string): Promise<T> }
): Promise<MembershipSnapshotRow[]> {
  return database.$queryRawUnsafe<MembershipSnapshotRow[]>(`
    SELECT "id", "userId", "tournamentId", "role"::text AS "role"
    FROM "TournamentMembership"
    ORDER BY "id" ASC
  `);
}

async function snapshotMigrations(
  database: { $queryRawUnsafe<T>(query: string): Promise<T> }
): Promise<string[]> {
  const rows = await database.$queryRawUnsafe<Array<{ migration_name: string }>>(`
    SELECT "migration_name" FROM "_prisma_migrations" ORDER BY "started_at" ASC
  `);
  return rows.map(({ migration_name }) => migration_name);
}

async function snapshotGrants(
  database: { $queryRawUnsafe<T>(query: string): Promise<T> }
): Promise<GrantRow[]> {
  return database.$queryRawUnsafe<GrantRow[]>(`
    SELECT "membershipId", "role"::text AS "role"
    FROM "TournamentRoleGrant"
    ORDER BY "membershipId" ASC
  `);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void runMigrationAcceptanceCli(executeMigrationAcceptance).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
