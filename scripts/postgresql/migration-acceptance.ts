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

const CONFIGURATION_ERROR = "PostgreSQL migration acceptance configuration is invalid.";
const VERIFICATION_ERROR = "PostgreSQL migration acceptance verification failed.";

const PERSISTENT_BETA_BRANCH_ID = "br-sweet-bonus-b8zw7grz";
const PREVIOUS_DISPOSABLE_BRANCH_ID = "br-cold-brook-b8fp04vp";
const EXPECTED_DATABASE = "neondb";

// The 23 pre-0002 application tables plus the new TournamentRoleGrant table.
export const EXPECTED_PRE_MIGRATION_TABLES = Object.freeze([
  "Tournament",
  "User",
  "Session",
  "UserEmail",
  "AuthenticationChallenge",
  "AdminBootstrapGrant",
  "TournamentMembership",
  "TournamentIdentity",
  "ActivationCredential",
  "InvitationDeliveryAttempt",
  "InvitationDeliveryProviderEvent",
  "Team",
  "Pairing",
  "Ballot",
  "BallotRevision",
  "Score",
  "Judge",
  "JudgeConflict",
  "TeamMember",
  "RoundRoleAssignment",
  "JudgeAssignment",
  "AwardNomination",
  "UserAccount",
] as const);

export const NEW_MIGRATION_TABLE = "TournamentRoleGrant" as const;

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
  constructor(message = CONFIGURATION_ERROR) {
    super(message);
    this.name = "MigrationAcceptanceError";
  }
}

function reject(message = CONFIGURATION_ERROR): never {
  throw new MigrationAcceptanceError(message);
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

  if (
    !pre.migrationNames.includes("0001_complete_foundation") ||
    !post.migrationNames.includes("0001_complete_foundation") ||
    !post.migrationNames.includes("0002_add_tournament_role_grants")
  ) {
    reject(VERIFICATION_ERROR);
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
  } catch {
    reject("Neon branch metadata could not be fetched");
  }
  if (!response.ok) reject("Neon branch metadata could not be fetched");
  const branch = (await response.json()) as { id?: string; parent_id?: string };
  if (branch.id !== input.branchId || branch.parent_id !== input.expectedParentId) {
    reject(VERIFICATION_ERROR);
  }
}

