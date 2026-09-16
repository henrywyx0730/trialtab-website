import { canonicalizeSessionToken, SessionSecurityError, sessionInvalidReason, sessionTime, type SessionValidity } from "./session";

export type SessionSecurityConfiguration = Readonly<{applicationOrigin: string; cookieName: "__Host-numt_session" | "numt_session"; secure: boolean}>;

export function parseSessionSecurityConfiguration(input: {applicationOrigin?: string; environment: "production" | "development" | "test"}): SessionSecurityConfiguration {
  try {
    if (!input.applicationOrigin || input.applicationOrigin !== input.applicationOrigin.trim()) throw new Error();
    const url = new URL(input.applicationOrigin);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    const secure = url.protocol === "https:";
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!secure && !(url.protocol === "http:" && local && ["development", "test"].includes(input.environment))) throw new Error();
    if (!url.hostname || url.hostname.includes("*")) throw new Error();
    return Object.freeze({applicationOrigin: url.origin, cookieName: secure ? "__Host-numt_session" : "numt_session", secure});
  } catch { throw new SessionSecurityError("INVALID_CONFIGURATION"); }
}

export function sessionCookieOptions(session: SessionValidity, configuration: SessionSecurityConfiguration, now: Date) {
  if (sessionInvalidReason(session, {status: "ACTIVE"}, now)) throw new SessionSecurityError("INVALID_SESSION");
  return {httpOnly: true, secure: configuration.secure, sameSite: "lax" as const, path: "/", expires: new Date(Math.min(sessionTime(session.idleExpiresAt), sessionTime(session.absoluteExpiresAt)))};
}

export function sessionCookieDeletionOptions(configuration: SessionSecurityConfiguration) {
  return {httpOnly: true, secure: configuration.secure, sameSite: "lax" as const, path: "/", expires: new Date(0), maxAge: 0};
}

export function extractSessionTokenFromCookieHeader(header: string | null, configuration: SessionSecurityConfiguration): string | null {
  if (!header) return null;
  const matches: string[] = [];
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    const name = (separator < 0 ? part : part.slice(0, separator)).trim();
    if (name !== configuration.cookieName) continue;
    if (separator < 0) throw new SessionSecurityError("INVALID_COOKIE");
    matches.push(part.slice(separator + 1));
  }
  if (matches.length > 1) throw new SessionSecurityError("INVALID_COOKIE");
  if (!matches.length) return null;
  try { return canonicalizeSessionToken(matches[0]); }
  catch { throw new SessionSecurityError("INVALID_COOKIE"); }
}
