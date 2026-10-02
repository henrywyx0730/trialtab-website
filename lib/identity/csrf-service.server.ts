import "server-only";

import { sessionLifecycleService } from "./session-service.server";
import { loadSessionSecurityConfiguration, setSessionCookie } from "./session-cookie.server";
import { loadCsrfKeyring } from "./csrf-keyring.server";
import { createSessionRequestService } from "./session-request";

const service = createSessionRequestService({
  lifecycleService: sessionLifecycleService,
  getConfiguration: loadSessionSecurityConfiguration,
  getCsrfKeyring: loadCsrfKeyring,
  renewCookie: setSessionCookie,
});

export async function resolveAuthenticatedRequest(request: Request, now = new Date()) {
  return service.resolveAuthenticatedRequest(request, now);
}

// Future authenticated context delivery must be private/no-store and same-origin.
// Keep the issued token in browser memory; reissue on reload, never in URLs/storage.
export async function issueCsrfTokenForAuthenticatedRequest(request: Request, now = new Date(), refresh = false) {
  return service.issueCsrfTokenForAuthenticatedRequest(request, now, refresh);
}

export async function validateAuthenticatedRequestMutation(request: Request, now = new Date()) {
  return service.validateAuthenticatedRequestMutation(request, now);
}
