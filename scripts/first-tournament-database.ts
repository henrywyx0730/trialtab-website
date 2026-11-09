import { resolveApplicationModeConfiguration } from "../lib/application-mode";
import { hasVercelDeploymentMarkers } from "../lib/deployment/vercel-runtime.mjs";
import {
  FIRST_TOURNAMENT_ID_PATTERN,
} from "../lib/tournaments/first-tournament-provisioning";
import {
  AdminBootstrapDatabaseConfigurationError,
  resolveAdminBootstrapDatabaseConfiguration,
  verifyAdminBootstrapDatabaseIdentity,
} from "./admin-bootstrap-database";
import { PERSISTENT_BETA_TARGET } from "./beta-test-tournament-database";
import { approvedPostgresqlApplicationTablesThrough, LATEST_APPROVED_POSTGRESQL_MIGRATION } from "./postgresql/migration-registry";

// Two provisioning contexts:
//
// A. Staging (historical, unchanged): the "staging" migration environment, Beta
//    partition, the Neon branch named "main", and the confirmation
//    `staging:main:<database>@<host>`.
//
// B. Official (B.9.5): a separately provisioned Official database. Requires
//    the "production" migration environment and Official mode, partition and
//    exact origin; the exact expected branch ID, database, direct host and a
//    non-owner role; an explicit Tournament ID; and the confirmation
//    `production:official:<branch id>:<database>@<host>:<tournament id>`.
//    Any known Beta, Persistent Beta, checkpoint, staging-main or disposable
//    branch, endpoint or role is refused. The branch *name* is not used: a new
//    Official project's default branch may be named "main". After connecting,
//    the database-owned `official` identity marker and the role's privileges
//    are verified before the provisioning service runs.

const EXPECTED_STAGING_BRANCH = "main";
export const OFFICIAL_ORIGIN = "https://trialtab.org";
const CONFIGURATION_ERROR =
  "First-Tournament database configuration is invalid.";

// Every branch of the TrialTab staging Neon project (broad-water-07781056).
const NON_OFFICIAL_BRANCH_IDS: ReadonlySet<string> = new Set([
  PERSISTENT_BETA_TARGET.branchId, // Persistent Beta
  "br-misty-feather-b89fp502", // Persistent Beta recovery checkpoint
  "br-steep-violet-b83z6msb", // staging project main
  "br-small-butterfly-b8p5kh9q", // migration-acceptance child
  "br-cold-brook-b8fp04vp", // previous disposable branch
  "br-shy-cloud-b8iyw6vg", // archived snapshot
  "br-noisy-wildflower-b8n56l3l", // archived snapshot
]);
// Endpoints of the staging Neon project's branches.
const NON_OFFICIAL_ENDPOINTS: ReadonlySet<string> = new Set([
  PERSISTENT_BETA_TARGET.host.split(".")[0]!, // ep-hidden-glade-b85kc0qk
  "ep-polished-sky-b8nysppt", // staging project main
]);
const NON_OFFICIAL_ROLES: ReadonlySet<string> = new Set([
  "neondb_owner",
  PERSISTENT_BETA_TARGET.role,
]);

type Environment = Readonly<Record<string, string | undefined>>;

export class FirstTournamentDatabaseConfigurationError extends Error {
  readonly code = "CONFIGURATION_ERROR" as const;

  constructor() {
    super(CONFIGURATION_ERROR);
    this.name = "FirstTournamentDatabaseConfigurationError";
  }
}

function configurationError(): never {
  throw new FirstTournamentDatabaseConfigurationError();
}

function required(environment: Environment, name: string) {
  const value = environment[name];
  if (!value || value !== value.trim()) configurationError();
  return value;
}

export function firstTournamentOfficialTargetConfirmation(
  target: Readonly<{ branchId: string; databaseName: string; host: string }>,
  tournamentId: string
) {
  return `production:official:${target.branchId}:${target.databaseName}@${target.host}:${tournamentId}`;
}

