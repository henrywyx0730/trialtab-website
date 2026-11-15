import { verifyAdminBootstrapDatabaseIdentity } from "./admin-bootstrap-database";
import {
  NumtImportDatabaseConfigurationError,
  numtImportTargetConfirmation,
  resolveNumtImportDatabaseConfiguration,
  type NumtImportEnvironment,
} from "./numt-import-database";

// Target guard for the Judge availability tool. It reuses every NUMT-import
// target check unchanged (application mode and partition equal the named
// environment; pinned Persistent Beta for beta; production migration
// environment and no Beta/main/checkpoint branch for official; runtime role
// only), but takes its own explicit confirmation variable so an import
// confirmation can never authorize an availability write, or vice versa:
//
//   TRIALTAB_JUDGE_AVAILABILITY_TARGET_CONFIRM=<migration env>:<partition>:<branch>:<database>@<direct host>:<tournament id>
//
// After connecting, the database's identity marker and the runtime role's
// privileges are verified: SELECT on the read tables for plan, plus UPDATE on
// Judge.preferences for a runtime-role apply. Where the runtime role has no
// UPDATE (Official), apply goes through scripts/judge-availability-owner-apply.ts
// instead, so the web runtime's privileges are never broadened.

type Environment = Readonly<Record<string, string | undefined>>;

export class JudgeAvailabilityDatabaseConfigurationError extends Error {
  readonly code = "CONFIGURATION_ERROR" as const;
  constructor() {
    super("Judge availability database configuration is invalid.");
    this.name = "JudgeAvailabilityDatabaseConfigurationError";
  }
}

function configurationError(): never {
  throw new JudgeAvailabilityDatabaseConfigurationError();
}

export const judgeAvailabilityTargetConfirmation = numtImportTargetConfirmation;

export function resolveJudgeAvailabilityDatabaseConfiguration(
  environment: Environment,
  request: Readonly<{ environment: NumtImportEnvironment; tournamentId: string }>
) {
  const confirmation = environment.TRIALTAB_JUDGE_AVAILABILITY_TARGET_CONFIRM;
  if (!confirmation) configurationError();
  try {
    return resolveNumtImportDatabaseConfiguration(
      { ...environment, TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM: confirmation },
      request
    );
  } catch (error) {
    if (error instanceof NumtImportDatabaseConfigurationError) configurationError();
    configurationError();
  }
}

export type JudgeAvailabilityDatabaseConfiguration = ReturnType<
  typeof resolveJudgeAvailabilityDatabaseConfiguration
>;

export const JUDGE_AVAILABILITY_READ_TABLES = [
  "Tournament",
  "Judge",
  "TournamentIdentity",
  "JudgeAssignment",
  "Pairing",
] as const;

export const JUDGE_AVAILABILITY_PRIVILEGE_QUERY = `SELECT ${[
  ...JUDGE_AVAILABILITY_READ_TABLES.map(
    (table) =>
      `has_table_privilege(current_user, '"public"."${table}"', 'SELECT') AS "${table}_SELECT"`
  ),
  `has_column_privilege(current_user, '"public"."Judge"', 'preferences', 'UPDATE') AS "Judge_preferences_UPDATE"`,
].join(",\n  ")}`;

export type JudgeAvailabilityAccess = "read" | "write";

type VerificationDatabase = Readonly<{ $queryRawUnsafe<T>(query: string): Promise<T> }>;

export async function verifyJudgeAvailabilityDatabase(
  database: VerificationDatabase,
  configuration: JudgeAvailabilityDatabaseConfiguration,
  access: JudgeAvailabilityAccess
) {
  try {
    await verifyAdminBootstrapDatabaseIdentity(database, configuration);
    const rows = await database.$queryRawUnsafe<Array<Record<string, boolean>>>(
      JUDGE_AVAILABILITY_PRIVILEGE_QUERY
    );
    if (rows.length !== 1) configurationError();
    for (const table of JUDGE_AVAILABILITY_READ_TABLES) {
      if (rows[0]?.[`${table}_SELECT`] !== true) configurationError();
    }
    if (access === "write" && rows[0]?.Judge_preferences_UPDATE !== true) {
      configurationError();
    }
  } catch {
    configurationError();
  }
}
