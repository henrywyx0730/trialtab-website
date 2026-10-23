import type { createAuthenticationEmailDeliveryService } from "./authentication-email-delivery";
import { AuthenticationEmailDeliveryError } from "./authentication-email-delivery";
import {
  AdminBootstrapError,
  type createAdminBootstrapCompletionService,
  type createAdminBootstrapGrantService,
} from "./admin-bootstrap-lifecycle";
import {
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
  validatePreAuthenticationMutationRequest,
} from "./authentication-http-security";
import { generateAuthenticationChallengeSelector } from "./authentication-challenge";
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

type GrantService = ReturnType<typeof createAdminBootstrapGrantService>;
type CompletionService = ReturnType<typeof createAdminBootstrapCompletionService>;
type EmailDelivery = Pick<
  ReturnType<typeof createAuthenticationEmailDeliveryService>,
  "issueForDelivery"
>;
type SessionLifecycle = Pick<
  ReturnType<typeof createSessionLifecycleService>,
  "revoke"
>;
type SessionRequests = Pick<
  ReturnType<typeof createSessionRequestService>,
  "resolveAuthenticatedRequest"
>;

type Dependencies = {
  grants: GrantService;
  completion: CompletionService;
  emailDelivery: EmailDelivery;
  sessions: SessionLifecycle;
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

async function rateLimit(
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
  if (kind === "UNAVAILABLE") {
    return authenticationJsonResponse(
      { error: "AUTHENTICATION_UNAVAILABLE" },
      503
    );
  }
  return null;
}

function genericChallengeResponse(selector: string) {
  return authenticationJsonResponse({ ok: true, selector }, 202);
}

function invalidBootstrapResponse() {
  return authenticationJsonResponse(
    { error: "INVALID_OR_EXPIRED_BOOTSTRAP" },
    401
  );
}

function unavailableResponse() {
  return authenticationJsonResponse(
    { error: "AUTHENTICATION_UNAVAILABLE" },
    503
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

export function createAdminBootstrapHttpHandlers(dependencies: Dependencies) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function requestChallenge(request: Request) {
    const now = operationNow();
    try {
      const configuration = dependencies.getConfiguration();
      validatePreAuthenticationMutationRequest(
        request,
        configuration.applicationOrigin
      );
      const body = exactStringBody(
        await readBoundedJsonObject(request),
        ["grant"],
        { grant: 128 }
      );
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailableResponse();
      const limited = await rateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey(
            "BOOTSTRAP_CHALLENGE_NETWORK",
            network
          ),
          authenticationRateLimitKey("BOOTSTRAP_GRANT", body.grant),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      const decoySelector = generateAuthenticationChallengeSelector();

      let resolved;
      try {
        resolved = await dependencies.grants.resolveForChallenge({
          selector: body.grant,
          now,
        });
      } catch (error) {
        if (error instanceof AdminBootstrapError) return unavailableResponse();
        return unavailableResponse();
      }
      if (resolved.kind !== "ELIGIBLE") {
        return genericChallengeResponse(decoySelector);
      }

      let responseSelector: string;
      try {
        const issued = await dependencies.emailDelivery.issueForDelivery({
          purpose: "ADMIN_BOOTSTRAP",
          email: resolved.grant.normalizedEmail,
          now,
        });
        responseSelector = issued.challenge.selector;
        try {
          dependencies.defer(async () => {
            await issued.deliver();
          });
        } catch {
          // The durable challenge remains replaceable by a later request.
        }
      } catch (error) {
        if (
          error instanceof AuthenticationEmailDeliveryError &&
          error.code !== "CONFIGURATION_ERROR"
        ) {
          return genericChallengeResponse(decoySelector);
        }
        return unavailableResponse();
      }
      return genericChallengeResponse(responseSelector);
    } catch (error) {
      return httpErrorResponse(error) ?? unavailableResponse();
    }
  }

  async function complete(request: Request) {
    const now = operationNow();
    try {
      const configuration = dependencies.getConfiguration();
      validatePreAuthenticationMutationRequest(
        request,
        configuration.applicationOrigin
      );
      const body = exactStringBody(
        await readBoundedJsonObject(request),
        ["grant", "selector", "otp"],
        { grant: 128, selector: 128, otp: 64 }
      );
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailableResponse();
      const limited = await rateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("BOOTSTRAP_COMPLETE_NETWORK", network),
          authenticationRateLimitKey("BOOTSTRAP_COMPLETE_GRANT", body.grant),
          authenticationRateLimitKey(
            "BOOTSTRAP_COMPLETE_SELECTOR",
            body.selector
          ),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      let presentedSession: { id: string; userId: string } | null = null;
      try {
        const current =
          await dependencies.sessionRequests.resolveAuthenticatedRequest(
            request,
            now
          );
        presentedSession = {
          id: current.session.id,
          userId: current.user.id,
        };
      } catch (error) {
        if (!isDeadSessionError(error)) return unavailableResponse();
      }

      let established;
      try {
        established = await dependencies.completion.complete({
          grantSelector: body.grant,
          challengeSelector: body.selector,
          otp: body.otp,
          presentedSession,
          now,
        });
      } catch (error) {
        if (error instanceof AdminBootstrapError) {
          if (
            error.code === "STORE_FAILED" ||
            error.code === "CONFIGURATION_ERROR" ||
            error.code === "CONCURRENT_BOOTSTRAP_CONFLICT"
          ) {
            return unavailableResponse();
          }
          return invalidBootstrapResponse();
        }
        return unavailableResponse();
      }

      try {
        const csrfToken = dependencies.createCsrfToken(
          established.session.session.id
        );
        await dependencies.setSessionCookie(
          established.session.token,
          established.session.session,
          configuration,
          now
        );
        return authenticationJsonResponse(
          { ok: true, user: established.user, csrfToken },
          200
        );
      } catch {
        await dependencies.sessions
          .revoke({
            sessionId: established.session.session.id,
            reason: "SECURITY_ROTATION",
            now,
          })
          .catch(() => undefined);
        return unavailableResponse();
      }
    } catch (error) {
      return httpErrorResponse(error) ?? unavailableResponse();
    }
  }

  return { requestChallenge, complete };
}
