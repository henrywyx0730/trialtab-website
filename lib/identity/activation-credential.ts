import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

export const ACTIVATION_TOKEN_FORMAT_VERSION = "N1" as const;
export const ACTIVATION_ID_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const ACTIVATION_ID_BODY_LENGTH = 28;

const ACTIVATION_ID_GROUP_LENGTH = 4;
const ACTIVATION_VERIFIER_DOMAIN = "numt.activation.v1\0";
const ACTIVATION_VERIFIER_LENGTH = 32;
const AES_ALGORITHM = "aes-256-gcm";
const AES_KEY_LENGTH = 32;
const AES_IV_LENGTH = 12;
const AES_TAG_LENGTH = 16;
const AAD_PURPOSE = "numt.activation.recovery.v1";
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export type ActivationEncryptionKeyring = {
  activeKeyVersion: string;
  keys: ReadonlyMap<string, Buffer>;
};

export type ActivationCredentialEncryptionContext = {
  credentialId: string;
  tournamentIdentityId: string;
  tokenFormatVersion: typeof ACTIVATION_TOKEN_FORMAT_VERSION;
  verifier: Uint8Array;
  expiresAt: Date;
};

export type EncryptedActivationCredentialMaterial = {
  encryptedCiphertext: Buffer;
  encryptionIv: Buffer;
  authenticationTag: Buffer;
  encryptionKeyVersion: string;
};

type KeyringConfiguration = {
  activeKeyVersion: string | undefined;
  encodedKeys: string | undefined;
};

function invalidActivationId(): never {
  throw new Error("Invalid Activation ID");
}

function recoveryFailure(): never {
  throw new Error("Unable to recover Activation ID");
}

function formatActivationBody(body: string) {
  const groups = Array.from(
    { length: ACTIVATION_ID_BODY_LENGTH / ACTIVATION_ID_GROUP_LENGTH },
    (_, index) =>
      body.slice(
        index * ACTIVATION_ID_GROUP_LENGTH,
        (index + 1) * ACTIVATION_ID_GROUP_LENGTH
      )
  );
  return `${ACTIVATION_TOKEN_FORMAT_VERSION}-${groups.join("-")}`;
}

function activationBody(canonicalActivationId: string) {
  return canonicalActivationId.slice(ACTIVATION_TOKEN_FORMAT_VERSION.length + 1).replaceAll("-", "");
}

export function generateActivationId() {
  let body = "";

  for (let index = 0; index < ACTIVATION_ID_BODY_LENGTH; index += 1) {
    body += ACTIVATION_ID_ALPHABET[randomInt(ACTIVATION_ID_ALPHABET.length)];
  }

  return formatActivationBody(body);
}

export function canonicalizeActivationId(input: string) {
  if (typeof input !== "string" || !/^[A-Za-z0-9 -]+$/.test(input)) {
    return invalidActivationId();
  }

  const compact = input.replace(/[ -]/g, "").toUpperCase();
  const expectedLength =
    ACTIVATION_TOKEN_FORMAT_VERSION.length + ACTIVATION_ID_BODY_LENGTH;

  if (
    compact.length !== expectedLength ||
    !compact.startsWith(ACTIVATION_TOKEN_FORMAT_VERSION)
  ) {
    return invalidActivationId();
  }

  const body = compact.slice(ACTIVATION_TOKEN_FORMAT_VERSION.length);
  const bodyPattern = new RegExp(`^[${ACTIVATION_ID_ALPHABET}]{${ACTIVATION_ID_BODY_LENGTH}}$`);

  if (!bodyPattern.test(body)) {
    return invalidActivationId();
  }

  return formatActivationBody(body);
}

export function computeActivationVerifier(input: string) {
  const canonicalActivationId = canonicalizeActivationId(input);

  return createHash("sha256")
    .update(ACTIVATION_VERIFIER_DOMAIN, "utf8")
    .update(canonicalActivationId, "ascii")
    .digest();
}

function decodeEncryptionKey(encodedKey: string) {
  if (!BASE64_PATTERN.test(encodedKey)) {
    throw new Error("Activation encryption key must be canonical base64");
  }

  const key = Buffer.from(encodedKey, "base64");
  if (key.toString("base64") !== encodedKey) {
    throw new Error("Activation encryption key must be canonical base64");
  }
  if (key.length !== AES_KEY_LENGTH) {
    throw new Error("Activation encryption key must decode to exactly 32 bytes");
  }

  return key;
}

