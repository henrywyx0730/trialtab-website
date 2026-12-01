// Reviewed PostgreSQL migration registry (G1).
//
// The single, ordered, checksum-pinned source of truth for which PostgreSQL
// migrations TrialTab tooling may accept. Every migration-aware tool derives
// its pins from this list instead of repeating literals, and every check here
// fails closed:
//   - a migration directory on disk that is not in this list is refused, so a
//     new migration (for example 0003) cannot be deployed or accepted until it
//     is reviewed and added here in a separate, approved change;
//   - a checksum that differs from the reviewed value is refused;
//   - applied migration history must be exactly an ordered prefix of this list
//     (finished, not rolled back, matching checksums), so an unknown, failed,
//     reordered, or duplicated row is refused.
//
// Single-purpose operator tools (the 0001 -> 0002 acceptance harness, the
// Persistent Beta 0002 runner, and the runtime ACL recovery) stay pinned to a
// named migration through `approvedPostgresqlMigrationsThrough`, so adding a
// future entry never silently widens what those tools accept.
//
// This module never connects to a database and never reads credentials.

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const POSTGRESQL_MIGRATIONS_DIRECTORY = "prisma/postgresql/migrations";
export const POSTGRESQL_MIGRATION_LOCK_FILE = "migration_lock.toml";
export const POSTGRESQL_MIGRATION_SQL_FILE = "migration.sql";

export type PostgresqlCatalogCounts = Readonly<{
  tables: number;
  application_index_count: number;
  foreign_key_count: number;
  enum_count: number;
  check_count: number;
}>;

export type ApprovedPostgresqlMigration = Readonly<{
  name: string;
  checksum: string;
  // Application tables first created by this migration, in creation order.
  introducedTables: readonly string[];
  // Cumulative application catalog after this migration (primary keys count
  // as indexes; _prisma_migrations is excluded).
  catalogAfter: PostgresqlCatalogCounts;
}>;

export const POSTGRESQL_MIGRATION_REGISTRY_ERROR_CODES = [
  "UNKNOWN_MIGRATION",
  "UNAPPROVED_MIGRATION",
  "MISSING_MIGRATION",
  "CHECKSUM_MISMATCH",
  "UNEXPECTED_ENTRY",
  "MIGRATION_ORDER_MISMATCH",
  "MIGRATION_NOT_FINISHED",
  "MIGRATION_ROLLED_BACK",
  "INVALID_REGISTRY",
] as const;

export type PostgresqlMigrationRegistryErrorCode =
  (typeof POSTGRESQL_MIGRATION_REGISTRY_ERROR_CODES)[number];

// Carries only an allowlisted code and a migration name or relative path.
export class PostgresqlMigrationRegistryError extends Error {
  constructor(
    readonly code: PostgresqlMigrationRegistryErrorCode,
    readonly detail: string
  ) {
    super(`PostgreSQL migration registry check failed: ${code} (${detail}).`);
    this.name = "PostgresqlMigrationRegistryError";
  }
}

function fail(code: PostgresqlMigrationRegistryErrorCode, detail: string): never {
  throw new PostgresqlMigrationRegistryError(code, detail);
}

function deepFreezeMigration(
  migration: ApprovedPostgresqlMigration
): ApprovedPostgresqlMigration {
  return Object.freeze({
    name: migration.name,
    checksum: migration.checksum,
    introducedTables: Object.freeze([...migration.introducedTables]),
    catalogAfter: Object.freeze({ ...migration.catalogAfter }),
  });
}

