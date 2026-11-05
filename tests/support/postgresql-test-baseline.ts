import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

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
] as const;

export type PostgresqlBaselineMigration = Readonly<{
  migration_name: string;
  checksum: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}>;

export function expectedPostgresqlBaselineChecksum(root = process.cwd()) {
  const migrationsDirectory = join(root, "prisma", "postgresql", "migrations");
  const migrationDirectories = readdirSync(migrationsDirectory, {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort();
  if (
    JSON.stringify(migrationDirectories) !==
    JSON.stringify([
      "0001_complete_foundation",
      "0002_add_tournament_role_grants",
    ])
  ) {
    throw new Error("Disposable PostgreSQL baseline migrations are invalid.");
  }
  return createHash("sha256")
    .update(
      readFileSync(
        join(migrationsDirectory, "0001_complete_foundation", "migration.sql")
      )
    )
    .digest("hex");
}

export function expectedPostgresqlMigrationChecksums(root = process.cwd()): Map<
  string,
  string
> {
  const migrationsDirectory = join(root, "prisma", "postgresql", "migrations");
  const expected = [
    "0001_complete_foundation",
    "0002_add_tournament_role_grants",
  ] as const;
  const actual = readdirSync(migrationsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error("Disposable PostgreSQL migrations are invalid.");
  }
  return new Map(
    expected.map((name) => [
      name,
      createHash("sha256")
        .update(readFileSync(join(migrationsDirectory, name, "migration.sql")))
        .digest("hex"),
    ])
  );
}

export function assertPostgresqlBaselineMigration(
  migrations: readonly PostgresqlBaselineMigration[],
  expectedChecksum = expectedPostgresqlBaselineChecksum()
) {
  const migration = migrations[0];
  if (
    migrations.length !== 1 ||
    migration?.migration_name !== "0001_complete_foundation" ||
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
  if (migrations.length !== expected.size) {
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
    ORDER BY "started_at" ASC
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
