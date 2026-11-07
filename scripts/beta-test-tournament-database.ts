import { resolveApplicationModeConfiguration } from "../lib/application-mode";
import { hasVercelDeploymentMarkers } from "../lib/deployment/vercel-runtime.mjs";
import {
  AdminBootstrapDatabaseConfigurationError,
  resolveAdminBootstrapDatabaseConfiguration,
  verifyAdminBootstrapDatabaseIdentity,
} from "./admin-bootstrap-database";

// The only database this operator tool may write: the Persistent Beta branch,
// reached through its own endpoint as the least-privileged runtime role, which
// holds SELECT and INSERT on Tournament. The pinned host matters because a copy
// of Persistent Beta, such as the recovery checkpoint, carries the same
// database identity marker but is served by a different endpoint.
export const PERSISTENT_BETA_TARGET = Object.freeze({
  environment: "staging" as const,
  dataPartition: "beta" as const,
  databaseName: "neondb",
  branchId: "br-sweet-bonus-b8zw7grz",
  host: "ep-hidden-glade-b85kc0qk.c-14.us-east-1.aws.neon.tech",
  role: "trialtab_beta_runtime_01",
});

// Refused explicitly even though the allowlist above already excludes them.
const FORBIDDEN_BRANCH_IDS: ReadonlySet<string> = new Set([
  "br-steep-violet-b83z6msb", // Neon main
  "br-misty-feather-b89fp502", // Persistent Beta recovery checkpoint
]);
const FORBIDDEN_ROLES: ReadonlySet<string> = new Set(["neondb_owner"]);

const CONFIGURATION_ERROR =
  "Beta test-Tournament database configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export class BetaTestTournamentDatabaseConfigurationError extends Error {
  readonly code = "CONFIGURATION_ERROR" as const;

  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "BetaTestTournamentDatabaseConfigurationError";
  }
}

function configurationError(): never {
  throw new BetaTestTournamentDatabaseConfigurationError();
}

export function betaTestTournamentTargetConfirmation(
  target: Readonly<{ branchId: string; databaseName: string; host: string }>
) {
  return `staging:beta:${target.branchId}:${target.databaseName}@${target.host}`;
}

export function resolveBetaTestTournamentDatabaseConfiguration(
  environment: Environment
) {
  try {
    if (hasVercelDeploymentMarkers(environment)) configurationError();
    if (resolveApplicationModeConfiguration(environment).dataPartition !== "beta") {
      configurationError();
    }

    // Reuses the administrator-bootstrap target checks: pooled runtime URL,
    // direct URL, expected database, host, role, branch, partition, and the
    // migration-target confirmation must all agree.
    const database = resolveAdminBootstrapDatabaseConfiguration(environment);
    if (database.backend !== "postgresql") configurationError();

    const confirmation =
      environment.TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM;
    if (
      FORBIDDEN_BRANCH_IDS.has(database.branchId) ||
      FORBIDDEN_ROLES.has(database.role) ||
      database.environment !== PERSISTENT_BETA_TARGET.environment ||
      database.dataPartition !== PERSISTENT_BETA_TARGET.dataPartition ||
      database.databaseName !== PERSISTENT_BETA_TARGET.databaseName ||
      database.branchId !== PERSISTENT_BETA_TARGET.branchId ||
      database.host !== PERSISTENT_BETA_TARGET.host ||
      database.role !== PERSISTENT_BETA_TARGET.role ||
      confirmation !== betaTestTournamentTargetConfirmation(database)
    ) {
      configurationError();
    }
    return database;
  } catch (error) {
    if (error instanceof BetaTestTournamentDatabaseConfigurationError) throw error;
    if (error instanceof AdminBootstrapDatabaseConfigurationError) {
      configurationError();
    }
    configurationError();
  }
}

export type BetaTestTournamentDatabaseConfiguration = ReturnType<
  typeof resolveBetaTestTournamentDatabaseConfiguration
>;

const TOURNAMENT_PRIVILEGE_QUERY = `SELECT
  has_table_privilege(current_user, '"public"."Tournament"', 'SELECT') AS tournament_select,
  has_table_privilege(current_user, '"public"."Tournament"', 'INSERT') AS tournament_insert`;

type VerificationDatabase = Readonly<{
  $queryRawUnsafe<T>(query: string): Promise<T>;
}>;

// Read-only checks against the connected server: the database's own Beta
// identity marker (database, branch, partition) and current role must match,
// and that role must be able to read and insert Tournaments.
export async function verifyBetaTestTournamentDatabase(
  database: VerificationDatabase,
  configuration: BetaTestTournamentDatabaseConfiguration
) {
  try {
    await verifyAdminBootstrapDatabaseIdentity(database, configuration);
    const rows = await database.$queryRawUnsafe<
      { tournament_select: boolean; tournament_insert: boolean }[]
    >(TOURNAMENT_PRIVILEGE_QUERY);
    if (
      rows.length !== 1 ||
      rows[0]?.tournament_select !== true ||
      rows[0]?.tournament_insert !== true
    ) {
      configurationError();
    }
  } catch {
    configurationError();
  }
}
