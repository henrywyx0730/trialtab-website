import { spawn } from "node:child_process";

import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../../app/generated/prisma-postgresql/client";
import {
  assertPostgresqlDatabaseIdentityRow,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  type PostgresqlDatabaseIdentityRow,
} from "../../lib/database/postgresql-database-identity";

import {
  APPLIED_POSTGRESQL_MIGRATIONS_QUERY,
  PostgresqlMigrationRegistryError,
  assertAppliedPostgresqlMigrations,
  assertLocalPostgresqlMigrationsApproved,
  inspectLocalPostgresqlMigrations,
  type AppliedPostgresqlMigration,
} from "./migration-registry";
import { resolvePostgresqlMigrationTarget } from "./migration-target";

// The applied history must be an approved prefix before deploy (a database may
// be behind) and exactly the approved history afterwards. A database without
// _prisma_migrations has an empty history.
async function verifyAppliedHistory(database: PrismaClient, exact: boolean) {
  const [presence] = await database.$queryRawUnsafe<Array<{ present: boolean }>>(
    `SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS "present"`
  );
  const rows = presence?.present
    ? await database.$queryRawUnsafe<AppliedPostgresqlMigration[]>(
        APPLIED_POSTGRESQL_MIGRATIONS_QUERY
      )
    : [];
  assertAppliedPostgresqlMigrations(rows, { exact });
}

async function verifyTarget(database: PrismaClient, target: {
  databaseName: string;
  branchId: string;
  dataPartition: "official" | "beta";
  role: string;
}) {
  const rows = await database.$queryRawUnsafe<
    PostgresqlDatabaseIdentityRow[]
  >(POSTGRESQL_DATABASE_IDENTITY_QUERY);
  if (rows.length !== 1) {
    throw new Error("PostgreSQL migration target verification failed.");
  }
  try {
    assertPostgresqlDatabaseIdentityRow(
      rows[0],
      {
        databaseName: target.databaseName,
        branchId: target.branchId,
        dataPartition: target.dataPartition,
      },
      target.role
    );
  } catch {
    throw new Error("PostgreSQL migration target verification failed.");
  }
}

async function runMigration() {
  // Refuse before any connection if the local migrations directory holds an
  // unapproved migration (e.g. an unreviewed 0003), a changed checksum, or
  // anything unexpected.
  assertLocalPostgresqlMigrationsApproved(inspectLocalPostgresqlMigrations());

  const target = resolvePostgresqlMigrationTarget(process.env);
  const adapter = new PrismaNeon({ connectionString: target.databaseUrl });
  const database = new PrismaClient({ adapter });
  try {
    await verifyTarget(database, target);
    await verifyAppliedHistory(database, false);
  } finally {
    await database.$disconnect();
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "node_modules/prisma/build/index.js",
        "migrate",
        "deploy",
        "--config",
        "prisma/postgresql/prisma.migrate.config.ts",
      ],
      { env: process.env, stdio: "inherit" }
    );
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0 && signal === null) resolve();
      else reject(new Error("PostgreSQL migration deployment failed."));
    });
  });

  // Afterwards the history must be exactly the approved list, in order.
  const verification = new PrismaClient({
    adapter: new PrismaNeon({ connectionString: target.databaseUrl }),
  });
  try {
    await verifyTarget(verification, target);
    await verifyAppliedHistory(verification, true);
  } finally {
    await verification.$disconnect();
  }
}

runMigration().catch((error: unknown) => {
  // Registry failures carry only an allowlisted code and a migration name.
  if (error instanceof PostgresqlMigrationRegistryError) {
    process.stderr.write(`${error.message}\n`);
  }
  process.stderr.write("PostgreSQL migration deployment failed.\n");
  process.exitCode = 1;
});
