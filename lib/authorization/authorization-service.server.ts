import "server-only";

import { prisma } from "@/lib/prisma.server";
import {
  resolveAuthenticatedRequest,
  validateAuthenticatedRequestMutation,
} from "@/lib/identity/csrf-service.server";

import { createAuthorizationPolicyService } from "./authorization-policy";
import { createAuthenticatedAuthorizationService } from "./authorization-request";

export const authorizationPolicyService = createAuthorizationPolicyService({
  database: prisma,
});

export const authenticatedAuthorizationService =
  createAuthenticatedAuthorizationService({
    policy: authorizationPolicyService,
    resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation,
  });
