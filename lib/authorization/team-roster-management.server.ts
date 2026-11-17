import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createTeamRosterHandlers } from "./team-roster-management";

const handlers = createTeamRosterHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
});

export const handleTeamRosterRead = handlers.listRoster;
export const handleTeamRosterImport = handlers.importRoster;
