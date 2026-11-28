import "server-only";

import { authenticatedAuthorizationService } from "@/lib/authorization/authorization-service.server";
import { prisma } from "@/lib/prisma.server";

import { createRegistrationHandlers } from "./registration-service";

const handlers = createRegistrationHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
});

export const handlePublicRegistrationRead = handlers.readPublicForm;
export const handlePublicRegistrationSubmit = handlers.submitPublicRegistration;
export const handleAdminRegistrationsRead = handlers.readAdminRegistrations;
export const handleAdminRegistrationFormConfigure =
  handlers.configureAdminRegistrationForm;
export const handleAdminRegistrationSubmissionMutate =
  handlers.mutateAdminSubmission;
export const handleAdminRegistrationsSync =
  handlers.syncAdminRegistrationsToTeams;
