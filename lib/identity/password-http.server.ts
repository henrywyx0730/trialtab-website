import "server-only";

import { prisma } from "@/lib/prisma.server";
import { loadAuthenticationRateLimitBoundary } from "./authentication-rate-limit.server";
import { createSessionCsrfToken } from "./csrf";
import { loadCsrfKeyring } from "./csrf-keyring.server";
import {
  resolveAuthenticatedRequest,
  validateAuthenticatedRequestMutation,
} from "./csrf-service.server";
import { createPasswordHttpHandlers } from "./password-http";
import { loadSessionSecurityConfiguration, setSessionCookie } from "./session-cookie.server";
import { createSessionInTransaction, revokeSessionInTransaction } from "./session-lifecycle";
import { sessionLifecycleService } from "./session-service.server";

const rateLimitBoundary = loadAuthenticationRateLimitBoundary();
const handlers = createPasswordHttpHandlers({
  database: prisma,
  sessions: sessionLifecycleService,
  sessionRequests: {
    resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation,
  },
  limiter: rateLimitBoundary.limiter,
  trustedNetworkKey: rateLimitBoundary.trustedNetworkKey,
  getConfiguration: loadSessionSecurityConfiguration,
  setSessionCookie,
  createCsrfToken(sessionId) {
    return createSessionCsrfToken(sessionId, loadCsrfKeyring());
  },
  createSessionInTransaction,
  revokeSessionInTransaction,
});

export const handlePasswordSignIn = handlers.signIn;
export const handlePasswordStatus = handlers.status;
export const handlePasswordChange = handlers.setPassword;
