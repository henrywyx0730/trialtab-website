import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";

import {
  AuthenticationEmailDeliveryError,
  type createAuthenticationEmailDeliveryService,
} from "./authentication-email-delivery";
import {
  AuthenticationChallengeError,
  type createAuthenticationChallengeLifecycleService,
} from "./authentication-challenge-lifecycle";
import { generateAuthenticationChallengeSelector } from "./authentication-challenge";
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
import { normalizeAuthenticationEmail } from "./user-email";
import type { createSessionLifecycleService } from "./session-lifecycle";
import type { createSessionRequestService } from "./session-request";
import type { SessionMetadata } from "./session-lifecycle";
import type { SessionSecurityConfiguration } from "./session-cookie";
import { SessionSecurityError } from "./session";

export const LOGOUT_ALL_RECENT_AUTHENTICATION_MS = 15 * 60 * 1000;

type ChallengeLifecycle = Pick<
  ReturnType<typeof createAuthenticationChallengeLifecycleService>,
  "consume"
>;
type EmailDelivery = Pick<
  ReturnType<typeof createAuthenticationEmailDeliveryService>,
  "issueForDelivery"
>;
type SessionLifecycle = Pick<
  ReturnType<typeof createSessionLifecycleService>,
  "resolveToken" | "revoke" | "revokeAllForUser"
>;
type SessionRequests = Pick<
  ReturnType<typeof createSessionRequestService>,
  | "resolveAuthenticatedRequest"
  | "issueCsrfTokenForAuthenticatedRequest"
  | "validateAuthenticatedRequestMutation"
>;

type CreatedSession = { token: string; session: SessionMetadata };

