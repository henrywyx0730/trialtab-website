import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createTournamentAdminHandlers } from "./tournament-admins";

const handlers = createTournamentAdminHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
});

export const handleTournamentAdminsList = handlers.listAdmins;
export const handleTournamentAdminAdd = handlers.addAdmin;
export const handleTournamentAdminRemove = handlers.removeAdmin;
