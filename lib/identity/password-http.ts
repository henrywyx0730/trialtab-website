import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";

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
import {
  hashPassword,
  PASSWORD_MAX_LENGTH,
  passwordPolicyProblem,
  PasswordUnavailableError,
  verifyDecoyPassword,
  verifyPassword,
} from "./password";
import { SessionSecurityError } from "./session";
import type { SessionSecurityConfiguration } from "./session-cookie";
import type { createSessionLifecycleService, SessionMetadata } from "./session-lifecycle";
import type { createSessionRequestService } from "./session-request";
import { normalizeAuthenticationEmail } from "./user-email";

// Email/password sign-in and password management. This extends the existing email-code
// authentication; it never replaces it:
//   - A password is an additional credential on an existing User. Nothing here creates a User,
//     a UserEmail, a membership, or a role grant, and no role ever follows from a password.
//   - Sign-in failures are one generic response for unknown emails, accounts without a password,
//     disabled accounts, and wrong passwords, and each pays for one Argon2id verification.
//   - Setting or changing a password needs recent authentication (a session established within
//     PASSWORD_RECENT_AUTHENTICATION_MS, for example by an email code) or the current password.
//     "Forgot password" is therefore: sign in with a single-use email code, then set a new one.
//   - Every password change revokes all of the account's sessions and issues a fresh one to the
//     device that made the change.

export const PASSWORD_RECENT_AUTHENTICATION_MS = 15 * 60 * 1000;
// Bounds Argon2 input before any policy check (characters, so multi-byte input stays small).
const PASSWORD_INPUT_MAX_LENGTH = PASSWORD_MAX_LENGTH * 2;

type SessionLifecycle = Pick<ReturnType<typeof createSessionLifecycleService>, "revoke">;
type SessionRequests = Pick<
  ReturnType<typeof createSessionRequestService>,
  "resolveAuthenticatedRequest" | "validateAuthenticatedRequestMutation"
>;
type CreatedSession = { token: string; session: SessionMetadata };

export type PasswordHttpDependencies = {
  database: PrismaClient;
  sessions: SessionLifecycle;
  sessionRequests: SessionRequests;
  limiter: AuthenticationRateLimiter;
  trustedNetworkKey: TrustedNetworkKeyResolver;
  getConfiguration: () => SessionSecurityConfiguration;
  setSessionCookie: (
    token: string,
    session: SessionMetadata,
    configuration: SessionSecurityConfiguration,
    now: Date
  ) => Promise<void>;
  createCsrfToken: (sessionId: string) => string;
  createSessionInTransaction: (
    transaction: Prisma.TransactionClient,
    input: { userId: string; now: Date }
  ) => Promise<CreatedSession>;
  revokeSessionInTransaction: (
    transaction: Prisma.TransactionClient,
    input: { sessionId: string; reason: "SECURITY_ROTATION"; now: Date }
  ) => Promise<unknown>;
  now?: () => Date;
};

const unavailable = () =>
  authenticationJsonResponse({ error: "AUTHENTICATION_UNAVAILABLE" }, 503);
const invalidCredentials = () =>
  authenticationJsonResponse({ error: "INVALID_CREDENTIALS" }, 401);

function httpErrorResponse(error: unknown) {
  if (!(error instanceof AuthenticationHttpError)) return null;
  return authenticationJsonResponse(
    { error: error.code },
    error.code === "PAYLOAD_TOO_LARGE" ? 413 : error.code === "REQUEST_REJECTED" ? 403 : 400
  );
}

function isDeadSessionError(error: unknown) {
  return (
    error instanceof SessionSecurityError &&
    ["INVALID_SESSION", "ACCOUNT_DISABLED", "SESSION_EXPIRED", "SESSION_REVOKED", "INVALID_COOKIE"].includes(
      error.code
    )
  );
}

function authenticatedErrorResponse(error: unknown) {
  const http = httpErrorResponse(error);
  if (http) return http;
  if (error instanceof SessionSecurityError) {
    if (error.code === "SESSION_STORE_FAILED") return unavailable();
    return isDeadSessionError(error)
      ? authenticationJsonResponse({ error: "AUTHENTICATION_REQUIRED" }, 401)
      : authenticationJsonResponse({ error: "REQUEST_REJECTED" }, 403);
  }
  return unavailable();
}

function stringField(body: Record<string, unknown>, key: string, maximum: number) {
  const value = body[key];
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new AuthenticationHttpError("INVALID_REQUEST");
  }
  return value;
}

