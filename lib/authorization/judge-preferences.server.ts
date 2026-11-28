import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createJudgePreferencesHandlers } from "./judge-preferences";

const handlers = createJudgePreferencesHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
});

export const handleJudgePreferencesRead = handlers.readPreferences;
export const handleJudgePreferencesUpdate = handlers.updatePreferences;
