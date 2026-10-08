import "server-only";

import { prisma } from "@/lib/prisma";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createRosterMutationHandlers } from "./roster-mutations";

const handlers = createRosterMutationHandlers({
  database: prisma,
  authenticateMutation:
    authenticatedAuthorizationService.authenticateMutation,
});

export const handleRosterSave = handlers.saveRoster;
