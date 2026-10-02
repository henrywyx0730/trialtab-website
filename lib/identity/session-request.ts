import { createSessionCsrfToken, validateAuthenticatedMutationRequest, type CsrfKeyring } from "./csrf";
import { extractSessionTokenFromCookieHeader, type SessionSecurityConfiguration } from "./session-cookie";
import type { createSessionLifecycleService, SessionMetadata } from "./session-lifecycle";
import { SessionSecurityError } from "./session";

type Dependencies = {
  lifecycleService: Pick<ReturnType<typeof createSessionLifecycleService>, "resolveToken">;
  getConfiguration: () => SessionSecurityConfiguration;
  getCsrfKeyring: () => CsrfKeyring;
  renewCookie: (token: string, session: SessionMetadata, configuration: SessionSecurityConfiguration, now: Date) => Promise<void>;
};

// Core stays injectable for disposable-database tests; only the server facade is used by future routes.
export function createSessionRequestService(dependencies: Dependencies) {
  async function resolveAuthenticatedRequest(request: Request, now: Date, refresh = false) {
    const configuration = dependencies.getConfiguration();
    let token: string | null;
    try { token = extractSessionTokenFromCookieHeader(request.headers.get("cookie"), configuration); }
    catch { throw new SessionSecurityError("INVALID_SESSION"); }
    const result = await dependencies.lifecycleService.resolveToken({token, now, refresh});
    if (result.kind !== "VALID") throw new SessionSecurityError(result.reason);
    if (refresh && token) {
      // Renew even when DB refresh is throttled, so a failed cookie write can be retried.
      // Cookie expiry remains bounded by the current database deadlines.
      try { await dependencies.renewCookie(token, result.session, configuration, now); }
      catch { throw new SessionSecurityError("INVALID_COOKIE"); }
    }
    return {configuration, ...result};
  }

  async function issueCsrfTokenForAuthenticatedRequest(
    request: Request,
    now: Date,
    refresh = false
  ) {
    const context = await resolveAuthenticatedRequest(request, now, refresh);
    return {session: context.session, user: context.user, refreshed: context.refreshed, csrfToken: createSessionCsrfToken(context.session.id, dependencies.getCsrfKeyring())};
  }

  async function validateAuthenticatedRequestMutation(request: Request, now: Date) {
    const context = await resolveAuthenticatedRequest(request, now);
    const validation = validateAuthenticatedMutationRequest({request, ...context, csrfKeyring: dependencies.getCsrfKeyring(), now});
    if (validation.kind !== "PROTECTED_MUTATION") throw new SessionSecurityError("CSRF_REJECTED");
    // Rejected/safe requests never prolong sessions. Recheck live state after validation.
    return resolveAuthenticatedRequest(request, now, true);
  }

  return {resolveAuthenticatedRequest, issueCsrfTokenForAuthenticatedRequest, validateAuthenticatedRequestMutation};
}
