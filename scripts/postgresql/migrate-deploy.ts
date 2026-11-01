import { spawn } from "node:child_process";

import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../../app/generated/prisma-postgresql/client";
import {
  assertPostgresqlDatabaseIdentityRow,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
  type PostgresqlDatabaseIdentityRow,
} from "../../lib/database/postgresql-database-identity";

import { resolvePostgresqlMigrationTarget } from "./migration-target";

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
  const target = resolvePostgresqlMigrationTarget(process.env);
  const adapter = new PrismaNeon({ connectionString: target.databaseUrl });
  const database = new PrismaClient({ adapter });
  try {
    await verifyTarget(database, target);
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
}

runMigration().catch(() => {
  process.stderr.write("PostgreSQL migration deployment failed.\n");
  process.exitCode = 1;
});
