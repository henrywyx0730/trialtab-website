import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  ACTIVATION_ID_ALPHABET,
  ACTIVATION_ID_BODY_LENGTH,
  ACTIVATION_TOKEN_FORMAT_VERSION,
  canonicalizeActivationId,
  computeActivationVerifier,
  decryptActivationCredential,
  encryptActivationCredential,
  generateActivationId,
  parseActivationEncryptionKeyring,
  type ActivationCredentialEncryptionContext,
  type EncryptedActivationCredentialMaterial,
} from "../lib/identity/activation-credential";

const repositoryRoot = process.cwd();

function encodedKey(byte: number) {
  return Buffer.alloc(32, byte).toString("base64");
}

function testKeyring() {
  return parseActivationEncryptionKeyring({
    activeKeyVersion: "test-v2",
    encodedKeys: `test-v1:${encodedKey(1)},test-v2:${encodedKey(2)}`,
  });
}

function encryptionContext(
  activationId: string
): ActivationCredentialEncryptionContext {
  return {
    credentialId: "credential-test",
    tournamentIdentityId: "identity-test",
    tokenFormatVersion: ACTIVATION_TOKEN_FORMAT_VERSION,
    verifier: computeActivationVerifier(activationId),
    expiresAt: new Date("2030-01-02T03:04:05.000Z"),
  };
}

function mutate(buffer: Uint8Array) {
  const copy = Buffer.from(buffer);
  copy[0] ^= 0x01;
  return copy;
}

