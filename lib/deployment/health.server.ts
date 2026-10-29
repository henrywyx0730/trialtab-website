import "server-only";

import { prisma } from "@/lib/prisma.server";
import { resolveApplicationModeConfiguration } from "@/lib/application-mode";
import { verifyPostgresqlRuntimeConnection } from "@/lib/database/postgresql-runtime";
import { resolveApplicationDatabaseBackend } from "@/lib/database/application-prisma";

import { createReadinessHandler } from "./health";
import { assertReplicationHealthy } from "./replication-health.mjs";

export const handleReadinessRequest = createReadinessHandler(async () => {
  const backend = resolveApplicationDatabaseBackend();
  if (backend === "postgresql") {
    const mode = resolveApplicationModeConfiguration();
    await verifyPostgresqlRuntimeConnection(
      prisma,
      mode.deployed ? mode.dataPartition : undefined
    );
  } else {
    await prisma.$queryRawUnsafe("SELECT 1");
  }
  assertReplicationHealthy();
});
