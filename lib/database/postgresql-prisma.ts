import { PrismaNeon } from "@prisma/adapter-neon";

import type { PrismaClient as ApplicationPrismaClient } from "@/app/generated/prisma/client";
import { PrismaClient as NativePostgresqlPrismaClient } from "@/app/generated/prisma-postgresql/client";
import {
  createDatabaseIdentityVerificationGate,
  requirePostgresqlRuntimeDatabaseIdentity,
  resolvePostgresqlRuntimeConfiguration,
} from "@/lib/database/postgresql-runtime";
import { resolveApplicationModeConfiguration } from "@/lib/application-mode";
import { hasVercelDeploymentMarkers } from "@/lib/deployment/vercel-runtime.mjs";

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
  const nativeClient = new NativePostgresqlPrismaClient({ adapter });
  if (!hasVercelDeploymentMarkers(environment) && !configuration.branchId) {
    return nativeClient as unknown as ApplicationPrismaClient;
  }

  const expectedPartition =
    resolveApplicationModeConfiguration(environment).dataPartition;
  const ensureIdentity = createDatabaseIdentityVerificationGate(
    nativeClient,
    requirePostgresqlRuntimeDatabaseIdentity(configuration, expectedPartition)
  );
  const guardedClient = nativeClient.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          await ensureIdentity();
          return query(args);
        },
      },
    },
  });

  return guardedClient as unknown as ApplicationPrismaClient;
}

export type PostgresqlPrismaClient = ReturnType<
  typeof createPostgresqlPrismaClient
>;
