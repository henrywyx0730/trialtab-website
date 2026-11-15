// One-time, operator-only Judge availability apply through an existing
// database-owner connection (see docs/operations/judge-availability.md).
//
// Why: Official's web runtime role has SELECT but no UPDATE on
// Judge.preferences, and that must not be broadened. Plan still runs with the
// runtime role (read-only). Only this apply step uses the owner connection.
//
// Safeguards, in order:
//   1. The runtime-role target guard runs unchanged (application mode,
//      partition, branch, database, direct host, Tournament ID, and the
//      explicit TRIALTAB_JUDGE_AVAILABILITY_TARGET_CONFIRM value).
//   2. The owner connection string is read ONLY from hidden TTY input. It is
//      never accepted from environment variables, arguments, or files, and it
//      is never printed, logged, or persisted. It must point at exactly the
//      guarded direct host and database, must not be the runtime role, and
//      must require TLS.
//   3. The operator types an exact confirmation phrase naming the Tournament
//      and the expected write count.
//   4. After connecting: the database identity marker (database, branch,
//      partition) and the owner role are verified, and the owner must be able
//      to UPDATE Judge.preferences.
//   5. The existing apply service runs unchanged in one Serializable
//      transaction: the reviewed plan digest, zero conflicts, the exact
//      expected write count, compare-and-set on each reviewed value, a
//      full-row check that nothing but the planned Judges' `preferences`
//      changed, and a re-read that every entry now matches the source.
//   6. The runtime role's privileges on Judge are read before and after and
//      must be unchanged: this tool never grants anything.

import {
  assertPostgresqlDatabaseIdentityRow,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  type PostgresqlDatabaseIdentityRow,
} from "../lib/database/postgresql-database-identity";
import {
  createJudgeAvailabilityApplyService,
  JudgeAvailabilityApplyError,
  parseJudgeAvailabilitySource,
  type JudgeAvailabilityPlan,
} from "../lib/judges/judge-availability-apply";
import { describeJudgeAvailability } from "../lib/judges/judge-availability";

import {
  resolveJudgeAvailabilityDatabaseConfiguration,
  type JudgeAvailabilityDatabaseConfiguration,
} from "./judge-availability-database";

type Environment = Readonly<Record<string, string | undefined>>;

export const OWNER_APPLY_USAGE =
  "Usage: judge-availability-owner-apply --environment <beta|official> --tournament-id <id> --source <availability.json> --confirm-plan <sha256> --expect-writes <n> [--allow-existing-assignments-outside-availability]";

export type OwnerApplyErrorCode =
  | "USAGE"
  | "TARGET_CONFIGURATION_INVALID"
  | "OWNER_CONNECTION_INVALID"
  | "CONFIRMATION_REJECTED"
  | "OWNER_IDENTITY_MISMATCH"
  | "OWNER_PRIVILEGE_MISSING"
  | "RUNTIME_PRIVILEGES_CHANGED";

export class OwnerApplyError extends Error {
  constructor(readonly code: OwnerApplyErrorCode) {
    super(code);
    this.name = "OwnerApplyError";
  }
}

function fail(code: OwnerApplyErrorCode): never {
  throw new OwnerApplyError(code);
}

export type OwnerApplyArguments = Readonly<{
  environment: "beta" | "official";
  tournamentId: string;
  source: string;
  confirmPlan: string;
  expectWrites: number;
  allowAssignmentsOutsideAvailability: boolean;
}>;

const VALUE_FLAGS = new Set([
  "--environment",
  "--tournament-id",
  "--source",
  "--confirm-plan",
  "--expect-writes",
]);
const ALLOW_FLAG = "--allow-existing-assignments-outside-availability";

export function parseOwnerApplyArguments(argv: readonly string[]): OwnerApplyArguments {
  const args = [...argv];
  const values = new Map<string, string>();
  let allow = false;
  while (args.length > 0) {
    const flag = args.shift()!;
    if (flag === ALLOW_FLAG) {
      if (allow) fail("USAGE");
      allow = true;
      continue;
    }
    const value = args.shift();
    if (!VALUE_FLAGS.has(flag) || values.has(flag) || !value || value.startsWith("--")) {
      fail("USAGE");
    }
    values.set(flag, value);
  }
  const environment = values.get("--environment");
  const tournamentId = values.get("--tournament-id");
  const source = values.get("--source");
  const confirmPlan = values.get("--confirm-plan");
  const expectWritesText = values.get("--expect-writes");
  if (environment !== "beta" && environment !== "official") fail("USAGE");
  if (
    !tournamentId ||
    tournamentId !== tournamentId.trim() ||
    tournamentId.length > 128 ||
    /[\s\u0000-\u001f]/u.test(tournamentId)
  ) {
    fail("USAGE");
  }
  if (!source) fail("USAGE");
  if (!confirmPlan || !/^[0-9a-f]{64}$/u.test(confirmPlan)) fail("USAGE");
  if (!expectWritesText || !/^(0|[1-9][0-9]{0,3})$/u.test(expectWritesText)) fail("USAGE");
  return Object.freeze({
    environment,
    tournamentId,
    source,
    confirmPlan,
    expectWrites: Number(expectWritesText),
    allowAssignmentsOutsideAvailability: allow,
  });
}

