import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SessionSecurityError, sessionInvalidReason, type SessionValidity } from "./session";
import type { SessionSecurityConfiguration } from "./session-cookie";

export type CsrfKeyring = Readonly<{activeKeyVersion: string; keys: ReadonlyMap<string, Buffer>}>;
const versionPattern = /^[A-Za-z0-9_-]{1,32}$/;

export function parseCsrfKeyring(input: {encodedKeys?: string; activeKeyVersion?: string}): CsrfKeyring {
  try {
    if (!input.encodedKeys || !input.activeKeyVersion || !versionPattern.test(input.activeKeyVersion)) throw new Error();
    const keys = new Map<string, Buffer>();
    for (const entry of input.encodedKeys.split(",")) {
      const parts = entry.trim().split(":");
      const [version, encoded] = parts;
      if (parts.length !== 2 || !versionPattern.test(version) || keys.has(version) || !encoded) throw new Error();
      const key = Buffer.from(encoded, "base64");
      if (key.length !== 32 || key.toString("base64") !== encoded) throw new Error();
      keys.set(version, key);
    }
    if (!keys.has(input.activeKeyVersion)) throw new Error();
    return {activeKeyVersion: input.activeKeyVersion, keys};
  } catch { throw new SessionSecurityError("INVALID_CONFIGURATION"); }
}

function mac(sessionId: string, version: string, nonce: string, key: Buffer) {
  // JSON tuple supplies unambiguous boundaries even for future session-ID formats.
  return createHmac("sha256", key).update("numt.csrf.v1\0", "ascii").update(JSON.stringify([version, sessionId, nonce])).digest();
}

export function createSessionCsrfToken(sessionId: string, keyring: CsrfKeyring): string {
  const key = keyring.keys.get(keyring.activeKeyVersion);
  if (!sessionId || !key || key.length !== 32 || !versionPattern.test(keyring.activeKeyVersion)) throw new SessionSecurityError("INVALID_CONFIGURATION");
  const nonce = randomBytes(32).toString("base64url");
  return `${keyring.activeKeyVersion}.${nonce}.${mac(sessionId, keyring.activeKeyVersion, nonce, key).toString("base64url")}`;
}

export function verifySessionCsrfToken(token: string, sessionId: string, keyring: CsrfKeyring): boolean {
  try {
    if (!sessionId || typeof token !== "string" || token.length > 120) return false;
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const [version, nonce, supplied] = parts;
    const key = keyring.keys.get(version);
    if (!key || !versionPattern.test(version)) return false;
    for (const value of [nonce, supplied]) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(value) || Buffer.from(value, "base64url").toString("base64url") !== value) return false;
    }
    return timingSafeEqual(Buffer.from(supplied, "base64url"), mac(sessionId, version, nonce, key));
  } catch { return false; }
}

export function validateAuthenticatedMutationRequest(input: {
  request: Request; configuration: SessionSecurityConfiguration; session: SessionValidity;
  user: {status: string}; csrfKeyring: CsrfKeyring; now: Date;
}): {kind: "SAFE_METHOD" | "PROTECTED_MUTATION"} {
  const {request} = input;
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return {kind: "SAFE_METHOD"};
  const reject = () => { throw new SessionSecurityError("CSRF_REJECTED"); };
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) reject();
  if (sessionInvalidReason(input.session, input.user, input.now)) reject();
  // Compare the canonical origin itself, not hostname suffixes or request Host headers.
  if (request.headers.get("origin") !== input.configuration.applicationOrigin) reject();
  // Fetch Metadata is defense in depth: any value other than same-origin is rejected, but an
  // absent header (Safari before 16.4) is accepted because the exact Origin, JSON content
  // type, and session-bound CSRF token below still protect the request.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") reject();
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.split(";", 1)[0].trim().toLowerCase() !== "application/json") reject();
  if (!verifySessionCsrfToken(request.headers.get("x-numt-csrf") ?? "", input.session.id, input.csrfKeyring)) reject();
  return {kind: "PROTECTED_MUTATION"};
}
