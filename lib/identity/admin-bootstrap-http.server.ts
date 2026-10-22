import "server-only";

import { after } from "next/server";

import { prisma } from "@/lib/prisma.server";
import {
  createAdminBootstrapCompletionService,
  createAdminBootstrapGrantService,
} from "./admin-bootstrap-lifecycle";
import { createAdminBootstrapHttpHandlers } from "./admin-bootstrap-http";
import { authenticationChallengeLifecycleService } from "./authentication-challenge-service.server";
import { createConfiguredAuthenticationEmailDeliveryService } from "./authentication-email-delivery-service.server";
import { loadAuthenticationRateLimitBoundary } from "./authentication-rate-limit.server";
import { createSessionCsrfToken } from "./csrf";
import { loadCsrfKeyring } from "./csrf-keyring.server";
import { resolveAuthenticatedRequest } from "./csrf-service.server";
import {
  loadSessionSecurityConfiguration,
  setSessionCookie,
} from "./session-cookie.server";
import {
  createSessionInTransaction,
  revokeSessionInTransaction,
} from "./session-lifecycle";
import { sessionLifecycleService } from "./session-service.server";

const grants = createAdminBootstrapGrantService({ database: prisma });
const completion = createAdminBootstrapCompletionService({
  database: prisma,
  challenges: authenticationChallengeLifecycleService,
  createSessionInTransaction,
  revokeSessionInTransaction,
});
const rateLimitBoundary = loadAuthenticationRateLimitBoundary();
const handlers = createAdminBootstrapHttpHandlers({
  grants,
  completion,
  emailDelivery: createConfiguredAuthenticationEmailDeliveryService(),
  sessions: sessionLifecycleService,
  sessionRequests: { resolveAuthenticatedRequest },
  limiter: rateLimitBoundary.limiter,
  trustedNetworkKey: rateLimitBoundary.trustedNetworkKey,
  getConfiguration: loadSessionSecurityConfiguration,
  defer(task) {
    after(task);
  },
  setSessionCookie,
  createCsrfToken(sessionId) {
    return createSessionCsrfToken(sessionId, loadCsrfKeyring());
  },
});

export const handleAdminBootstrapChallengeRequest = handlers.requestChallenge;
export const handleAdminBootstrapCompletion = handlers.complete;