const ROLE_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/u;
const ALLOWED_OWNER_URL_PARAMETERS = new Set(["sslmode", "channel_binding"]);

// Validates the operator-supplied owner connection string against the
// guarded target. Returns only the owner role name; the string itself stays
// with the caller and is never echoed.
export function validateOwnerConnectionString(
  connectionString: string,
  configuration: Pick<JudgeAvailabilityDatabaseConfiguration, "host" | "databaseName" | "role">
): Readonly<{ ownerRole: string }> {
  let parsed: URL;
  try {
    parsed = new URL(connectionString.trim());
  } catch {
    fail("OWNER_CONNECTION_INVALID");
  }
  const ownerRole = decodeURIComponent(parsed.username);
  const sslModes = parsed.searchParams.getAll("sslmode");
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !ROLE_PATTERN.test(ownerRole) ||
    !parsed.password ||
    ownerRole === configuration.role ||
    parsed.hostname !== configuration.host ||
    parsed.hostname.split(".")[0]?.endsWith("-pooler") ||
    (parsed.port !== "" && parsed.port !== "5432") ||
    decodeURIComponent(parsed.pathname.slice(1)) !== configuration.databaseName ||
    sslModes.length !== 1 ||
    !["require", "verify-full"].includes(sslModes[0] ?? "") ||
    [...parsed.searchParams.keys()].some((key) => !ALLOWED_OWNER_URL_PARAMETERS.has(key)) ||
    parsed.hash
  ) {
    fail("OWNER_CONNECTION_INVALID");
  }
  return Object.freeze({ ownerRole });
}

export function ownerApplyConfirmationPhrase(args: Pick<OwnerApplyArguments, "tournamentId" | "expectWrites">) {
  return `APPLY ${args.tournamentId} ${args.expectWrites}`;
}

export function runtimeRolePrivilegeQuery(runtimeRole: string) {
  if (!ROLE_PATTERN.test(runtimeRole)) fail("TARGET_CONFIGURATION_INVALID");
  return `SELECT
  has_table_privilege('${runtimeRole}', '"public"."Judge"', 'UPDATE') AS "table_update",
  has_column_privilege('${runtimeRole}', '"public"."Judge"', 'preferences', 'UPDATE') AS "preferences_update",
  has_table_privilege('${runtimeRole}', '"public"."Judge"', 'SELECT') AS "table_select"`;
}

export const OWNER_PRIVILEGE_QUERY = `SELECT
  has_column_privilege(current_user, '"public"."Judge"', 'preferences', 'UPDATE') AS "preferences_update",
  has_table_privilege(current_user, '"public"."Judge"', 'SELECT') AS "judge_select"`;

type OwnerDatabase = Parameters<typeof createJudgeAvailabilityApplyService>[0]["database"] &
  Readonly<{
    $queryRawUnsafe<T>(query: string): Promise<T>;
    $disconnect(): Promise<void>;
  }>;

export type OwnerApplyDependencies = Readonly<{
  argv: readonly string[];
  environment: Environment;
  readSourceFile(path: string): Promise<string>;
  readOwnerConnectionString(): Promise<string>;
  confirm(prompt: string): Promise<string>;
  connect(connectionString: string): Promise<OwnerDatabase>;
  log(line: string): void;
}>;

function single<T>(rows: readonly T[]) {
  if (rows.length !== 1) fail("OWNER_IDENTITY_MISMATCH");
  return rows[0];
}

function writePlan(log: (line: string) => void, plan: JudgeAvailabilityPlan) {
  for (const entry of plan.entries) {
    log(`  entry ${entry.index}: ${entry.status} -> ${describeJudgeAvailability(entry.availability)}`);
  }
  log(`Writes: ${plan.writes}`);
  log(`Conflicts: ${plan.conflicts}`);
  log(`Existing assignments outside availability: ${plan.assignmentsOutsideAvailability}`);
}

