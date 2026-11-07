import {
  ActivationClaimError,
  type createActivationClaimService,
} from "./activation-claim";
import {
  generateAuthenticationChallengeSelector,
} from "./authentication-challenge";
import { computeActivationVerifier } from "./activation-credential";
import type { createAuthenticationEmailDeliveryService } from "./authentication-email-delivery";
import { AuthenticationEmailDeliveryError } from "./authentication-email-delivery";
import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
  validatePreAuthenticationMutationRequest,
} from "./authentication-http-security";
import {
  authenticationRateLimitKey,
  type AuthenticationRateLimiter,
  type TrustedNetworkKeyResolver,
} from "./authentication-rate-limit";
import type { SessionSecurityConfiguration } from "./session-cookie";
import type {
  SessionMetadata,
  createSessionLifecycleService,
} from "./session-lifecycle";
import type { createSessionRequestService } from "./session-request";
import { SessionSecurityError } from "./session";
import { normalizeAuthenticationEmail } from "./user-email";

type Claims = ReturnType<typeof createActivationClaimService>;
type EmailDelivery = Pick<
  ReturnType<typeof createAuthenticationEmailDeliveryService>,
  "issueForDelivery"
>;
type Sessions = Pick<ReturnType<typeof createSessionLifecycleService>, "revoke">;
type SessionRequests = Pick<
  ReturnType<typeof createSessionRequestService>,
  "resolveAuthenticatedRequest" | "validateAuthenticatedRequestMutation"
>;

type Dependencies = {
  claims: Claims;
  emailDelivery: EmailDelivery;
  sessions: Sessions;
  sessionRequests: SessionRequests;
  limiter: AuthenticationRateLimiter;
  trustedNetworkKey: TrustedNetworkKeyResolver;
  getConfiguration: () => SessionSecurityConfiguration;
  defer: (task: () => Promise<void>) => void;
  setSessionCookie: (
    token: string,
    session: SessionMetadata,
    configuration: SessionSecurityConfiguration,
    now: Date
  ) => Promise<void>;
  createCsrfToken: (sessionId: string) => string;
  now?: () => Date;
};

function exactStringBody(
  body: Record<string, unknown>,
  keys: readonly string[],
  limits: Readonly<Record<string, number>>
) {
  if (
    Object.keys(body).length !== keys.length ||
    keys.some(
      (key) =>
        typeof body[key] !== "string" ||
        !(body[key] as string).length ||
        (body[key] as string).length > limits[key]
    )
  ) {
    throw new AuthenticationHttpError("INVALID_REQUEST");
  }
  return Object.fromEntries(keys.map((key) => [key, body[key] as string]));
}

function httpErrorResponse(error: unknown) {
  if (!(error instanceof AuthenticationHttpError)) return null;
  return authenticationJsonResponse(
    { error: error.code },
    error.code === "PAYLOAD_TOO_LARGE"
      ? 413
      : error.code === "REQUEST_REJECTED"
        ? 403
        : 400
  );
}

async function checkRateLimit(
  limiter: AuthenticationRateLimiter,
  keys: readonly string[],
  now: Date
) {
  try {
    return await limiter.check({ keys, now });
  } catch {
    return { kind: "UNAVAILABLE" as const };
  }
}

function rateLimitResponse(kind: "ALLOWED" | "DENIED" | "UNAVAILABLE") {
  if (kind === "DENIED") {
    return authenticationJsonResponse({ error: "RATE_LIMITED" }, 429);
  }
  if (kind === "UNAVAILABLE") return unavailableResponse();
  return null;
}