export function resolveFirstTournamentDatabaseConfiguration(
  environment: Environment,
  request: Readonly<{ tournamentId?: string }> = {}
) {
  try {
    const database = resolveAdminBootstrapDatabaseConfiguration(environment);
    if (database.backend !== "postgresql") configurationError();
    const mode = resolveApplicationModeConfiguration(environment);
    const confirmation = required(
      environment,
      "TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM"
    );

    if (database.environment === "staging") {
      // A. Historical staging target, unchanged except that a configured
      // application mode must agree with the Beta partition.
      if (request.tournamentId !== undefined) configurationError();
      if (mode.dataPartition !== database.dataPartition) configurationError();
      const branch = required(
        environment,
        "TRIALTAB_POSTGRES_EXPECTED_BRANCH"
      );
      if (
        branch !== EXPECTED_STAGING_BRANCH ||
        confirmation !==
          `${database.environment}:${branch}:${database.databaseName}@${database.host}`
      ) {
        configurationError();
      }
      // Same shape as before B.9.5.
      return Object.freeze({ ...database, branch });
    }

    // B. Official production target.
    const tournamentId = request.tournamentId;
    if (
      hasVercelDeploymentMarkers(environment) ||
      database.environment !== "production" ||
      database.dataPartition !== "official" ||
      mode.mode !== "official" ||
      mode.dataPartition !== "official" ||
      mode.currentOrigin !== OFFICIAL_ORIGIN ||
      mode.officialOrigin !== OFFICIAL_ORIGIN ||
      tournamentId === undefined ||
      !FIRST_TOURNAMENT_ID_PATTERN.test(tournamentId) ||
      NON_OFFICIAL_BRANCH_IDS.has(database.branchId) ||
      NON_OFFICIAL_ENDPOINTS.has(database.host.split(".")[0] ?? "") ||
      NON_OFFICIAL_ROLES.has(database.role) ||
      confirmation !== firstTournamentOfficialTargetConfirmation(database, tournamentId)
    ) {
      configurationError();
    }
    return Object.freeze({
      ...database,
      branch: database.branchId,
      tournamentId,
    });
  } catch (error) {
    if (error instanceof FirstTournamentDatabaseConfigurationError) throw error;
    if (error instanceof AdminBootstrapDatabaseConfigurationError) {
      configurationError();
    }
    configurationError();
  }
}

export type FirstTournamentDatabaseConfiguration = ReturnType<
  typeof resolveFirstTournamentDatabaseConfiguration
>;

// The Official role must be able to read every application table (the
// empty-database check) and insert the Tournament; nothing else is needed.
const OFFICIAL_TABLES = approvedPostgresqlApplicationTablesThrough(
  LATEST_APPROVED_POSTGRESQL_MIGRATION.name
);
export const FIRST_TOURNAMENT_OFFICIAL_PRIVILEGE_QUERY = `SELECT ${[
  ...OFFICIAL_TABLES.map(
    (table) => `has_table_privilege(current_user, '"public"."${table}"', 'SELECT') AS "${table}_SELECT"`
  ),
  `has_table_privilege(current_user, '"public"."Tournament"', 'INSERT') AS "Tournament_INSERT"`,
].join(",\n  ")}`;

type VerificationDatabase = Readonly<{
  $queryRawUnsafe<T>(query: string): Promise<T>;
}>;

// Read-only checks against the connected server before any write: the
// database's own identity marker (database, branch, partition) and current
// role must match; for Official, the role must also hold the needed privileges.
export async function verifyFirstTournamentDatabase(
  database: VerificationDatabase,
  configuration: FirstTournamentDatabaseConfiguration
) {
  try {
    await verifyAdminBootstrapDatabaseIdentity(database, configuration);
    if (configuration.environment !== "production") return;
    const rows = await database.$queryRawUnsafe<Array<Record<string, boolean>>>(
      FIRST_TOURNAMENT_OFFICIAL_PRIVILEGE_QUERY
    );
    if (rows.length !== 1) configurationError();
    for (const table of OFFICIAL_TABLES) {
      if (rows[0]?.[`${table}_SELECT`] !== true) configurationError();
    }
    if (rows[0]?.Tournament_INSERT !== true) configurationError();
  } catch {
    configurationError();
  }
}