// Reviewed history. Append a new entry only in a separately approved change
// that also adds the migration directory, its reviewed checksum, its tables,
// and the verified cumulative catalog counts.
export const APPROVED_POSTGRESQL_MIGRATIONS: readonly ApprovedPostgresqlMigration[] =
  Object.freeze(
    [
      {
        name: "0001_complete_foundation",
        checksum:
          "75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef",
        introducedTables: [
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
        ],
        catalogAfter: {
          tables: 23,
          application_index_count: 51,
          foreign_key_count: 30,
          enum_count: 17,
          check_count: 38,
        },
      },
      {
        name: "0002_add_tournament_role_grants",
        checksum:
          "144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e",
        introducedTables: ["TournamentRoleGrant"],
        catalogAfter: {
          tables: 24,
          application_index_count: 54,
          foreign_key_count: 31,
          enum_count: 17,
          check_count: 38,
        },
      },
      {
        // Alters TournamentIdentity only (two nullable columns and a
        // replacement of its existing type/target CHECK); no new table.
        name: "0003_add_judge_identity_retirement",
        checksum:
          "8c88df226ba468f5b9128e431436b2e0c3798ffaaeac2a4b336639864a01cde1",
        introducedTables: [],
        catalogAfter: {
          tables: 24,
          application_index_count: 54,
          foreign_key_count: 31,
          enum_count: 17,
          check_count: 38,
        },
      },
      {
        // Drops NOT NULL on Score.value (draft Comments before a score);
        // metadata-only, no table, index, key, enum, or CHECK change.
        name: "0004_allow_draft_score_without_value",
        checksum:
          "1a808604370912fd360ed5cd88919a2b715bb851cb2d90b9ed68aa7a1265e79b",
        introducedTables: [],
        catalogAfter: {
          tables: 24,
          application_index_count: 54,
          foreign_key_count: 31,
          enum_count: 17,
          check_count: 38,
        },
      },
      {
        // Adds the optional UserPassword credential table (one Argon2id PHC hash
        // per User); additive, no existing table or row changes.
        name: "0005_add_user_passwords",
        checksum:
          "eab6bad61128d66faae7b24b521a66015a59132209f5b05529b7c6d58aa731d9",
        introducedTables: ["UserPassword"],
        catalogAfter: {
          tables: 25,
          application_index_count: 55,
          foreign_key_count: 32,
          enum_count: 17,
          check_count: 39,
        },
      },
      {
        // Adds native tournament registration forms and participant submissions;
        // additive, no existing table or row changes.
        name: "0006_add_tournament_registrations",
        checksum:
          "b5828d856f6ddaabf2b1ae6a7db64fb4d1516f8fe83e20dcc875ebd5fdb1a478",
        introducedTables: ["RegistrationForm", "RegistrationSubmission"],
        catalogAfter: {
          tables: 27,
          application_index_count: 62,
          foreign_key_count: 35,
          enum_count: 19,
          check_count: 42,
        },
      },
      {
        // Adds explicit tournament lifecycle status (UPCOMING, IN_PROGRESS, PAST).
        name: "0007_add_tournament_status",
        checksum:
          "921599fb98f3a5a3f31f9e7ab44dc9b170404a655ff424bfd3fef8bd47309616",
        introducedTables: [],
        catalogAfter: {
          tables: 27,
          application_index_count: 62,
          foreign_key_count: 35,
          enum_count: 20,
          check_count: 42,
        },
      },
      {
        // Adds participant detail columns (certificateName, gender, graduationYear,
        // phone, parentPhone, counselorSupport, mockTrialExperience) to RegistrationSubmission.
        name: "0008_add_registration_participant_details",
        checksum:
          "40f7b6e1c575d8f6a2e8531ba7b2668aa381f42bdf225f9be3fbd2a9e195a49e",
        introducedTables: [],
        catalogAfter: {
          tables: 27,
          application_index_count: 62,
          foreign_key_count: 35,
          enum_count: 20,
          check_count: 42,
        },
      },
    ].map(deepFreezeMigration)
  );

