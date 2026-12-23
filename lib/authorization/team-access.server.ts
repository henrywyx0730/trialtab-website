import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createTeamAccessHandlers } from "./team-access";

const handlers = createTeamAccessHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
});

export const handleTeamAccessList = handlers.listTeamAccess;
export const handleTeamAccessAdd = handlers.addTeamAccess;
export const handleTeamAccessRemove = handlers.removeTeamAccess;
