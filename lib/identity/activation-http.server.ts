import "server-only";

import { after } from "next/server";

import { prisma } from "@/lib/prisma.server";
import { createActivationClaimService } from "./activation-claim";
import { createActivationHttpHandlers } from "./activation-http";
import { authenticationChallengeLifecycleService } from "./authentication-challenge-service.server";
import { createConfiguredAuthenticationEmailDeliveryService } from "./authentication-email-delivery-service.server";
import { loadAuthenticationRateLimitBoundary } from "./authentication-rate-limit.server";
import { createSessionCsrfToken } from "./csrf";
import { loadCsrfKeyring } from "./csrf-keyring.server";
import {
  resolveAuthenticatedRequest,
  validateAuthenticatedRequestMutation,
} from "./csrf-service.server";
import {
  loadSessionSecurityConfiguration,
  setSessionCookie,
} from "./session-cookie.server";
import {
  createSessionInTransaction,
  revokeSessionInTransaction,
} from "./session-lifecycle";
import { sessionLifecycleService } from "./session-service.server";

const claims = createActivationClaimService({
  database: prisma,
  challenges: authenticationChallengeLifecycleService,
  createSessionInTransaction,
  revokeSessionInTransaction,
});
const rateLimitBoundary = loadAuthenticationRateLimitBoundary();
const handlers = createActivationHttpHandlers({
  claims,
  emailDelivery: createConfiguredAuthenticationEmailDeliveryService(),
  sessions: sessionLifecycleService,
  sessionRequests: {
    resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation,
  },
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

export const handleActivationPreview = handlers.preview;
export const handleAccountEstablishmentChallengeRequest =
  handlers.requestAccountEstablishmentChallenge;
export const handleAccountEstablishmentCompletion =
  handlers.completeAccountEstablishment;
export const handleAuthenticatedActivationClaim = handlers.claimAuthenticated;
export const handleJudgeInvitationAcceptance = handlers.acceptInvitation;