// Returns the applied plan. Throws OwnerApplyError or JudgeAvailabilityApplyError.
export async function runOwnerApply(deps: OwnerApplyDependencies) {
  const args = parseOwnerApplyArguments(deps.argv);
  const entries = parseJudgeAvailabilitySource(await deps.readSourceFile(args.source));

  let configuration: JudgeAvailabilityDatabaseConfiguration;
  try {
    configuration = resolveJudgeAvailabilityDatabaseConfiguration(deps.environment, {
      environment: args.environment,
      tournamentId: args.tournamentId,
    });
  } catch {
    fail("TARGET_CONFIGURATION_INVALID");
  }
  if (configuration.backend !== "postgresql") fail("TARGET_CONFIGURATION_INVALID");
  const runtimePrivilegeQuery = runtimeRolePrivilegeQuery(configuration.role);

  deps.log("Mode: owner apply (one-time; the runtime role is not changed)");
  deps.log(`Environment: ${args.environment}`);
  deps.log(`Data partition: ${configuration.dataPartition}`);
  deps.log(`Neon branch: ${configuration.branchId}`);
  deps.log(`Database: ${configuration.databaseName}`);
  deps.log(`Direct host: ${configuration.host}`);
  deps.log(`Runtime role (unchanged): ${configuration.role}`);
  deps.log(`Target tournament: ${args.tournamentId}`);
  deps.log(`Reviewed plan digest: ${args.confirmPlan}`);
  deps.log(`Expected Judge writes: ${args.expectWrites}`);

  const ownerConnectionString = await deps.readOwnerConnectionString();
  const { ownerRole } = validateOwnerConnectionString(ownerConnectionString, configuration);
  deps.log(`Owner role: ${ownerRole}`);

  const phrase = ownerApplyConfirmationPhrase(args);
  const typed = await deps.confirm(`Type "${phrase}" to continue: `);
  if (typed.trim() !== phrase) fail("CONFIRMATION_REJECTED");

  const database = await deps.connect(ownerConnectionString);
  try {
    try {
      const identity = single(
        await database.$queryRawUnsafe<PostgresqlDatabaseIdentityRow[]>(POSTGRESQL_DATABASE_IDENTITY_QUERY)
      );
      assertPostgresqlDatabaseIdentityRow(
        identity,
        {
          databaseName: configuration.databaseName,
          branchId: configuration.branchId,
          dataPartition: configuration.dataPartition,
        },
        ownerRole
      );
    } catch (error) {
      if (error instanceof OwnerApplyError) throw error;
      fail("OWNER_IDENTITY_MISMATCH");
    }
    const ownerPrivileges = single(
      await database.$queryRawUnsafe<Array<Record<string, boolean>>>(OWNER_PRIVILEGE_QUERY)
    );
    if (ownerPrivileges.preferences_update !== true || ownerPrivileges.judge_select !== true) {
      fail("OWNER_PRIVILEGE_MISSING");
    }
    const runtimeBefore = single(
      await database.$queryRawUnsafe<Array<Record<string, boolean>>>(runtimePrivilegeQuery)
    );

    const applied = await createJudgeAvailabilityApplyService({
      database,
      backend: "postgresql",
    }).apply(args.tournamentId, entries, args.confirmPlan, {
      allowAssignmentsOutsideAvailability: args.allowAssignmentsOutsideAvailability,
      expectWrites: args.expectWrites,
    });

    const runtimeAfter = single(
      await database.$queryRawUnsafe<Array<Record<string, boolean>>>(runtimePrivilegeQuery)
    );
    if (JSON.stringify(runtimeAfter) !== JSON.stringify(runtimeBefore)) {
      fail("RUNTIME_PRIVILEGES_CHANGED");
    }
    writePlan(deps.log, applied);
    deps.log(
      `Runtime role Judge.preferences UPDATE: ${runtimeAfter.preferences_update === true ? "yes" : "no"} (unchanged)`
    );
    deps.log(
      applied.writes === 0
        ? "Result: ALREADY_APPLIED (no data was written)"
        : `Result: APPLIED (${applied.writes} Judge record${applied.writes === 1 ? "" : "s"} updated)`
    );
    return applied;
  } finally {
    await database.$disconnect().catch(() => undefined);
  }
}

export function ownerApplyFailureReason(error: unknown) {
  if (error instanceof OwnerApplyError) {
    return error.code === "USAGE" ? OWNER_APPLY_USAGE : error.code;
  }
  if (error instanceof JudgeAvailabilityApplyError) {
    return `${error.code}${error.detail ? ` ${error.detail}` : ""}`;
  }
  if (error instanceof Error && error.message === "SOURCE_FILE_UNREADABLE") return "SOURCE_FILE_UNREADABLE";
  return "OWNER_APPLY_FAILED";
}
