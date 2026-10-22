import "server-only";

import { after } from "next/server";

import { prisma } from "@/lib/prisma.server";
import { authenticationChallengeLifecycleService } from "./authentication-challenge-service.server";
import { createConfiguredAuthenticationEmailDeliveryService } from "./authentication-email-delivery-service.server";
import { createAuthenticationHttpHandlers } from "./authentication-http";
import { loadAuthenticationRateLimitBoundary } from "./authentication-rate-limit.server";
import { createSessionCsrfToken } from "./csrf";
import { loadCsrfKeyring } from "./csrf-keyring.server";
import {
  issueCsrfTokenForAuthenticatedRequest,
  resolveAuthenticatedRequest,
  validateAuthenticatedRequestMutation,
} from "./csrf-service.server";
import {
  clearSessionCookie,
  loadSessionSecurityConfiguration,
  setSessionCookie,
} from "./session-cookie.server";
import {
  createSessionInTransaction,
  revokeSessionInTransaction,
} from "./session-lifecycle";
import { sessionLifecycleService } from "./session-service.server";

const rateLimitBoundary = loadAuthenticationRateLimitBoundary();
const handlers = createAuthenticationHttpHandlers({
  database: prisma,
  challenges: authenticationChallengeLifecycleService,
  emailDelivery: createConfiguredAuthenticationEmailDeliveryService(),
  sessions: sessionLifecycleService,
  sessionRequests: {
    resolveAuthenticatedRequest,
    issueCsrfTokenForAuthenticatedRequest,
    validateAuthenticatedRequestMutation,
  },
  limiter: rateLimitBoundary.limiter,
  trustedNetworkKey: rateLimitBoundary.trustedNetworkKey,
  getConfiguration: loadSessionSecurityConfiguration,
  defer(task) {
    after(task);
  },
  setSessionCookie,
  clearSessionCookie,
  createCsrfToken(sessionId) {
    return createSessionCsrfToken(sessionId, loadCsrfKeyring());
  },
  createSessionInTransaction,
  revokeSessionInTransaction,
});

export const handleAuthenticationChallengeRequest = handlers.requestChallenge;
export const handleAuthenticationChallengeVerification =
  handlers.verifyChallenge;
export const handleAuthenticationContextRequest = handlers.me;
export const handleAuthenticationLogout = handlers.logout;
export const handleAuthenticationLogoutAll = handlers.logoutAll;