type AuthenticationHttpDependencies = {
  database: PrismaClient;
  challenges: ChallengeLifecycle;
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
  clearSessionCookie: (
    configuration: SessionSecurityConfiguration
  ) => Promise<void>;
  createCsrfToken: (sessionId: string) => string;
  createSessionInTransaction: (
    transaction: Prisma.TransactionClient,
    input: { userId: string; now: Date }
  ) => Promise<CreatedSession>;
  revokeSessionInTransaction: (
    transaction: Prisma.TransactionClient,
    input: {
      sessionId: string;
      reason: "SECURITY_ROTATION";
      now: Date;
    }
  ) => Promise<unknown>;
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

function emptyBody(body: Record<string, unknown>) {
  if (Object.keys(body).length !== 0) {
    throw new AuthenticationHttpError("INVALID_REQUEST");
  }
}

function httpErrorResponse(error: unknown) {
  if (error instanceof AuthenticationHttpError) {
    return authenticationJsonResponse(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  return null;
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

function invalidChallengeResponse() {
  return authenticationJsonResponse(
    { error: "INVALID_OR_EXPIRED_CHALLENGE" },
    401
  );
}

function nonPersistedChallengeSelector() {
  // Persisted selectors are exactly 22 characters; this forces the same
  // database-backed invalid-challenge path without risking a real lookup.
  return `${generateAuthenticationChallengeSelector()}_`;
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

function authenticatedMutationErrorResponse(error: unknown) {
  const http = httpErrorResponse(error);
  if (http) return http;
  if (error instanceof SessionSecurityError) {
    const unavailable = error.code === "SESSION_STORE_FAILED";
    return authenticationJsonResponse(
      { error: unavailable ? "AUTHENTICATION_UNAVAILABLE" : "REQUEST_REJECTED" },
      unavailable ? 503 : 403
    );
  }
  return authenticationJsonResponse(
    { error: "AUTHENTICATION_UNAVAILABLE" },
    503
  );
}

export function createAuthenticationHttpHandlers(
  dependencies: AuthenticationHttpDependencies
) {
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
        ["email"],
        { email: 320 }
      );
      const network = dependencies.trustedNetworkKey(request);
      if (!network) {
        return authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        );
      }

      let emailKeyInput = body.email.trim().toLowerCase();
      try {
        emailKeyInput = normalizeAuthenticationEmail(
          body.email
        ).normalizedEmail;
      } catch {
        // Invalid syntax remains part of the generic account-sensitive path.
      }
      const limited = await rateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("CHALLENGE_NETWORK", network),
          authenticationRateLimitKey("CHALLENGE_EMAIL", emailKeyInput),
        ],
        now
      );
      const limitedResponse = rateLimitResponse(limited.kind);
      if (limitedResponse) return limitedResponse;

      let responseSelector: string;
      try {
        const issued = await dependencies.emailDelivery.issueForDelivery({
          purpose: "SIGN_IN",
          email: body.email,
          now,
        });
        responseSelector = issued.challenge.selector;
        try {
          dependencies.defer(async () => {
            await issued.deliver();
          });
        } catch {
          // Scheduling failure is operationally significant but account-sensitive.
          // The durable challenge will be replaced by a later request.
        }
      } catch (error) {
        if (
          error instanceof AuthenticationEmailDeliveryError &&
          error.code !== "CONFIGURATION_ERROR"
        ) {
          return genericChallengeResponse(
            generateAuthenticationChallengeSelector()
          );
        }
        return authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        );
      }
      return genericChallengeResponse(responseSelector);
    } catch (error) {
      return (
        httpErrorResponse(error) ??
        authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        )
      );
    }
  }

  async function verifyChallenge(request: Request) {
    const now = operationNow();
    try {
      const configuration = dependencies.getConfiguration();
      validatePreAuthenticationMutationRequest(
        request,
        configuration.applicationOrigin
      );
      const body = exactStringBody(
        await readBoundedJsonObject(request),
        ["selector", "otp"],
        { selector: 128, otp: 64 }
      );
      const network = dependencies.trustedNetworkKey(request);
      if (!network) {
        return authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        );
      }
      const requestLimit = await rateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey("VERIFY_NETWORK", network),
          authenticationRateLimitKey("VERIFY_SELECTOR", body.selector),
        ],
        now
      );
      const requestLimitResponse = rateLimitResponse(requestLimit.kind);
      if (requestLimitResponse) return requestLimitResponse;

      const pending =
        await dependencies.database.authenticationChallenge.findUnique({
          where: { selector: body.selector },
          select: { userId: true },
        });
      const userLimit = await rateLimit(
        dependencies.limiter,
        [
          authenticationRateLimitKey(
            "VERIFY_USER",
            pending?.userId ?? `unknown:${body.selector}`
          ),
        ],
        now
      );
      if (userLimit.kind === "UNAVAILABLE") {
        return authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        );
      }

      const mustRejectGenerically = userLimit.kind === "DENIED" || !pending;
      const verificationSelector = mustRejectGenerically
        ? nonPersistedChallengeSelector()
        : body.selector;

      let presentedSessionId: string | null = null;
      if (!mustRejectGenerically) {
        try {
          const current =
            await dependencies.sessionRequests.resolveAuthenticatedRequest(
              request,
              now
            );
          presentedSessionId = current.session.id;
        } catch (error) {
          if (!isDeadSessionError(error)) {
            return authenticationJsonResponse(
              { error: "AUTHENTICATION_UNAVAILABLE" },
              503
            );
          }
        }
      }

      let established: CreatedSession;
      try {
        const consumed = await dependencies.challenges.consume({
          selector: verificationSelector,
          otp: body.otp,
          expectedPurpose: "SIGN_IN",
          now,
          onConsumed: async ({ transaction, challenge }) => {
            if (mustRejectGenerically) {
              throw new AuthenticationChallengeError(
                "INVALID_OR_EXPIRED_CHALLENGE"
              );
            }
            if (!challenge.userId) {
              throw new AuthenticationChallengeError("DATA_INTEGRITY_ERROR");
            }
            if (presentedSessionId) {
              await dependencies.revokeSessionInTransaction(transaction, {
                sessionId: presentedSessionId,
                reason: "SECURITY_ROTATION",
                now,
              });
            }
            return dependencies.createSessionInTransaction(transaction, {
              userId: challenge.userId,
              now,
            });
          },
        });
        established = consumed.result;
      } catch (error) {
        if (error instanceof AuthenticationChallengeError) {
          if (
            error.code === "CONFIGURATION_ERROR" ||
            error.code === "DATA_INTEGRITY_ERROR"
          ) {
            return authenticationJsonResponse(
              { error: "AUTHENTICATION_UNAVAILABLE" },
              503
            );
          }
          return invalidChallengeResponse();
        }
        return authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        );
      }

      try {
        const csrfToken = dependencies.createCsrfToken(established.session.id);
        await dependencies.setSessionCookie(
          established.token,
          established.session,
          configuration,
          now
        );
        return authenticationJsonResponse(
          { ok: true, user: { id: established.session.userId }, csrfToken },
          200
        );
      } catch {
        await dependencies.sessions
          .revoke({
            sessionId: established.session.id,
            reason: "SECURITY_ROTATION",
            now,
          })
          .catch(() => undefined);
        return authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        );
      }
    } catch (error) {
      return (
        httpErrorResponse(error) ??
        authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        )
      );
    }
  }

  async function me(request: Request) {
    const now = operationNow();
    try {
      dependencies.getConfiguration();
      const context =
        await dependencies.sessionRequests.issueCsrfTokenForAuthenticatedRequest(
          request,
          now,
          true
        );
      return authenticationJsonResponse(
        {
          authenticated: true,
          user: { id: context.user.id },
          csrfToken: context.csrfToken,
        },
        200
      );
    } catch (error) {
      if (!isDeadSessionError(error)) {
        return authenticationJsonResponse(
          { error: "AUTHENTICATION_UNAVAILABLE" },
          503
        );
      }
      try {
        await dependencies.clearSessionCookie(dependencies.getConfiguration());
      } catch {
        // An unavailable cookie writer must not expose session failure details.
      }
      return authenticationJsonResponse({ authenticated: false }, 401);
    }
  }

  async function logout(request: Request) {
    const now = operationNow();
    try {
      const configuration = dependencies.getConfiguration();
      validatePreAuthenticationMutationRequest(
        request,
        configuration.applicationOrigin
      );
      emptyBody(await readBoundedJsonObject(request));
      let current;
      try {
        current = await dependencies.sessionRequests.resolveAuthenticatedRequest(
          request,
          now
        );
      } catch (error) {
        if (!isDeadSessionError(error)) throw error;
        await dependencies.clearSessionCookie(configuration);
        return authenticationJsonResponse({ ok: true }, 200);
      }
      await dependencies.sessionRequests.validateAuthenticatedRequestMutation(
        request,
        now
      );
      await dependencies.sessions.revoke({
        sessionId: current.session.id,
        reason: "LOGOUT",
        now,
      });
      await dependencies.clearSessionCookie(configuration);
      return authenticationJsonResponse({ ok: true }, 200);
    } catch (error) {
      return authenticatedMutationErrorResponse(error);
    }
  }

  async function logoutAll(request: Request) {
    const now = operationNow();
    try {
      const configuration = dependencies.getConfiguration();
      validatePreAuthenticationMutationRequest(
        request,
        configuration.applicationOrigin
      );
      emptyBody(await readBoundedJsonObject(request));
      const current =
        await dependencies.sessionRequests.validateAuthenticatedRequestMutation(
          request,
          now
        );
      if (
        now.getTime() - current.session.createdAt.getTime() >
        LOGOUT_ALL_RECENT_AUTHENTICATION_MS
      ) {
        return authenticationJsonResponse(
          { error: "REAUTHENTICATION_REQUIRED" },
          401
        );
      }
      await dependencies.sessions.revokeAllForUser({
        userId: current.user.id,
        reason: "LOGOUT_ALL",
        now,
      });
      await dependencies.clearSessionCookie(configuration);
      return authenticationJsonResponse({ ok: true }, 200);
    } catch (error) {
      return authenticatedMutationErrorResponse(error);
    }
  }

  return { requestChallenge, verifyChallenge, me, logout, logoutAll };
}
