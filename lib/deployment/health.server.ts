import "server-only";

import { prisma } from "@/lib/prisma.server";

import { createReadinessHandler } from "./health";
import { assertReplicationHealthy } from "./replication-health.mjs";

export const handleReadinessRequest = createReadinessHandler(async () => {
  await prisma.$queryRawUnsafe("SELECT 1");
  assertReplicationHealthy();
});