function cloneMaterial(
  material: EncryptedActivationCredentialMaterial,
  override: Partial<EncryptedActivationCredentialMaterial>
) {
  return { ...material, ...override };
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("Activation IDs use the frozen CSPRNG format and alphabet", () => {
  const generated = Array.from({ length: 32 }, () => generateActivationId());
  const canonicalPattern = new RegExp(
    `^N1-(?:[${ACTIVATION_ID_ALPHABET}]{4}-){6}[${ACTIVATION_ID_ALPHABET}]{4}$`
  );

  assert.equal(ACTIVATION_ID_BODY_LENGTH, 28);
  assert.equal(ACTIVATION_ID_ALPHABET.length, 30);
  assert.ok(generated.every((activationId) => canonicalPattern.test(activationId)));
  assert.equal(new Set(generated).size, generated.length);
  assert.ok(generated.every((activationId) => !/[01ILOU]/.test(activationId.slice(3))));
});

test("canonicalization accepts only ASCII case, spaces, and hyphens", () => {
  const canonical = generateActivationId();
  const compactLowercase = canonical.replaceAll("-", "").toLowerCase();
  const spaced = compactLowercase.replace(/(.{2})/g, "$1 ").trim();

  assert.equal(canonicalizeActivationId(compactLowercase), canonical);
  assert.equal(canonicalizeActivationId(spaced), canonical);
  assert.equal(canonicalizeActivationId(canonical.replaceAll("-", " ")), canonical);

  const body = canonical.slice(3).replaceAll("-", "");
  const invalidInputs = [
    `X1-${body}`,
    `N1-${body.slice(1)}`,
    `N1-${body}2`,
    `N1-${body.slice(0, -1)}0`,
    `N1-${body.slice(0, -1)}1`,
    `N1-${body.slice(0, -1)}I`,
    `N1-${body.slice(0, -1)}L`,
    `N1-${body.slice(0, -1)}O`,
    `N1-${body.slice(0, -1)}U`,
    `N1_${body}`,
    `N1-${body.slice(0, 5)}\t${body.slice(5)}`,
    `N1-${body.slice(0, 5)}\u00a0${body.slice(5)}`,
    `N1-${body.slice(0, -1)}\u0410`,
  ];

  for (const invalidInput of invalidInputs) {
    assert.throws(
      () => canonicalizeActivationId(invalidInput),
      /Invalid Activation ID/
    );
  }
});

test("the verifier is deterministic, input-sensitive, and fixed at 32 bytes", () => {
  const firstId = generateActivationId();
  const secondId = generateActivationId();
  const firstVerifier = computeActivationVerifier(firstId);

  assert.equal(firstVerifier.length, 32);
  assert.ok(firstVerifier.equals(computeActivationVerifier(firstId.toLowerCase())));
  assert.ok(!firstVerifier.equals(computeActivationVerifier(secondId)));
  assert.throws(() => computeActivationVerifier("N1-invalid"), /Invalid Activation ID/);
});

test("the keyring parser validates key size, versions, and active-key presence", () => {
  const keyring = testKeyring();

  assert.equal(keyring.activeKeyVersion, "test-v2");
  assert.equal(keyring.keys.size, 2);
  assert.equal(keyring.keys.get("test-v2")?.length, 32);

  assert.throws(
    () =>
      parseActivationEncryptionKeyring({
        activeKeyVersion: undefined,
        encodedKeys: `test-v1:${encodedKey(1)}`,
      }),
    /active key version/i
  );
  assert.throws(
    () =>
      parseActivationEncryptionKeyring({
        activeKeyVersion: "missing",
        encodedKeys: `test-v1:${encodedKey(1)}`,
      }),
    /not present/i
  );
  assert.throws(
    () =>
      parseActivationEncryptionKeyring({
        activeKeyVersion: "test-v1",
        encodedKeys: "",
      }),
    /keyring/i
  );
  assert.throws(
    () =>
      parseActivationEncryptionKeyring({
        activeKeyVersion: "test-v1",
        encodedKeys: "test-v1:not-base64",
      }),
    /base64/i
  );
  assert.throws(
    () =>
      parseActivationEncryptionKeyring({
        activeKeyVersion: "test-v1",
        encodedKeys: `test-v1:${Buffer.alloc(31).toString("base64")}`,
      }),
    /32 bytes/i
  );
  assert.throws(
    () =>
      parseActivationEncryptionKeyring({
        activeKeyVersion: "test-v1",
        encodedKeys: `test-v1:${encodedKey(1)},test-v1:${encodedKey(2)}`,
      }),
    /duplicate/i
  );
});

test("AES-256-GCM recovery round-trips and fresh IVs vary stored material", () => {
  const activationId = generateActivationId();
  const context = encryptionContext(activationId);
  const keyring = testKeyring();
  const first = encryptActivationCredential(activationId, context, keyring);
  const second = encryptActivationCredential(activationId, context, keyring);

  assert.equal(first.encryptionKeyVersion, "test-v2");
  assert.equal(first.encryptionIv.length, 12);
  assert.equal(first.authenticationTag.length, 16);
  assert.ok(!first.encryptionIv.equals(second.encryptionIv));
  assert.ok(!first.encryptedCiphertext.equals(second.encryptedCiphertext));
  assert.ok(
    decryptActivationCredential(first, context, keyring) === activationId,
    "recovery did not reproduce the issued Activation ID"
  );
  assert.throws(
    () =>
      encryptActivationCredential(
        activationId,
        { ...context, verifier: computeActivationVerifier(generateActivationId()) },
        keyring
      ),
    /context does not match/
  );
});

test("an older ACTIVE credential remains recoverable after the active key rotates", () => {
  const activationId = generateActivationId();
  const context = encryptionContext(activationId);
  const originalKeyring = parseActivationEncryptionKeyring({
    activeKeyVersion: "test-v1",
    encodedKeys: `test-v1:${encodedKey(1)}`,
  });
  const material = encryptActivationCredential(
    activationId,
    context,
    originalKeyring
  );
  const rotatedKeyring = parseActivationEncryptionKeyring({
    activeKeyVersion: "test-v2",
    encodedKeys: `test-v1:${encodedKey(1)},test-v2:${encodedKey(2)}`,
  });

  assert.equal(material.encryptionKeyVersion, "test-v1");
  assert.ok(
    decryptActivationCredential(material, context, rotatedKeyring) ===
      activationId,
    "rotated keyring could not recover an older ACTIVE credential"
  );
});

test("AES-256-GCM recovery fails closed for tampering and bound-data mismatch", () => {
  const activationId = generateActivationId();
  const context = encryptionContext(activationId);
  const keyring = testKeyring();
  const material = encryptActivationCredential(activationId, context, keyring);
  const otherVerifier = computeActivationVerifier(generateActivationId());
  const wrongKeyring = parseActivationEncryptionKeyring({
    activeKeyVersion: "test-v2",
    encodedKeys: `test-v2:${encodedKey(9)}`,
  });

  const attempts = [
    () =>
      decryptActivationCredential(
        cloneMaterial(material, {
          encryptedCiphertext: mutate(material.encryptedCiphertext),
        }),
        context,
        keyring
      ),
    () =>
      decryptActivationCredential(
        cloneMaterial(material, { encryptionIv: mutate(material.encryptionIv) }),
        context,
        keyring
      ),
    () =>
      decryptActivationCredential(
        cloneMaterial(material, {
          authenticationTag: mutate(material.authenticationTag),
        }),
        context,
        keyring
      ),
    () => decryptActivationCredential(material, context, wrongKeyring),
    () =>
      decryptActivationCredential(
        material,
        { ...context, credentialId: "credential-other" },
        keyring
      ),
    () =>
      decryptActivationCredential(
        material,
        { ...context, tournamentIdentityId: "identity-other" },
        keyring
      ),
    () =>
      decryptActivationCredential(
        material,
        { ...context, expiresAt: new Date("2031-01-02T03:04:05.000Z") },
        keyring
      ),
    () =>
      decryptActivationCredential(
        material,
        { ...context, verifier: otherVerifier },
        keyring
      ),
    () =>
      decryptActivationCredential(
        { ...material, encryptionKeyVersion: "unknown" },
        context,
        keyring
      ),
  ];

  for (const attempt of attempts) {
    assert.throws(attempt, /Unable to recover Activation ID/);
  }
});

test("server key configuration remains isolated from client code and has no fallback", () => {
  const serverAdapterPath = join(
    repositoryRoot,
    "lib",
    "identity",
    "activation-keyring.server.ts"
  );
  const adapter = readFileSync(serverAdapterPath, "utf8");
  const clientSources = ["app", "components"]
    .map((directory) => join(repositoryRoot, directory))
    .filter(existsSync)
    .flatMap(sourceFiles)
    .map((path) => readFileSync(path, "utf8"))
    .filter((source) => /^\s*["']use client["']/m.test(source))
    .join("\n");

  assert.match(adapter, /import\s+["']server-only["']/);
  assert.match(adapter, /NUMT_ACTIVATION_ENCRYPTION_KEYS/);
  assert.match(adapter, /NUMT_ACTIVATION_ACTIVE_KEY_VERSION/);
  assert.doesNotMatch(adapter, /NEXT_PUBLIC/);
  assert.doesNotMatch(adapter, /(?:default|fallback).*key/i);
  assert.doesNotMatch(clientSources, /activation-keyring\.server/);
});