// Structural self-check, run at import: contiguous numbering from 0001,
// canonical names, 64-hex checksums, no table introduced twice, and
// non-decreasing catalog totals. A malformed registry refuses to load.
export function assertPostgresqlMigrationRegistry(
  registry: readonly ApprovedPostgresqlMigration[]
) {
  if (registry.length === 0) fail("INVALID_REGISTRY", "empty");
  const tables = new Set<string>();
  registry.forEach((migration, index) => {
    const match = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*$/u.exec(migration.name);
    if (!match || Number(match[1]) !== index + 1) {
      fail("INVALID_REGISTRY", `name.${index}`);
    }
    if (!/^[0-9a-f]{64}$/u.test(migration.checksum)) {
      fail("INVALID_REGISTRY", `checksum.${migration.name}`);
    }
    // The foundation must create tables; later migrations may only alter
    // existing ones (for example 0003, which adds columns and a CHECK).
    if (index === 0 && migration.introducedTables.length === 0) {
      fail("INVALID_REGISTRY", `tables.${migration.name}`);
    }
    for (const table of migration.introducedTables) {
      if (!/^[A-Za-z][A-Za-z0-9]*$/u.test(table) || tables.has(table)) {
        fail("INVALID_REGISTRY", `table.${migration.name}`);
      }
      tables.add(table);
    }
    if (migration.catalogAfter.tables !== tables.size) {
      fail("INVALID_REGISTRY", `catalog.tables.${migration.name}`);
    }
    const previous = registry[index - 1]?.catalogAfter;
    if (previous) {
      for (const key of Object.keys(previous) as Array<keyof PostgresqlCatalogCounts>) {
        if (migration.catalogAfter[key] < previous[key]) {
          fail("INVALID_REGISTRY", `catalog.${key}.${migration.name}`);
        }
      }
    }
  });
}

assertPostgresqlMigrationRegistry(APPROVED_POSTGRESQL_MIGRATIONS);

export const LATEST_APPROVED_POSTGRESQL_MIGRATION =
  APPROVED_POSTGRESQL_MIGRATIONS[APPROVED_POSTGRESQL_MIGRATIONS.length - 1]!;

export function approvedPostgresqlMigration(name: string) {
  const migration = APPROVED_POSTGRESQL_MIGRATIONS.find(
    (candidate) => candidate.name === name
  );
  if (!migration) fail("UNKNOWN_MIGRATION", name);
  return migration;
}

// The approved history up to and including `name`, in order.
export function approvedPostgresqlMigrationsThrough(name: string) {
  const index = APPROVED_POSTGRESQL_MIGRATIONS.findIndex(
    (candidate) => candidate.name === name
  );
  if (index < 0) fail("UNKNOWN_MIGRATION", name);
  return Object.freeze(APPROVED_POSTGRESQL_MIGRATIONS.slice(0, index + 1));
}

// Every application table created by the approved history through `name`.
export function approvedPostgresqlApplicationTablesThrough(name: string) {
  return Object.freeze(
    approvedPostgresqlMigrationsThrough(name).flatMap(
      ({ introducedTables }) => introducedTables
    )
  );
}

// ---------------------------------------------------------------------------
// Local migration directory
// ---------------------------------------------------------------------------

export type LocalPostgresqlMigrations = Readonly<{
  // Every entry directly under the migrations directory, sorted.
  entries: readonly string[];
  // Migration directory name -> sha256 of its migration.sql.
  checksums: Readonly<Record<string, string>>;
  // Migration directory name -> sorted entries inside it.
  contents: Readonly<Record<string, readonly string[]>>;
}>;

// Reads the migrations directory without following symbolic links. Anything
// that is not a regular file or directory is reported as unexpected.
export function inspectLocalPostgresqlMigrations(
  root = process.cwd()
): LocalPostgresqlMigrations {
  const directory = join(root, POSTGRESQL_MIGRATIONS_DIRECTORY);
  const entries = readdirSync(directory).sort();
  const checksums: Record<string, string> = {};
  const contents: Record<string, readonly string[]> = {};
  for (const entry of entries) {
    const path = join(directory, entry);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) fail("UNEXPECTED_ENTRY", entry);
    if (entry === POSTGRESQL_MIGRATION_LOCK_FILE) {
      if (!stat.isFile()) fail("UNEXPECTED_ENTRY", entry);
      continue;
    }
    if (!stat.isDirectory()) fail("UNEXPECTED_ENTRY", entry);
    const inner = readdirSync(path).sort();
    contents[entry] = Object.freeze(inner);
    const sql = join(path, POSTGRESQL_MIGRATION_SQL_FILE);
    if (inner.includes(POSTGRESQL_MIGRATION_SQL_FILE)) {
      const sqlStat = lstatSync(sql);
      if (!sqlStat.isFile() || sqlStat.isSymbolicLink()) {
        fail("UNEXPECTED_ENTRY", `${entry}/${POSTGRESQL_MIGRATION_SQL_FILE}`);
      }
      checksums[entry] = createHash("sha256").update(readFileSync(sql)).digest("hex");
    }
  }
  return Object.freeze({
    entries: Object.freeze(entries),
    checksums: Object.freeze(checksums),
    contents: Object.freeze(contents),
  });
}

