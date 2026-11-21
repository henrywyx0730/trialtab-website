import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createRosterMutationHandlers } from "./roster-mutations";

const handlers = createRosterMutationHandlers({
  database: prisma,
  authenticateMutation:
    authenticatedAuthorizationService.authenticateMutation,
});

export const handleRosterSave = handlers.saveRoster;
export const handleRosterRoleSave = handlers.saveRosterRole;