function unavailableResponse() {
  return authenticationJsonResponse({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function genericChallengeResponse(selector: string) {
  return authenticationJsonResponse({ ok: true, selector }, 202);
}

function activationRateLimitValue(activationId: string) {
  try {
    return computeActivationVerifier(activationId).toString("base64url");
  } catch {
    return `invalid:${activationId}`;
  }
}

function invalidActivationResponse() {
  return authenticationJsonResponse(
    { error: "ACTIVATION_INVALID_OR_UNAVAILABLE" },
    401
  );
}

function isDeadSessionError(error: unknown) {
  return (
    error instanceof SessionSecurityError &&
    [
      "INVALID_SESSION",
      "ACCOUNT_DISABLED",
      "SESSION_EXPIRED",
      "SESSION_REVOKED",
      "INVALID_COOKIE",
    ].includes(error.code)
  );
}

function authenticatedRequestError(error: unknown) {
  const http = httpErrorResponse(error);
  if (http) return http;
  if (error instanceof SessionSecurityError) {
    if (error.code === "SESSION_STORE_FAILED") return unavailableResponse();
    if (error.code === "CSRF_REJECTED") {
      return authenticationJsonResponse({ error: "CSRF_INVALID" }, 403);
    }
    return authenticationJsonResponse({ error: "AUTHENTICATION_REQUIRED" }, 401);
  }
  return unavailableResponse();
}

function claimErrorResponse(error: ActivationClaimError) {
  if (
    error.code === "STORE_FAILED" ||
    error.code === "CONFIGURATION_ERROR" ||
    error.code === "CONCURRENT_CLAIM_CONFLICT"
  ) {
    return unavailableResponse();
  }
  if (error.code === "INVALID_OR_EXPIRED_CHALLENGE") {
    return authenticationJsonResponse(
      { error: "INVALID_OR_EXPIRED_CHALLENGE" },
      401
    );
  }
  if (error.code === "ACCOUNT_CONTEXT_CONFLICT") {
    return authenticationJsonResponse({ error: "ACCOUNT_CONTEXT_CONFLICT" }, 409);
  }
  if (error.code === "CLAIM_CONFLICT") {
    return authenticationJsonResponse({ error: "CLAIM_CONFLICT" }, 409);
  }
  return invalidActivationResponse();
}

async function setEstablishedSession(
  dependencies: Dependencies,
  established: { token: string; session: SessionMetadata },
  configuration: SessionSecurityConfiguration,
  now: Date,
  body: Record<string, unknown>
) {
  try {
    const csrfToken = dependencies.createCsrfToken(established.session.id);
    await dependencies.setSessionCookie(
      established.token,
      established.session,
      configuration,
      now
    );
    return authenticationJsonResponse({ ...body, csrfToken }, 200);
  } catch {
    await dependencies.sessions
      .revoke({
        sessionId: established.session.id,
        reason: "SECURITY_ROTATION",
        now,
      })
      .catch(() => undefined);
    return unavailableResponse();
  }
}

export function createActivationHttpHandlers(dependencies: Dependencies) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function guardedBody(
    request: Request,
    keys: readonly string[],
    limits: Readonly<Record<string, number>>
  ) {
    const configuration = dependencies.getConfiguration();
    validatePreAuthenticationMutationRequest(
      request,
      configuration.applicationOrigin
    );
    return {
      configuration,
      body: exactStringBody(await readBoundedJsonObject(request), keys, limits),
    };
  }

  // Only the holder of a real invitation secret learns why it is unavailable;
  // an unknown value stays indistinguishable from any other invalid input.
  async function unavailablePreviewResponse(activationId: string, now: Date) {
    let reason: Awaited<ReturnType<Claims["unavailableReason"]>>;
    try {
      reason = await dependencies.claims.unavailableReason({ activationId, now });
    } catch {
      return unavailableResponse();
    }
    return authenticationJsonResponse(
      reason === "INVALID" ? { available: false } : { available: false, reason },
      200
    );
  }

  async function preview(request: Request) {
    const now = operationNow();
    try {
      const { body } = await guardedBody(request, ["activationId"], {
        activationId: 128,
      });
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailableResponse();
      const limited = await checkRateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("ACTIVATION_PREVIEW_NETWORK", network),
          authenticationRateLimitKey(
            "ACTIVATION_PREVIEW_CREDENTIAL",
            activationRateLimitValue(body.activationId)
          ),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      try {
        const result = await dependencies.claims.preview({
          activationId: body.activationId,
          now,
        });
        if (result.kind === "AVAILABLE") {
          return authenticationJsonResponse(
            { available: true, identity: result.identity },
            200
          );
        }
        return unavailablePreviewResponse(body.activationId, now);
      } catch (error) {
        if (
          error instanceof ActivationClaimError &&
          error.code === "ACTIVATION_INVALID_OR_UNAVAILABLE"
        ) {
          return unavailablePreviewResponse(body.activationId, now);
        }
        return unavailableResponse();
      }
    } catch (error) {
      return httpErrorResponse(error) ?? unavailableResponse();
    }
  }

  async function requestAccountEstablishmentChallenge(request: Request) {
    const now = operationNow();
    try {
      const { body } = await guardedBody(request, ["activationId", "email"], {
        activationId: 128,
        email: 320,
      });
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailableResponse();
      let emailKeyInput = body.email.trim().toLowerCase();
      try {
        emailKeyInput = normalizeAuthenticationEmail(body.email).normalizedEmail;
      } catch {
        // Invalid syntax remains part of the generic account-sensitive path.
      }
      const limited = await checkRateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("ACTIVATION_ESTABLISHMENT_NETWORK", network),
          authenticationRateLimitKey(
            "ACTIVATION_ESTABLISHMENT_CREDENTIAL",
            activationRateLimitValue(body.activationId)
          ),
          authenticationRateLimitKey(
            "ACTIVATION_ESTABLISHMENT_EMAIL",
            emailKeyInput || "invalid-email"
          ),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      const decoySelector = generateAuthenticationChallengeSelector();
      const prepared = await dependencies.claims.prepareAccountEstablishment({
        activationId: body.activationId,
        email: body.email,
        now,
      });
      if (prepared.kind !== "ELIGIBLE") {
        return genericChallengeResponse(decoySelector);
      }

      try {
        const issued = await dependencies.emailDelivery.issueForDelivery({
          purpose: "ACCOUNT_ESTABLISHMENT",
          email: prepared.email,
          now,
        });
        try {
          dependencies.defer(async () => {
            await issued.deliver();
          });
        } catch {
          // The durable challenge remains replaceable by a later request.
        }
        return genericChallengeResponse(issued.challenge.selector);
      } catch (error) {
        if (
          error instanceof AuthenticationEmailDeliveryError &&
          error.code !== "CONFIGURATION_ERROR"
        ) {
          return genericChallengeResponse(decoySelector);
        }
        return unavailableResponse();
      }
    } catch (error) {
      if (error instanceof ActivationClaimError) {
        return error.code === "STORE_FAILED"
          ? unavailableResponse()
          : genericChallengeResponse(generateAuthenticationChallengeSelector());
      }
      return httpErrorResponse(error) ?? unavailableResponse();
    }
  }

  async function completeAccountEstablishment(request: Request) {
    const now = operationNow();
    try {
      const { configuration, body } = await guardedBody(
        request,
        ["activationId", "selector", "otp"],
        { activationId: 128, selector: 128, otp: 64 }
      );
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailableResponse();
      const limited = await checkRateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("ACTIVATION_COMPLETE_NETWORK", network),
          authenticationRateLimitKey(
            "ACTIVATION_COMPLETE_CREDENTIAL",
            activationRateLimitValue(body.activationId)
          ),
          authenticationRateLimitKey(
            "ACTIVATION_COMPLETE_SELECTOR",
            body.selector
          ),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      let presentedSession: { id: string; userId: string } | null = null;
      try {
        const current = await dependencies.sessionRequests.resolveAuthenticatedRequest(
          request,
          now
        );
        presentedSession = { id: current.session.id, userId: current.user.id };
      } catch (error) {
        if (!isDeadSessionError(error)) return unavailableResponse();
      }

      let completed;
      try {
        completed = await dependencies.claims.completeAccountEstablishment({
          activationId: body.activationId,
          challengeSelector: body.selector,
          otp: body.otp,
          presentedSession,
          now,
        });
      } catch (error) {
        if (error instanceof ActivationClaimError) return claimErrorResponse(error);
        return unavailableResponse();
      }
      return setEstablishedSession(
        dependencies,
        completed.session,
        configuration,
        now,
        { ok: true, user: completed.user }
      );
    } catch (error) {
      return httpErrorResponse(error) ?? unavailableResponse();
    }
  }

  async function claimAuthenticated(request: Request) {
    const now = operationNow();
    try {
      const { configuration, body } = await guardedBody(
        request,
        ["activationId"],
        { activationId: 128 }
      );
      let current;
      try {
        current = await dependencies.sessionRequests.validateAuthenticatedRequestMutation(
          request,
          now
        );
      } catch (error) {
        return authenticatedRequestError(error);
      }
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailableResponse();
      const limited = await checkRateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("ACTIVATION_CLAIM_NETWORK", network),
          authenticationRateLimitKey(
            "ACTIVATION_CLAIM_CREDENTIAL",
            activationRateLimitValue(body.activationId)
          ),
          authenticationRateLimitKey("ACTIVATION_CLAIM_USER", current.user.id),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      let claimed;
      try {
        claimed = await dependencies.claims.claimAuthenticated({
          activationId: body.activationId,
          userId: current.user.id,
          sessionId: current.session.id,
          now,
        });
      } catch (error) {
        if (error instanceof ActivationClaimError) return claimErrorResponse(error);
        return unavailableResponse();
      }
      return setEstablishedSession(
        dependencies,
        claimed.session,
        configuration,
        now,
        { ok: true, claim: claimed.claim }
      );
    } catch (error) {
      return authenticatedRequestError(error);
    }
  }

  // One-click Judge acceptance from the invitation page. Same-origin,
  // JSON-only POST with an exact body; an explicit click is required.
  async function acceptInvitation(request: Request) {
    const now = operationNow();
    try {
      const { configuration, body } = await guardedBody(
        request,
        ["activationId"],
        { activationId: 128 }
      );
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailableResponse();
      const limited = await checkRateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("ACTIVATION_ACCEPT_NETWORK", network),
          authenticationRateLimitKey(
            "ACTIVATION_ACCEPT_CREDENTIAL",
            activationRateLimitValue(body.activationId)
          ),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      let presentedSession: { id: string; userId: string } | null = null;
      try {
        const current = await dependencies.sessionRequests.resolveAuthenticatedRequest(
          request,
          now
        );
        presentedSession = { id: current.session.id, userId: current.user.id };
      } catch (error) {
        if (!isDeadSessionError(error)) return unavailableResponse();
      }

      let accepted;
      try {
        accepted = await dependencies.claims.acceptJudgeInvitation({
          activationId: body.activationId,
          presentedSession,
          now,
        });
      } catch (error) {
        if (error instanceof ActivationClaimError) return claimErrorResponse(error);
        return unavailableResponse();
      }
      if (accepted.kind !== "ACTIVATED") {
        return authenticationJsonResponse({ error: accepted.kind }, 409);
      }
      return setEstablishedSession(
        dependencies,
        accepted.session,
        configuration,
        now,
        { ok: true, claim: accepted.claim }
      );
    } catch (error) {
      return httpErrorResponse(error) ?? unavailableResponse();
    }
  }

  return {
    preview,
    requestAccountEstablishmentChallenge,
    completeAccountEstablishment,
    claimAuthenticated,
    acceptInvitation,
  };
}
