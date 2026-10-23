import { spawn } from "node:child_process";

import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../../app/generated/prisma-postgresql/client";

import { resolvePostgresqlMigrationTarget } from "./migration-target";

async function verifyTarget(database: PrismaClient, target: {
  databaseName: string;
  role: string;
}) {
  const rows = await database.$queryRawUnsafe<
    Array<{ database_name: string; role_name: string }>
  >(
    "SELECT current_database()::text AS database_name, current_user::text AS role_name"
  );
  if (
    rows.length !== 1 ||
    rows[0]?.database_name !== target.databaseName ||
    rows[0]?.role_name !== target.role
  ) {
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
