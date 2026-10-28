import "server-only";

import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createJudgeAssignmentManagementHandlers } from "./judge-assignment-management";

const handlers = createJudgeAssignmentManagementHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation:
    authenticatedAuthorizationService.authenticateMutation,
});

export const handleJudgeAssignmentList = handlers.listAssignments;
export const handleJudgeAssignmentCreation = handlers.createAssignment;
export const handleJudgeAssignmentDeletion = handlers.deleteAssignment;
export const handleJudgeAssignmentReactivation = handlers.reactivateAssignment;
