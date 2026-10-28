import "server-only";

import { prisma } from "@/lib/prisma.server";
import { activationCredentialLifecycleService } from "@/lib/identity/activation-credential-service.server";
import { createConfiguredInvitationSendingService } from "@/lib/identity/invitation-sending-service.server";

import { createAdminJudgeManagementHandlers } from "./admin-judge-management";
import { authenticatedAuthorizationService } from "./authorization-service.server";

const handlers = createAdminJudgeManagementHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation:
    authenticatedAuthorizationService.authenticateMutation,
  getInvitations: createConfiguredInvitationSendingService,
  credentials: activationCredentialLifecycleService,
});

export const handleAdminJudgeList = handlers.listJudges;
export const handleAdminJudgeInvitation = handlers.inviteJudge;
export const handleAdminJudgeMutation = handlers.mutateJudge;
