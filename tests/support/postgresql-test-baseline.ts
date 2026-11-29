import {
  APPROVED_POSTGRESQL_MIGRATIONS,
  assertLocalPostgresqlMigrationsApproved,
  inspectLocalPostgresqlMigrations,
} from "../../scripts/postgresql/migration-registry";
import type { ApplicationPrismaClient } from "../../lib/database/application-prisma";
import {
  assertPostgresqlConcurrencyCatalogCounts,
  POSTGRESQL_CONCURRENCY_CATALOG_QUERY,
  type PostgresqlConcurrencyCatalogCounts,
} from "./postgresql-concurrency-harness";
import {
  verifyPostgresqlConcurrencyTarget,
  type PostgresqlConcurrencyTarget,
} from "./postgresql-concurrency-target";

export const POSTGRESQL_APPLICATION_TABLES = [
  "Tournament",
  "User",
  "UserPassword",
  "Session",
  "UserEmail",
  "AuthenticationChallenge",
  "AdminBootstrapGrant",
  "TournamentMembership",
  "TournamentRoleGrant",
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
  "RegistrationForm",
  "RegistrationSubmission",
] as const;

export type PostgresqlBaselineMigration = Readonly<{
  migration_name: string;
  checksum: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}>;

// Disposable PostgreSQL databases must be built from exactly the reviewed
// migration registry: the local directory is verified (no unapproved
// migration, matching checksums) before any expectation is derived.
function verifiedLocalMigrations(root: string) {
  try {
    assertLocalPostgresqlMigrationsApproved(inspectLocalPostgresqlMigrations(root));
  } catch {
    throw new Error("Disposable PostgreSQL migrations are invalid.");
  }
  return APPROVED_POSTGRESQL_MIGRATIONS;
}

export function expectedPostgresqlBaselineChecksum(root = process.cwd()) {
  return verifiedLocalMigrations(root)[0]!.checksum;
}

export function expectedPostgresqlMigrationChecksums(root = process.cwd()): Map<
  string,
  string
> {
  return new Map(
    verifiedLocalMigrations(root).map(({ name, checksum }) => [name, checksum])
  );
}

export function assertPostgresqlBaselineMigration(
  migrations: readonly PostgresqlBaselineMigration[],
  expectedChecksum = expectedPostgresqlBaselineChecksum()
) {
  const migration = migrations[0];
  if (
    migrations.length !== 1 ||
    migration?.migration_name !== APPROVED_POSTGRESQL_MIGRATIONS[0]!.name ||
    migration.checksum !== expectedChecksum ||
    !migration.finished_at ||
    migration.rolled_back_at !== null
  ) {
    throw new Error("Disposable PostgreSQL baseline migration is invalid.");
  }
}

export function assertPostgresqlMigrations(
  migrations: readonly PostgresqlBaselineMigration[],
  expected = expectedPostgresqlMigrationChecksums()
) {
  if (
    migrations.length !== expected.size ||
    JSON.stringify(migrations.map(({ migration_name }) => migration_name)) !==
      JSON.stringify([...expected.keys()])
  ) {
    throw new Error("Disposable PostgreSQL migrations are invalid.");
  }
  for (const migration of migrations) {
    if (
      migration.checksum !== expected.get(migration.migration_name) ||
      !migration.finished_at ||
      migration.rolled_back_at !== null
    ) {
      throw new Error("Disposable PostgreSQL migrations are invalid.");
    }
  }
}

export async function verifyPostgresqlTestBaseline(input: {
  database: ApplicationPrismaClient;
  target: PostgresqlConcurrencyTarget;
  requireEmpty: boolean;
}) {
  await verifyPostgresqlConcurrencyTarget(input.database, input.target);
  const migrations = await input.database.$queryRawUnsafe<
    PostgresqlBaselineMigration[]
  >(`
    SELECT "migration_name", "checksum", "finished_at", "rolled_back_at"
    FROM "_prisma_migrations"
    ORDER BY "started_at" ASC, "id" ASC
  `);
  assertPostgresqlMigrations(migrations);

  const tables = await input.database.$queryRawUnsafe<Array<{ table_name: string }>>(`
    SELECT "tablename"::text AS "table_name"
    FROM "pg_catalog"."pg_tables"
    WHERE "schemaname" = 'public'
    ORDER BY "tablename" ASC
  `);
  const expectedTables = [...POSTGRESQL_APPLICATION_TABLES, "_prisma_migrations"].sort();
  if (
    JSON.stringify(tables.map(({ table_name }) => table_name)) !==
    JSON.stringify(expectedTables)
  ) {
    throw new Error("Disposable PostgreSQL baseline tables are invalid.");
  }

  const catalog = await input.database.$queryRawUnsafe<
    PostgresqlConcurrencyCatalogCounts[]
  >(POSTGRESQL_CONCURRENCY_CATALOG_QUERY);
  assertPostgresqlConcurrencyCatalogCounts(catalog[0]);

  if (input.requireEmpty) {
    for (const table of POSTGRESQL_APPLICATION_TABLES) {
      const rows = await input.database.$queryRawUnsafe<Array<{ count: bigint }>>(
        `SELECT COUNT(*)::bigint AS count FROM "${table}"`
      );
      if (rows[0]?.count !== BigInt(0)) {
        throw new Error("Disposable PostgreSQL application data is not empty.");
      }
    }
  }
}
