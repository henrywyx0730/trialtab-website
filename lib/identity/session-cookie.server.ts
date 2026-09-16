import "server-only";

import { cookies } from "next/headers";
import { canonicalizeSessionToken, type SessionValidity } from "./session";
import { parseSessionSecurityConfiguration, sessionCookieDeletionOptions, sessionCookieOptions, type SessionSecurityConfiguration } from "./session-cookie";

export function loadSessionSecurityConfiguration(environment: NodeJS.ProcessEnv = process.env) {
  return parseSessionSecurityConfiguration({applicationOrigin: environment.NUMT_PUBLIC_APP_ORIGIN, environment: environment.NODE_ENV === "development" ? "development" : environment.NODE_ENV === "test" ? "test" : "production"});
}

// Invoke only from future Route Handlers/Server Actions, never during component rendering.
export async function setSessionCookie(token: string, session: SessionValidity, configuration: SessionSecurityConfiguration = loadSessionSecurityConfiguration(), now = new Date()) {
  const value = canonicalizeSessionToken(token);
  const options = sessionCookieOptions(session, configuration, now);
  (await cookies()).set(configuration.cookieName, value, options);
}

export async function clearSessionCookie(configuration: SessionSecurityConfiguration = loadSessionSecurityConfiguration()) {
  (await cookies()).set(configuration.cookieName, "", sessionCookieDeletionOptions(configuration));
}
