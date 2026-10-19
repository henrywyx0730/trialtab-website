import "server-only";

import { prisma } from "@/lib/prisma";

import { createReadinessHandler } from "./health";

export const handleReadinessRequest = createReadinessHandler(async () => {
  await prisma.$queryRawUnsafe("SELECT 1");
});
