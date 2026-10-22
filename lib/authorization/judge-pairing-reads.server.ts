import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createJudgePairingReadHandler } from "./judge-pairing-reads";

export const handleJudgePairingRead = createJudgePairingReadHandler({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
});