export function parseActivationEncryptionKeyring(
  configuration: KeyringConfiguration
): ActivationEncryptionKeyring {
  const activeKeyVersion = configuration.activeKeyVersion?.trim();
  const encodedKeys = configuration.encodedKeys?.trim();

  if (!activeKeyVersion || !KEY_VERSION_PATTERN.test(activeKeyVersion)) {
    throw new Error("A valid activation encryption active key version is required");
  }
  if (!encodedKeys) {
    throw new Error("Activation encryption keyring is required");
  }

  const keys = new Map<string, Buffer>();
  for (const rawEntry of encodedKeys.split(",")) {
    const entry = rawEntry.trim();
    const separatorIndex = entry.indexOf(":");

    if (
      separatorIndex <= 0 ||
      separatorIndex !== entry.lastIndexOf(":")
    ) {
      throw new Error("Activation encryption keyring entry is malformed");
    }

    const version = entry.slice(0, separatorIndex).trim();
    const encodedKey = entry.slice(separatorIndex + 1).trim();

    if (!KEY_VERSION_PATTERN.test(version)) {
      throw new Error("Activation encryption key version is malformed");
    }
    if (keys.has(version)) {
      throw new Error("Activation encryption keyring contains a duplicate version");
    }

    keys.set(version, decodeEncryptionKey(encodedKey));
  }

  if (!keys.has(activeKeyVersion)) {
    throw new Error("Activation encryption active key version is not present");
  }

  return { activeKeyVersion, keys };
}

function normalizeContext(context: ActivationCredentialEncryptionContext) {
  if (
    !context.credentialId ||
    !context.tournamentIdentityId ||
    context.tokenFormatVersion !== ACTIVATION_TOKEN_FORMAT_VERSION
  ) {
    return recoveryFailure();
  }

  const verifier = Buffer.from(context.verifier);
  if (verifier.length !== ACTIVATION_VERIFIER_LENGTH) {
    return recoveryFailure();
  }

  const expiresAt = context.expiresAt.toISOString();

  return { verifier, expiresAt };
}

function activationAad(
  context: ActivationCredentialEncryptionContext,
  encryptionKeyVersion: string
) {
  const { verifier, expiresAt } = normalizeContext(context);

  // Ordered tuples make the authenticated serialization explicit and stable.
  return Buffer.from(
    JSON.stringify([
      ["purpose", AAD_PURPOSE],
      ["credentialId", context.credentialId],
      ["tournamentIdentityId", context.tournamentIdentityId],
      ["tokenFormatVersion", context.tokenFormatVersion],
      ["encryptionKeyVersion", encryptionKeyVersion],
      ["verifier", verifier.toString("base64")],
      ["expiresAt", expiresAt],
    ]),
    "utf8"
  );
}

export function encryptActivationCredential(
  input: string,
  context: ActivationCredentialEncryptionContext,
  keyring: ActivationEncryptionKeyring
): EncryptedActivationCredentialMaterial {
  const canonicalActivationId = canonicalizeActivationId(input);
  const expectedVerifier = Buffer.from(context.verifier);
  const actualVerifier = computeActivationVerifier(canonicalActivationId);
  if (
    expectedVerifier.length !== actualVerifier.length ||
    !timingSafeEqual(expectedVerifier, actualVerifier)
  ) {
    throw new Error("Activation encryption context does not match Activation ID");
  }

  const key = keyring.keys.get(keyring.activeKeyVersion);
  if (!key || key.length !== AES_KEY_LENGTH) {
    throw new Error("Activation encryption active key is unavailable");
  }

  const encryptionIv = randomBytes(AES_IV_LENGTH);
  const cipher = createCipheriv(AES_ALGORITHM, key, encryptionIv, {
    authTagLength: AES_TAG_LENGTH,
  });
  cipher.setAAD(activationAad(context, keyring.activeKeyVersion));
  const encryptedCiphertext = Buffer.concat([
    cipher.update(activationBody(canonicalActivationId), "ascii"),
    cipher.final(),
  ]);

  return {
    encryptedCiphertext,
    encryptionIv,
    authenticationTag: cipher.getAuthTag(),
    encryptionKeyVersion: keyring.activeKeyVersion,
  };
}

export function decryptActivationCredential(
  material: EncryptedActivationCredentialMaterial,
  context: ActivationCredentialEncryptionContext,
  keyring: ActivationEncryptionKeyring
) {
  try {
    const key = keyring.keys.get(material.encryptionKeyVersion);
    if (
      !key ||
      key.length !== AES_KEY_LENGTH ||
      material.encryptionIv.length !== AES_IV_LENGTH ||
      material.authenticationTag.length !== AES_TAG_LENGTH ||
      material.encryptedCiphertext.length !== ACTIVATION_ID_BODY_LENGTH
    ) {
      return recoveryFailure();
    }

    const decipher = createDecipheriv(
      AES_ALGORITHM,
      key,
      material.encryptionIv,
      { authTagLength: AES_TAG_LENGTH }
    );
    decipher.setAAD(activationAad(context, material.encryptionKeyVersion));
    decipher.setAuthTag(material.authenticationTag);
    const recoveredBody = Buffer.concat([
      decipher.update(material.encryptedCiphertext),
      decipher.final(),
    ]).toString("ascii");
    const canonicalActivationId = canonicalizeActivationId(
      `${ACTIVATION_TOKEN_FORMAT_VERSION}-${recoveredBody}`
    );
    const recoveredVerifier = computeActivationVerifier(canonicalActivationId);
    const expectedVerifier = Buffer.from(context.verifier);

    if (
      recoveredVerifier.length !== expectedVerifier.length ||
      !timingSafeEqual(recoveredVerifier, expectedVerifier)
    ) {
      return recoveryFailure();
    }

    return canonicalActivationId;
  } catch {
    return recoveryFailure();
  }
}
