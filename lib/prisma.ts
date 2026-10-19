import { PrismaClient } from "@/app/generated/prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { resolveDatabaseConfiguration } from "@/lib/deployment/database-config.mjs";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

const DEPLOYMENT_SQLITE_SETUP = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = FULL;
`;

export function createPrismaClient(
  environment: Record<string, string | undefined> = process.env
) {
  const configuration = resolveDatabaseConfiguration(environment);
  const adapter = new PrismaBetterSqlite3({
    url: configuration.databaseUrl,
    timeout: 5_000,
  });

  if (configuration.deploymentRuntime) {
    const connect = adapter.connect.bind(adapter);
    const connectToShadowDb = adapter.connectToShadowDb.bind(adapter);
    adapter.connect = async () => {
      const connection = await connect();
      await connection.executeScript(DEPLOYMENT_SQLITE_SETUP);
      return connection;
    };
    adapter.connectToShadowDb = async () => {
      const connection = await connectToShadowDb();
      await connection.executeScript(DEPLOYMENT_SQLITE_SETUP);
      return connection;
    };
  }

  return new PrismaClient({
    adapter,
  });
}

export const prisma =
  globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
