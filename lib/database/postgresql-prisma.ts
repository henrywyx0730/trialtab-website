import { PrismaNeon } from "@prisma/adapter-neon";

import type { PrismaClient as ApplicationPrismaClient } from "@/app/generated/prisma/client";
import { PrismaClient as NativePostgresqlPrismaClient } from "@/app/generated/prisma-postgresql/client";
import { resolvePostgresqlRuntimeConfiguration } from "@/lib/database/postgresql-runtime";

export function createPostgresqlPrismaClient(
  environment: Readonly<Record<string, string | undefined>> = process.env
): ApplicationPrismaClient {
  const configuration = resolvePostgresqlRuntimeConfiguration(environment);
  const adapter = new PrismaNeon({
    connectionString: configuration.databaseUrl,
  });

  // Both generated clients have an exact datamodel parity test. This single
  // boundary cast keeps domain services provider-neutral while their Prisma
  // namespaces remain nominally distinct.
  return new NativePostgresqlPrismaClient({ adapter }) as unknown as ApplicationPrismaClient;
}

export type PostgresqlPrismaClient = ReturnType<
  typeof createPostgresqlPrismaClient
>;