// The local directory must contain exactly the approved migrations through
// `through` (default: the latest approved), each holding only migration.sql
// with the reviewed checksum, plus migration_lock.toml. An extra migration is
// UNAPPROVED_MIGRATION, never silently accepted.
export function assertLocalPostgresqlMigrationsApproved(
  local: LocalPostgresqlMigrations,
  through = LATEST_APPROVED_POSTGRESQL_MIGRATION.name
) {
  const approved = approvedPostgresqlMigrationsThrough(through);
  const approvedNames = new Set(approved.map(({ name }) => name));
  if (!local.entries.includes(POSTGRESQL_MIGRATION_LOCK_FILE)) {
    fail("MISSING_MIGRATION", POSTGRESQL_MIGRATION_LOCK_FILE);
  }
  for (const entry of local.entries) {
    if (entry === POSTGRESQL_MIGRATION_LOCK_FILE) continue;
    if (!approvedNames.has(entry)) {
      fail(/^\d{4}_/u.test(entry) ? "UNAPPROVED_MIGRATION" : "UNEXPECTED_ENTRY", entry);
    }
  }
  for (const migration of approved) {
    const inner = local.contents[migration.name];
    if (!inner) fail("MISSING_MIGRATION", migration.name);
    if (JSON.stringify(inner) !== JSON.stringify([POSTGRESQL_MIGRATION_SQL_FILE])) {
      fail("UNEXPECTED_ENTRY", migration.name);
    }
    if (local.checksums[migration.name] !== migration.checksum) {
      fail("CHECKSUM_MISMATCH", migration.name);
    }
  }
}

// ---------------------------------------------------------------------------
// Applied migration history (_prisma_migrations)
// ---------------------------------------------------------------------------

export type AppliedPostgresqlMigration = Readonly<{
  migration_name: string;
  checksum: string;
  finished_at: Date | string | null;
  rolled_back_at: Date | string | null;
}>;

// Rows must be supplied in application order (ORDER BY started_at, id). The
// history must be exactly the approved prefix through `through` when
// `exact` is true, or any approved prefix of it (including empty) when false,
// which is how a pre-deploy check accepts a database that is behind.
export function assertAppliedPostgresqlMigrations(
  rows: readonly AppliedPostgresqlMigration[],
  options: Readonly<{ through?: string; exact?: boolean }> = {}
) {
  const approved = approvedPostgresqlMigrationsThrough(
    options.through ?? LATEST_APPROVED_POSTGRESQL_MIGRATION.name
  );
  const exact = options.exact ?? true;
  // "Unapproved" is judged against the approval scope being checked: a
  // migration beyond `through` is unapproved for that scope.
  const inScope = (name: string) => approved.some((migration) => migration.name === name);
  if (rows.length > approved.length) {
    const unknown = rows.find((row) => !inScope(row.migration_name));
    fail(
      unknown ? "UNAPPROVED_MIGRATION" : "MIGRATION_ORDER_MISMATCH",
      unknown?.migration_name ?? "history-longer-than-approved"
    );
  }
  rows.forEach((row, index) => {
    const expected = approved[index]!;
    if (row.migration_name !== expected.name) {
      fail(
        inScope(row.migration_name) ? "MIGRATION_ORDER_MISMATCH" : "UNAPPROVED_MIGRATION",
        row.migration_name
      );
    }
    if (row.checksum !== expected.checksum) fail("CHECKSUM_MISMATCH", expected.name);
    if (row.finished_at === null) fail("MIGRATION_NOT_FINISHED", expected.name);
    if (row.rolled_back_at !== null) fail("MIGRATION_ROLLED_BACK", expected.name);
  });
  if (exact && rows.length !== approved.length) {
    fail("MISSING_MIGRATION", approved[rows.length]!.name);
  }
}

// Read-only query for the applied history in application order.
export const APPLIED_POSTGRESQL_MIGRATIONS_QUERY = `
  SELECT "migration_name", "checksum", "finished_at", "rolled_back_at"
  FROM "_prisma_migrations"
  ORDER BY "started_at" ASC, "id" ASC
`;
