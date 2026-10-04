import { createHash, randomBytes } from "node:crypto";

export const ADMIN_BOOTSTRAP_SELECTOR_BYTE_LENGTH = 32;
export const ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS = 30 * 60 * 1000;

const SELECTOR_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SELECTOR_VERIFIER_DOMAIN = Buffer.from(
  "numt.admin-bootstrap.v1\0",
  "ascii"
);

export class InvalidAdminBootstrapSelectorError extends Error {
  constructor() {
    super("Invalid administrator bootstrap selector.");
    this.name = "InvalidAdminBootstrapSelectorError";
  }
}

function invalidSelector(): never {
  throw new InvalidAdminBootstrapSelectorError();
}

export function canonicalizeAdminBootstrapSelector(input: string) {
  if (typeof input !== "string" || !SELECTOR_PATTERN.test(input)) {
    invalidSelector();
  }
  const bytes = Buffer.from(input, "base64url");
  if (
    bytes.byteLength !== ADMIN_BOOTSTRAP_SELECTOR_BYTE_LENGTH ||
    bytes.toString("base64url") !== input
  ) {
    invalidSelector();
  }
  return input;
}

export function generateAdminBootstrapSelector() {
  return randomBytes(ADMIN_BOOTSTRAP_SELECTOR_BYTE_LENGTH).toString(
    "base64url"
  );
}

export function computeAdminBootstrapSelectorVerifier(selector: string) {
  const canonical = canonicalizeAdminBootstrapSelector(selector);
  return createHash("sha256")
    .update(SELECTOR_VERIFIER_DOMAIN)
    .update(Buffer.from(canonical, "base64url"))
    .digest();
}