function exactKeys(body: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) {
  const keys = Object.keys(body);
  if (
    required.some((key) => !keys.includes(key)) ||
    keys.some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    throw new AuthenticationHttpError("INVALID_REQUEST");
  }
}

async function rateLimit(limiter: AuthenticationRateLimiter, keys: readonly string[], now: Date) {
  try {
    return (await limiter.check({ keys, now })).kind;
  } catch {
    return "UNAVAILABLE" as const;
  }
}

function limitedResponse(kind: "ALLOWED" | "DENIED" | "UNAVAILABLE") {
  if (kind === "DENIED") return authenticationJsonResponse({ error: "RATE_LIMITED" }, 429);
  if (kind === "UNAVAILABLE") return unavailable();
  return null;
}

export function createPasswordHttpHandlers(dependencies: PasswordHttpDependencies) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function issueSession(
    configuration: SessionSecurityConfiguration,
    established: CreatedSession,
    now: Date
  ) {
    try {
      const csrfToken = dependencies.createCsrfToken(established.session.id);
      await dependencies.setSessionCookie(established.token, established.session, configuration, now);
      return authenticationJsonResponse(
        { ok: true, user: { id: established.session.userId }, csrfToken },
        200
      );
    } catch {
      await dependencies.sessions
        .revoke({ sessionId: established.session.id, reason: "SECURITY_ROTATION", now })
        .catch(() => undefined);
      return unavailable();
    }
  }

  // POST /api/auth/password/sign-in  { email, password }
  async function signIn(request: Request) {
    const now = operationNow();
    try {
      const configuration = dependencies.getConfiguration();
      validatePreAuthenticationMutationRequest(request, configuration.applicationOrigin);
      const body = await readBoundedJsonObject(request);
      exactKeys(body, ["email", "password"]);
      const email = stringField(body, "email", 320);
      const password = stringField(body, "password", PASSWORD_INPUT_MAX_LENGTH);
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailable();

      let normalizedEmail: string | null = null;
      try {
        normalizedEmail = normalizeAuthenticationEmail(email).normalizedEmail;
      } catch {
        // Invalid syntax follows the same generic path as an unknown email.
      }
      const emailKey = normalizedEmail ?? email.trim().toLowerCase();
      const requestLimit = limitedResponse(
        await rateLimit(
          dependencies.limiter,
          [
            authenticationRateLimitKey("PASSWORD_SIGN_IN_NETWORK", network),
            authenticationRateLimitKey("PASSWORD_SIGN_IN_EMAIL", emailKey),
          ],
          now
        )
      );
      if (requestLimit) return requestLimit;

      const account = normalizedEmail
        ? await dependencies.database.userEmail.findUnique({
            where: { normalizedEmail },
            select: {
              userId: true,
              user: { select: { status: true, password: { select: { passwordHash: true } } } },
            },
          })
        : null;
      const userLimit = limitedResponse(
        await rateLimit(
          dependencies.limiter,
          [authenticationRateLimitKey("PASSWORD_SIGN_IN_USER", account?.userId ?? `unknown:${emailKey}`)],
          now
        )
      );
      if (userLimit) return userLimit;

      const passwordHash =
        account?.user.status === "ACTIVE" ? (account.user.password?.passwordHash ?? null) : null;
      const verified = passwordHash
        ? await verifyPassword(password, passwordHash)
        : await verifyDecoyPassword(password);
      if (!verified || !account) return invalidCredentials();

      let presentedSessionId: string | null = null;
      try {
        presentedSessionId = (await dependencies.sessionRequests.resolveAuthenticatedRequest(request, now))
          .session.id;
      } catch (error) {
        if (!isDeadSessionError(error)) return unavailable();
      }

      let established: CreatedSession;
      try {
        established = await dependencies.database.$transaction(async (transaction) => {
          if (presentedSessionId) {
            await dependencies.revokeSessionInTransaction(transaction, {
              sessionId: presentedSessionId,
              reason: "SECURITY_ROTATION",
              now,
            });
          }
          return dependencies.createSessionInTransaction(transaction, { userId: account.userId, now });
        });
      } catch (error) {
        // Disabled between verification and session creation: still the generic answer.
        if (error instanceof SessionSecurityError && error.code === "ACCOUNT_DISABLED") {
          return invalidCredentials();
        }
        return unavailable();
      }
      return issueSession(configuration, established, now);
    } catch (error) {
      if (error instanceof PasswordUnavailableError) return unavailable();
      return httpErrorResponse(error) ?? unavailable();
    }
  }

  // GET /api/auth/password  -> the signed-in account's own password state.
  async function status(request: Request) {
    const now = operationNow();
    try {
      dependencies.getConfiguration();
      const current = await dependencies.sessionRequests.resolveAuthenticatedRequest(request, now);
      const user = await dependencies.database.user.findUnique({
        where: { id: current.user.id },
        select: {
          password: { select: { updatedAt: true } },
          emails: {
            select: { displayEmail: true, isPrimary: true },
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
            take: 1,
          },
        },
      });
      if (!user) return authenticationJsonResponse({ error: "AUTHENTICATION_REQUIRED" }, 401);
      return authenticationJsonResponse(
        {
          hasPassword: Boolean(user.password),
          recentAuthentication:
            now.getTime() - current.session.createdAt.getTime() <= PASSWORD_RECENT_AUTHENTICATION_MS,
          email: user.emails[0]?.displayEmail ?? null,
        },
        200
      );
    } catch (error) {
      return authenticatedErrorResponse(error);
    }
  }

  // POST /api/auth/password  { newPassword, currentPassword? }  (authenticated, CSRF-protected)
  async function setPassword(request: Request) {
    const now = operationNow();
    try {
      const configuration = dependencies.getConfiguration();
      validatePreAuthenticationMutationRequest(request, configuration.applicationOrigin);
      const current = await dependencies.sessionRequests.validateAuthenticatedRequestMutation(request, now);
      const body = await readBoundedJsonObject(request);
      exactKeys(body, ["newPassword"], ["currentPassword"]);
      const newPassword = stringField(body, "newPassword", PASSWORD_INPUT_MAX_LENGTH);
      const currentPassword =
        body.currentPassword === undefined
          ? null
          : stringField(body, "currentPassword", PASSWORD_INPUT_MAX_LENGTH);
      const network = dependencies.trustedNetworkKey(request);
      if (!network) return unavailable();
      const limit = limitedResponse(
        await rateLimit(
          dependencies.limiter,
          [
            authenticationRateLimitKey("PASSWORD_CHANGE_NETWORK", network),
            authenticationRateLimitKey("PASSWORD_CHANGE_USER", current.user.id),
          ],
          now
        )
      );
      if (limit) return limit;

      const user = await dependencies.database.user.findUnique({
        where: { id: current.user.id },
        select: {
          password: { select: { passwordHash: true } },
          emails: { select: { normalizedEmail: true } },
        },
      });
      if (!user) return authenticationJsonResponse({ error: "AUTHENTICATION_REQUIRED" }, 401);

      const recent =
        now.getTime() - current.session.createdAt.getTime() <= PASSWORD_RECENT_AUTHENTICATION_MS;
      if (user.password && currentPassword !== null) {
        if (!(await verifyPassword(currentPassword, user.password.passwordHash))) {
          return authenticationJsonResponse({ error: "INVALID_CURRENT_PASSWORD" }, 401);
        }
      } else if (!recent) {
        return authenticationJsonResponse({ error: "REAUTHENTICATION_REQUIRED" }, 401);
      }

      const problem = passwordPolicyProblem(
        newPassword,
        user.emails.map(({ normalizedEmail }) => normalizedEmail)
      );
      if (problem) return authenticationJsonResponse({ error: "PASSWORD_REJECTED", reason: problem }, 400);
      const passwordHash = await hashPassword(newPassword);

      let established: CreatedSession;
      try {
        established = await dependencies.database.$transaction(async (transaction) => {
          await transaction.userPassword.upsert({
            where: { userId: current.user.id },
            create: { userId: current.user.id, passwordHash },
            update: { passwordHash },
          });
          // Sign out every device, including this one, then give this device a fresh session.
          const sessions = await transaction.session.findMany({
            where: { userId: current.user.id, revokedAt: null },
            select: { id: true, createdAt: true },
          });
          for (const session of sessions) {
            await transaction.session.updateMany({
              where: { id: session.id, revokedAt: null },
              data: {
                revokedAt: new Date(Math.max(now.getTime(), session.createdAt.getTime())),
                revokeReason: "SECURITY_ROTATION",
              },
            });
          }
          return dependencies.createSessionInTransaction(transaction, { userId: current.user.id, now });
        });
      } catch (error) {
        if (error instanceof SessionSecurityError && error.code === "ACCOUNT_DISABLED") {
          return authenticationJsonResponse({ error: "AUTHENTICATION_REQUIRED" }, 401);
        }
        return unavailable();
      }
      return issueSession(configuration, established, now);
    } catch (error) {
      if (error instanceof PasswordUnavailableError) return unavailable();
      return authenticatedErrorResponse(error);
    }
  }

  return { signIn, status, setPassword };
}
