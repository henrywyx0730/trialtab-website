import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

export const AUTHENTICATION_OTP_ALPHABET =
  "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const AUTHENTICATION_OTP_LENGTH = 8;
export const AUTHENTICATION_OTP_LIFETIME_MS = 10 * 60 * 1000;
export const AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS = 5;

const OTP_GROUP_LENGTH = 4;
const SELECTOR_BYTE_LENGTH = 16;
const SELECTOR_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const HMAC_KEY_LENGTH = 32;
const HMAC_DOMAIN = Buffer.from("numt.auth.otp.v1\0", "ascii");

export type AuthenticationChallengePurpose =
  | "SIGN_IN"
  | "ACCOUNT_ESTABLISHMENT"
  | "ADMIN_BOOTSTRAP";

export type AuthenticationOtpKeyring = {
  activeKeyVersion: string;
  keys: ReadonlyMap<string, Buffer>;
};

export type AuthenticationOtpVerifierInput = {
  selector: string;
  purpose: AuthenticationChallengePurpose;
  normalizedEmail: string;
  otp: string;
};

type KeyringConfiguration = {
  activeKeyVersion: string | undefined;
  encodedKeys: string | undefined;
};

export class InvalidAuthenticationOtpError extends Error {
  constructor() {
    super("Invalid authentication code.");
    this.name = "InvalidAuthenticationOtpError";
  }
}

function invalidOtp(): never {
  throw new InvalidAuthenticationOtpError();
}

export function canonicalizeAuthenticationOtp(input: string) {
  if (typeof input !== "string") invalidOtp();

  const trimmed = input.replace(/^[\t ]+|[\t ]+$/g, "");
  const compact =
    trimmed.length === AUTHENTICATION_OTP_LENGTH
      ? trimmed
      : trimmed.length === AUTHENTICATION_OTP_LENGTH + 1 &&
          trimmed[OTP_GROUP_LENGTH] === "-"
        ? `${trimmed.slice(0, OTP_GROUP_LENGTH)}${trimmed.slice(OTP_GROUP_LENGTH + 1)}`
        : invalidOtp();
  if (!/^[\x00-\x7F]+$/.test(compact)) invalidOtp();
  const canonical = compact.toUpperCase();
  const pattern = new RegExp(
    `^[${AUTHENTICATION_OTP_ALPHABET}]{${AUTHENTICATION_OTP_LENGTH}}$`
  );
  if (!pattern.test(canonical)) invalidOtp();

  return canonical;
}

export function formatAuthenticationOtp(input: string) {
  const canonical = canonicalizeAuthenticationOtp(input);
  return `${canonical.slice(0, OTP_GROUP_LENGTH)}-${canonical.slice(OTP_GROUP_LENGTH)}`;
}

export function generateAuthenticationOtp() {
  let canonical = "";
  for (let index = 0; index < AUTHENTICATION_OTP_LENGTH; index += 1) {
    canonical +=
      AUTHENTICATION_OTP_ALPHABET[
        randomInt(AUTHENTICATION_OTP_ALPHABET.length)
      ];
  }
  return formatAuthenticationOtp(canonical);
}

export function generateAuthenticationChallengeSelector() {
  return randomBytes(SELECTOR_BYTE_LENGTH).toString("base64url");
}

function verifierContextField(value: string, encoding: BufferEncoding) {
  const bytes = Buffer.from(value, encoding);
  const length = Buffer.allocUnsafe(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function validateVerifierInput(input: AuthenticationOtpVerifierInput) {
  if (
    !SELECTOR_PATTERN.test(input.selector) ||
    !["SIGN_IN", "ACCOUNT_ESTABLISHMENT", "ADMIN_BOOTSTRAP"].includes(
      input.purpose
    ) ||
    !input.normalizedEmail ||
    input.normalizedEmail !== input.normalizedEmail.toLowerCase()
  ) {
    throw new Error("Authentication OTP verifier context is invalid");
  }
}

export function computeAuthenticationOtpVerifier(
  input: AuthenticationOtpVerifierInput,
  key: Uint8Array
) {
  validateVerifierInput(input);
  const keyBuffer = Buffer.from(key);
  if (keyBuffer.length !== HMAC_KEY_LENGTH) {
    throw new Error("Authentication OTP verifier key must be exactly 32 bytes");
  }
  const canonicalOtp = canonicalizeAuthenticationOtp(input.otp);

  return createHmac("sha256", keyBuffer)
    .update(HMAC_DOMAIN)
    .update(verifierContextField(input.selector, "ascii"))
    .update(verifierContextField(input.purpose, "ascii"))
    .update(verifierContextField(input.normalizedEmail, "utf8"))
    .update(verifierContextField(canonicalOtp, "ascii"))
    .digest();
}

export function verifyAuthenticationOtpVerifier(
  input: AuthenticationOtpVerifierInput,
  expectedVerifier: Uint8Array,
  key: Uint8Array
) {
  const expected = Buffer.from(expectedVerifier);
  if (expected.length !== 32) return false;
  const actual = computeAuthenticationOtpVerifier(input, key);
  return timingSafeEqual(expected, actual);
}

function decodeHmacKey(encodedKey: string) {
  if (!BASE64_PATTERN.test(encodedKey)) {
    throw new Error("Authentication OTP key must be canonical base64");
  }
  const key = Buffer.from(encodedKey, "base64");
  if (key.toString("base64") !== encodedKey) {
    throw new Error("Authentication OTP key must be canonical base64");
  }
  if (key.length !== HMAC_KEY_LENGTH) {
    throw new Error("Authentication OTP key must decode to exactly 32 bytes");
  }
  return key;
}

export function parseAuthenticationOtpKeyring(
  configuration: KeyringConfiguration
): AuthenticationOtpKeyring {
  const activeKeyVersion = configuration.activeKeyVersion?.trim();
  const encodedKeys = configuration.encodedKeys?.trim();

  if (!activeKeyVersion || !KEY_VERSION_PATTERN.test(activeKeyVersion)) {
    throw new Error("A valid authentication OTP active key version is required");
  }
  if (!encodedKeys) {
    throw new Error("Authentication OTP keyring is required");
  }

  const keys = new Map<string, Buffer>();
  for (const rawEntry of encodedKeys.split(",")) {
    const entry = rawEntry.trim();
    const separatorIndex = entry.indexOf(":");
    if (
      separatorIndex <= 0 ||
      separatorIndex !== entry.lastIndexOf(":")
    ) {
      throw new Error("Authentication OTP keyring entry is malformed");
    }

    const version = entry.slice(0, separatorIndex).trim();
    const encodedKey = entry.slice(separatorIndex + 1).trim();
    if (!KEY_VERSION_PATTERN.test(version)) {
      throw new Error("Authentication OTP key version is malformed");
    }
    if (keys.has(version)) {
      throw new Error("Authentication OTP keyring contains a duplicate version");
    }
    keys.set(version, decodeHmacKey(encodedKey));
  }

  if (!keys.has(activeKeyVersion)) {
    throw new Error("Authentication OTP active key version is not present");
  }

  return { activeKeyVersion, keys };
}
