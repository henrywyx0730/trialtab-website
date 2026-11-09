import { resolveApplicationModeConfiguration } from "../lib/application-mode";
import { hasVercelDeploymentMarkers } from "../lib/deployment/vercel-runtime.mjs";
import {
  AdminBootstrapDatabaseConfigurationError,
  resolveAdminBootstrapDatabaseConfiguration,
  verifyAdminBootstrapDatabaseIdentity,
} from "./admin-bootstrap-database";
import { PERSISTENT_BETA_TARGET } from "./beta-test-tournament-database";

// Target guard for the NUMT Fall importer (B.9.3). The operator names the
// environment (beta | official) and the exact Tournament ID; every connection
// fact must agree with it before any query runs:
//   - application mode and data partition equal the named environment;
//   - the shared operator checks (pooled runtime URL, direct URL, expected
//     database, host, role, branch, partition) pass;
//   - Beta is only the pinned Persistent Beta branch, endpoint and runtime role;
//   - Official is never a Beta, main, or checkpoint branch, and uses the
//     production migration environment;
//   - an explicit confirmation names environment, partition, branch, database,
//     host and Tournament ID.
// After connecting, the database's own identity marker and the role's table
// privileges are verified. Nothing here ever redirects to another database.

export type NumtImportEnvironment = "beta" | "official";

const FORBIDDEN_BRANCH_IDS: ReadonlySet<string> = new Set([
  "br-steep-violet-b83z6msb", // Neon main
  "br-misty-feather-b89fp502", // Persistent Beta recovery checkpoint
  "br-cold-brook-b8fp04vp", // previous disposable branch
  "br-small-butterfly-b8p5kh9q", // migration-acceptance child branch
]);
const FORBIDDEN_ROLES: ReadonlySet<string> = new Set(["neondb_owner"]);

type Environment = Readonly<Record<string, string | undefined>>;

export class NumtImportDatabaseConfigurationError extends Error {
  readonly code = "CONFIGURATION_ERROR" as const;
  constructor() {
    super("NUMT import database configuration is invalid.");
    this.name = "NumtImportDatabaseConfigurationError";
  }
}

function configurationError(): never {
  throw new NumtImportDatabaseConfigurationError();
}

export function numtImportTargetConfirmation(
  target: Readonly<{ environment: string; dataPartition: string; branchId: string; databaseName: string; host: string }>,
  tournamentId: string
) {
  return `${target.environment}:${target.dataPartition}:${target.branchId}:${target.databaseName}@${target.host}:${tournamentId}`;
}

export function resolveNumtImportDatabaseConfiguration(
  environment: Environment,
  request: Readonly<{ environment: NumtImportEnvironment; tournamentId: string }>
) {
  try {
    if (hasVercelDeploymentMarkers(environment)) configurationError();
    const mode = resolveApplicationModeConfiguration(environment);
    if (mode.mode !== request.environment || mode.dataPartition !== request.environment) {
      configurationError();
    }
    const database = resolveAdminBootstrapDatabaseConfiguration(environment);
    if (database.backend !== "postgresql") configurationError();
    if (
      database.dataPartition !== request.environment ||
      FORBIDDEN_BRANCH_IDS.has(database.branchId) ||
      FORBIDDEN_ROLES.has(database.role)
    ) {
      configurationError();
    }
    if (request.environment === "beta") {
      if (
        database.environment !== PERSISTENT_BETA_TARGET.environment ||
        database.databaseName !== PERSISTENT_BETA_TARGET.databaseName ||
        database.branchId !== PERSISTENT_BETA_TARGET.branchId ||
        database.host !== PERSISTENT_BETA_TARGET.host ||
        database.role !== PERSISTENT_BETA_TARGET.role
      ) {
        configurationError();
      }
    } else if (
      database.environment !== "production" ||
      database.branchId === PERSISTENT_BETA_TARGET.branchId ||
      database.host === PERSISTENT_BETA_TARGET.host ||
      database.role === PERSISTENT_BETA_TARGET.role
    ) {
      configurationError();
    }
    if (
      environment.TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM !==
      numtImportTargetConfirmation(database, request.tournamentId)
    ) {
      configurationError();
    }
    return database;
  } catch (error) {
    if (error instanceof NumtImportDatabaseConfigurationError) throw error;
    if (error instanceof AdminBootstrapDatabaseConfigurationError) configurationError();
    configurationError();
  }
}

export type NumtImportDatabaseConfiguration = ReturnType<typeof resolveNumtImportDatabaseConfiguration>;

const REQUIRED_PRIVILEGES = [
  ["Tournament", "SELECT"],
  ["Team", "SELECT"], ["Team", "INSERT"],
  ["TeamMember", "SELECT"], ["TeamMember", "INSERT"],
  ["Judge", "SELECT"], ["Judge", "INSERT"],
  ["TournamentIdentity", "SELECT"], ["TournamentIdentity", "INSERT"],
  ["Pairing", "SELECT"], ["Pairing", "INSERT"],
] as const;

export const NUMT_IMPORT_PRIVILEGE_QUERY = `SELECT ${REQUIRED_PRIVILEGES.map(
  ([table, privilege]) =>
    `has_table_privilege(current_user, '"public"."${table}"', '${privilege}') AS "${table}_${privilege}"`
).join(",\n  ")}`;

type VerificationDatabase = Readonly<{ $queryRawUnsafe<T>(query: string): Promise<T> }>;

// Read-only: the connected database's own identity marker (database, branch,
// partition) and current role must match, and the role must hold exactly the
// privileges the import needs.
export async function verifyNumtImportDatabase(
  database: VerificationDatabase,
  configuration: NumtImportDatabaseConfiguration
) {
  try {
    await verifyAdminBootstrapDatabaseIdentity(database, configuration);
    const rows = await database.$queryRawUnsafe<Array<Record<string, boolean>>>(NUMT_IMPORT_PRIVILEGE_QUERY);
    if (rows.length !== 1) configurationError();
    for (const [table, privilege] of REQUIRED_PRIVILEGES) {
      if (rows[0]?.[`${table}_${privilege}`] !== true) configurationError();
    }
  } catch {
    configurationError();
  }
}
