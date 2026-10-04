import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  AUTHENTICATION_OTP_ALPHABET,
  AUTHENTICATION_OTP_LENGTH,
  canonicalizeAuthenticationOtp,
  computeAuthenticationOtpVerifier,
  formatAuthenticationOtp,
  generateAuthenticationChallengeSelector,
  generateAuthenticationOtp,
  parseAuthenticationOtpKeyring,
  verifyAuthenticationOtpVerifier,
} from "../lib/identity/authentication-challenge";

function encodedKey(byte: number) {
  return Buffer.alloc(32, byte).toString("base64");
}

function testKeyring() {
  return parseAuthenticationOtpKeyring({
    activeKeyVersion: "test-v2",
    encodedKeys: `test-v1:${encodedKey(1)},test-v2:${encodedKey(2)}`,
  });
}

const verifierInput = {
  selector: "MDEyMzQ1Njc4OWFiY2RlZg",
  purpose: "SIGN_IN" as const,
  normalizedEmail: "user@example.com",
  otp: "2345-6789",
};

test("OTP generation uses the exact 32-symbol alphabet and 40-bit shape", () => {
  const generated = Array.from({ length: 64 }, () => generateAuthenticationOtp());
  const pattern = new RegExp(
    `^[${AUTHENTICATION_OTP_ALPHABET}]{4}-[${AUTHENTICATION_OTP_ALPHABET}]{4}$`
  );

  assert.equal(AUTHENTICATION_OTP_ALPHABET, "23456789ABCDEFGHJKLMNPQRSTUVWXYZ");
  assert.equal(AUTHENTICATION_OTP_ALPHABET.length, 32);
  assert.equal(AUTHENTICATION_OTP_LENGTH, 8);
  assert.equal(Math.log2(AUTHENTICATION_OTP_ALPHABET.length) * AUTHENTICATION_OTP_LENGTH, 40);
  assert.ok(generated.every((otp) => pattern.test(otp)));
  assert.equal(new Set(generated).size, generated.length);
  assert.ok(generated.every((otp) => !/[01IO]/.test(otp)));
});

test("OTP formatting and canonicalization accept only bounded cosmetic differences", () => {
  assert.equal(canonicalizeAuthenticationOtp("2345-6789"), "23456789");
  assert.equal(canonicalizeAuthenticationOtp("23456789"), "23456789");
  assert.equal(canonicalizeAuthenticationOtp(" \t2345-678a\t "), "2345678A");
  assert.equal(formatAuthenticationOtp("2345678a"), "2345-678A");

  const invalid = [
    "",
    "234-56789",
    "23456-789",
    "2345--6789",
    "2345 6789",
    "23 45-6789",
    "2345_6789",
    "2345-6780",
    "2345-6781",
    "2345-678I",
    "2345-678O",
    "2345-678ſ",
    "２３４５-６７８９",
    "2345‐6789",
    "2345-6789\n",
  ];

  for (const otp of invalid) {
    assert.throws(
      () => canonicalizeAuthenticationOtp(otp),
      /Invalid authentication code/
    );
  }
});

test("selectors are opaque 128-bit base64url lookup identifiers", () => {
  const selectors = Array.from(
    { length: 64 },
    () => generateAuthenticationChallengeSelector()
  );

  assert.ok(selectors.every((selector) => /^[A-Za-z0-9_-]{22}$/.test(selector)));
  assert.ok(selectors.every((selector) => Buffer.from(selector, "base64url").length === 16));
  assert.equal(new Set(selectors).size, selectors.length);
});

test("HMAC verification is deterministic and bound to all challenge context", () => {
  const keyring = testKeyring();
  const key = keyring.keys.get("test-v2");
  assert.ok(key);

  const verifier = computeAuthenticationOtpVerifier(verifierInput, key);
  assert.equal(verifier.length, 32);
  assert.ok(verifier.equals(computeAuthenticationOtpVerifier(verifierInput, key)));
  assert.equal(verifyAuthenticationOtpVerifier(verifierInput, verifier, key), true);
  assert.equal(
    verifyAuthenticationOtpVerifier(
      { ...verifierInput, otp: "2345-678A" },
      verifier,
      key
    ),
    false
  );

  const changedInputs = [
    { ...verifierInput, selector: "MDEyMzQ1Njc4OWFiY2RlZw" },
    { ...verifierInput, purpose: "ACCOUNT_ESTABLISHMENT" as const },
    { ...verifierInput, purpose: "ADMIN_BOOTSTRAP" as const },
    { ...verifierInput, normalizedEmail: "other@example.com" },
    { ...verifierInput, otp: "2345-678A" },
  ];

  for (const input of changedInputs) {
    assert.ok(!verifier.equals(computeAuthenticationOtpVerifier(input, key)));
  }

  const bootstrapInput = {
    ...verifierInput,
    purpose: "ADMIN_BOOTSTRAP" as const,
  };
  const bootstrapVerifier = computeAuthenticationOtpVerifier(
    bootstrapInput,
    key
  );
  assert.equal(
    verifyAuthenticationOtpVerifier(
      bootstrapInput,
      bootstrapVerifier,
      key
    ),
    true
  );
  assert.ok(
    !verifier.equals(
      computeAuthenticationOtpVerifier(verifierInput, Buffer.alloc(32, 9))
    )
  );
  assert.equal(
    verifyAuthenticationOtpVerifier(verifierInput, Buffer.alloc(31), key),
    false
  );
});

test("the dedicated OTP keyring is strict, versioned, and has no fallback", () => {
  const keyring = testKeyring();

  assert.equal(keyring.activeKeyVersion, "test-v2");
  assert.equal(keyring.keys.size, 2);
  assert.equal(keyring.keys.get("test-v1")?.length, 32);

  const invalidConfigurations = [
    { activeKeyVersion: undefined, encodedKeys: `test-v1:${encodedKey(1)}` },
    { activeKeyVersion: "missing", encodedKeys: `test-v1:${encodedKey(1)}` },
    { activeKeyVersion: "test-v1", encodedKeys: undefined },
    { activeKeyVersion: "test-v1", encodedKeys: "test-v1:not-base64" },
    {
      activeKeyVersion: "test-v1",
      encodedKeys: `test-v1:${Buffer.alloc(31).toString("base64")}`,
    },
    {
      activeKeyVersion: "test-v1",
      encodedKeys: `test-v1:${encodedKey(1)},test-v1:${encodedKey(2)}`,
    },
  ];

  for (const configuration of invalidConfigurations) {
    assert.throws(() => parseAuthenticationOtpKeyring(configuration));
  }

  const secret = encodedKey(77);
  assert.throws(
    () =>
      parseAuthenticationOtpKeyring({
        activeKeyVersion: "test-v1",
        encodedKeys: `test-v1:${secret.slice(0, -1)}`,
      }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes(secret));
      return true;
    }
  );
});

test("the environment keyring loader remains server-only and dedicated", () => {
  const loaderPath = join(
    process.cwd(),
    "lib",
    "identity",
    "authentication-otp-keyring.server.ts"
  );
  const source = readFileSync(loaderPath, "utf8");

  assert.match(source, /^import "server-only";/);
  assert.match(source, /NUMT_AUTH_OTP_HMAC_KEYS/);
  assert.match(source, /NUMT_AUTH_OTP_ACTIVE_KEY_VERSION/);
  assert.doesNotMatch(source, /NUMT_ACTIVATION|RESEND|WEBHOOK|NEXT_PUBLIC/);
});
