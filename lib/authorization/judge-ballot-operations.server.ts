import "server-only";

import { ballotLifecycleService } from "@/lib/ballots/ballot-lifecycle-service.server";
import { prisma } from "@/lib/prisma.server";

import { authenticatedAuthorizationService } from "./authorization-service.server";
import { createJudgeBallotOperationHandlers } from "./judge-ballot-operations";

const handlers = createJudgeBallotOperationHandlers({
  database: prisma,
  authenticateRead: authenticatedAuthorizationService.authenticateRead,
  authenticateMutation: authenticatedAuthorizationService.authenticateMutation,
  ballotLifecycle: ballotLifecycleService,
});

export const handleJudgeBallotRead = handlers.read;
export const handleJudgeBallotCreation = handlers.create;
export const handleJudgeBallotUpdate = handlers.update;
