import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_IDLE_LIFETIME_MS = 12 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;
export const SESSION_REFRESH_INTERVAL_MS = 15 * 60 * 1000;

export type SessionErrorCode = "INVALID_SESSION" | "ACCOUNT_DISABLED" | "SESSION_EXPIRED" | "SESSION_REVOKED" | "SESSION_STORE_FAILED" | "INVALID_CONFIGURATION" | "INVALID_COOKIE" | "CSRF_REJECTED";

export class SessionSecurityError extends Error {
  constructor(public readonly code: SessionErrorCode) {
    super("Session security operation rejected.");
    this.name = "SessionSecurityError";
  }
}

export function canonicalizeSessionToken(input: string): string {
  if (typeof input !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input)) throw new SessionSecurityError("INVALID_SESSION");
  const bytes = Buffer.from(input, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== input) throw new SessionSecurityError("INVALID_SESSION");
  return input;
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function computeSessionTokenVerifier(token: string): Buffer {
  return createHash("sha256").update("numt.session.v1\0", "ascii")
    .update(Buffer.from(canonicalizeSessionToken(token), "base64url")).digest();
}

export function verifySessionTokenVerifier(token: string, verifier: Uint8Array): boolean {
  try {
    const actual = computeSessionTokenVerifier(token);
    return verifier.length === actual.length && timingSafeEqual(actual, verifier);
  } catch { return false; }
}

export function sessionTime(now: Date): number {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new SessionSecurityError("INVALID_SESSION");
  return now.getTime();
}

export type SessionValidity = {
  id: string;
  revokedAt: Date | null;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
};

export function sessionInvalidReason(session: SessionValidity, user: {status: string}, now: Date): SessionErrorCode | null {
  const time = sessionTime(now);
  if (user.status !== "ACTIVE") return "ACCOUNT_DISABLED";
  if (session.revokedAt !== null) return "SESSION_REVOKED";
  if (!Number.isFinite(session.idleExpiresAt.getTime()) || !Number.isFinite(session.absoluteExpiresAt.getTime()) || time >= session.idleExpiresAt.getTime() || time >= session.absoluteExpiresAt.getTime()) return "SESSION_EXPIRED";
  return null;
}
