import "server-only";

import { authenticatedAuthorizationService } from "@/lib/authorization/authorization-service.server";
import { prisma } from "@/lib/prisma.server";

import { createReconciliationSnapshotHandler } from "./snapshot-http";

export const handleReconciliationSnapshot = createReconciliationSnapshotHandler({
  database: prisma,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
});