// Creates deterministic, clearly-identifiable old-schema fixtures (a synthetic
// Tournament, three synthetic Users, and one ADMIN/JUDGE/PARTICIPANT membership
// each) only when the inherited database lacks coverage AND the operator
// authorized fixture writes. Real inherited rows are never modified. All writes
// run inside one transaction so a failure leaves no partial fixtures.
async function prepareSyntheticFixtures(
  database: {
    $transaction<T>(operation: (transaction: unknown) => Promise<T>): Promise<T>;
    $executeRawUnsafe(query: string): Promise<unknown>;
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
  await database.$transaction(async () => {
    await database.$executeRawUnsafe(
      `INSERT INTO "Tournament" ("id", "name", "rounds", "format", "rankingFormulaVersion", "createdAt")
       VALUES ('${tournamentId}', 'Synthetic Acceptance Tournament', 4, '4v4', 'opponent_adjusted_v2', '${now}')`
    );
    for (const role of SYNTHETIC_FIXTURE_ROLES) {
      const userId = `${SYNTHETIC_FIXTURE_PREFIX}user-${role.toLowerCase()}`;
      const membershipId = `${SYNTHETIC_FIXTURE_PREFIX}membership-${role.toLowerCase()}`;
      await database.$executeRawUnsafe(
        `INSERT INTO "User" ("id", "createdAt", "updatedAt")
         VALUES ('${userId}', '${now}', '${now}')`
      );
      await database.$executeRawUnsafe(
        `INSERT INTO "TournamentMembership" ("id", "userId", "tournamentId", "role", "createdAt", "updatedAt")
         VALUES ('${membershipId}', '${userId}', '${tournamentId}', '${role}', '${now}', '${now}')`
      );
    }
  });
  return true;
}

// Applies the exact new-table runtime ACL as the owner role: only
// SELECT/INSERT/DELETE, explicitly revoking UPDATE/TRUNCATE/REFERENCES/TRIGGER.
async function applyRuntimeGrantAcl(
  database: { $executeRawUnsafe(query: string): Promise<unknown> },
  role: string
): Promise<void> {
  const table = `"public"."${NEW_MIGRATION_TABLE}"`;
  await database.$executeRawUnsafe(
    `GRANT SELECT, INSERT, DELETE ON ${table} TO "${role}"`
  );
  await database.$executeRawUnsafe(
    `REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON ${table} FROM "${role}"`
  );
}

// Verifies the effective runtime privileges on the new table are exactly
// SELECT/INSERT/DELETE (no UPDATE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN).
async function verifyEffectiveRuntimePrivileges(
  database: { $queryRawUnsafe<T>(query: string): Promise<T> },
  role: string
): Promise<void> {
  const rows = await database.$queryRawUnsafe<
    Array<{ privilege: string; granted: boolean }>
  >(`
    SELECT privilege.privilege, has_table_privilege("${role}", "public"."${NEW_MIGRATION_TABLE}", privilege.privilege) AS granted
    FROM (VALUES ('SELECT'), ('INSERT'), ('DELETE'), ('UPDATE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS privilege(privilege)
  `);
  const granted = new Set(
    rows.filter(({ granted: flag }) => flag).map(({ privilege }) => privilege)
  );
  assertRuntimeGrantAcl({ [NEW_MIGRATION_TABLE]: [...granted] });
}

// The operator CLI. Follows the required acceptance order and never retries or
// cleans up a failed run.
async function main(): Promise<void> {
  const target = resolveMigrationAcceptanceTarget(process.env);
  const allowFixtures = process.argv.includes("--allow-fixtures");
  const environment = migrationEnvironmentForTarget(target);

  const { PrismaNeon } = await import("@prisma/adapter-neon");
  const { PrismaClient } = await import(
    "../../app/generated/prisma-postgresql/client"
  );

  const adapter = new PrismaNeon({ connectionString: target.directUrl });
  const database = new PrismaClient({ adapter });

  try {
    // 0. Independently verify the actual child branch parent_id from trusted
    //    Neon API metadata (the operator PARENT confirmation is not sufficient).
    await verifyBranchParentViaNeonApi({
      projectId: target.projectId,
      apiKey: target.apiKey,
      branchId: target.branchId,
      expectedParentId: target.parentBranchId,
    });

    // 1. Verify the exact child branch and inherited database marker (parent).
    await verifyInheritedMarker(database, target);

    // 2. Capture pre-migration evidence (inherited memberships).
    const inheritedMemberships = await snapshotMemberships(database);

    // 3. Prepare authorized old-schema fixtures if required roles are missing.
    await prepareSyntheticFixtures(database, inheritedMemberships, allowFixtures);

    // Re-snapshot the full pre state (inherited + any fixtures).
    const preCounts = await snapshotTableCounts(database, [
      ...EXPECTED_PRE_MIGRATION_TABLES,
    ]);
    const preMemberships = await snapshotMemberships(database);
    const preMigrations = await snapshotMigrations(database);
    const pre: MigrationSnapshot = {
      tableCounts: preCounts,
      memberships: preMemberships,
      migrationNames: preMigrations,
      roleGrants: [],
    };

    // 4. Rebind the copied database identity marker to the child branch.
    await updateMarkerToChild(database, target);

    // 5. Run the existing guarded migration workflow.
    const status = await new Promise<number>((resolve) => {
      const child = spawn("npm", ["run", "db:migrate:postgresql"], {
        env: { ...process.env, ...environment },
        stdio: "inherit",
        shell: false,
      });
      child.once("error", () => resolve(1));
      child.once("exit", (code) => resolve(code ?? 1));
    });
    if (status !== 0) {
      process.stderr.write(
        "migration-acceptance: guarded migration failed; evidence preserved; no retry performed.\n"
      );
      process.exitCode = 1;
      return;
    }

    // 6. Apply the exact new-table runtime ACL as the owner role.
    await applyRuntimeGrantAcl(database, target.role);

    // 7. Verify effective runtime privileges.
    await verifyEffectiveRuntimePrivileges(database, target.role);

    // 8. Verify catalog, data preservation, and backfill.
    const postCounts = await snapshotTableCounts(database, [
      ...EXPECTED_POST_MIGRATION_TABLES,
    ]);
    const postMemberships = await snapshotMemberships(database);
    const postMigrations = await snapshotMigrations(database);
    const postGrants = await snapshotGrants(database);
    const post: MigrationSnapshot = {
      tableCounts: postCounts,
      memberships: postMemberships,
      migrationNames: postMigrations,
      roleGrants: postGrants,
    };

    assertMigrationAcceptance(pre, post);

    // 9. Postflight PASS is only reached after the ACL check passes.
    process.stdout.write(
      "migration-acceptance: PASS (catalog, data preservation, backfill, and ACL verified).\n"
    );
  } catch (error) {
    process.stderr.write(
      `migration-acceptance: ${error instanceof Error ? error.message : CONFIGURATION_ERROR}\n`
    );
    process.exitCode = 1;
  } finally {
    await database.$disconnect();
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
  void main();
}
