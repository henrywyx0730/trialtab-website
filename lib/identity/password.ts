import * as nodeCrypto from "node:crypto";

// Password hashing for TrialTab accounts.
//
// Argon2id through Node's built-in implementation (node:crypto argon2, Node >= 24.7), so no
// native dependency is added. Hashes are stored only as PHC strings:
//   $argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt b64>$<tag b64>
// Plaintext is never stored, logged, or returned, and nothing is reversibly encrypted. The
// parameters follow the OWASP Password Storage baseline (m=19 MiB, t=2, p=1).

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_HASH_MAX_LENGTH = 512;

export const ARGON2ID_PARAMETERS = Object.freeze({
  memory: 19_456,
  passes: 2,
  parallelism: 1,
  tagLength: 32,
  saltLength: 16,
});

type Argon2Parameters = Readonly<{
  message: Buffer;
  nonce: Buffer;
  parallelism: number;
  tagLength: number;
  memory: number;
  passes: number;
}>;
type Argon2 = (
  algorithm: "argon2id",
  parameters: Argon2Parameters,
  callback: (error: Error | null, derivedKey: Buffer) => void
) => void;

export class PasswordUnavailableError extends Error {
  constructor() {
    super("Password hashing is unavailable in this runtime.");
    this.name = "PasswordUnavailableError";
  }
}

function argon2Implementation(): Argon2 {
  const implementation = (nodeCrypto as unknown as { argon2?: Argon2 }).argon2;
  if (typeof implementation !== "function") throw new PasswordUnavailableError();
  return implementation;
}

export function passwordHashingAvailable() {
  return typeof (nodeCrypto as unknown as { argon2?: unknown }).argon2 === "function";
}

function derive(
  password: string,
  salt: Buffer,
  parameters: Readonly<{ memory: number; passes: number; parallelism: number; tagLength: number }>
) {
  const argon2 = argon2Implementation();
  return new Promise<Buffer>((resolve, reject) => {
    argon2(
      "argon2id",
      {
        message: Buffer.from(password, "utf8"),
        nonce: salt,
        parallelism: parameters.parallelism,
        tagLength: parameters.tagLength,
        memory: parameters.memory,
        passes: parameters.passes,
      },
      (error, derivedKey) => (error ? reject(new PasswordUnavailableError()) : resolve(derivedKey))
    );
  });
}

// NFKC makes visually identical input (for example full-width characters typed on a phone)
// verify the same way it was created.
export function normalizePassword(password: string) {
  return password.normalize("NFKC");
}

const encode = (value: Buffer) => value.toString("base64").replace(/=+$/u, "");

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{16,88})\$([A-Za-z0-9+/]{16,172})$/u;

type ParsedHash = Readonly<{
  memory: number;
  passes: number;
  parallelism: number;
  salt: Buffer;
  tag: Buffer;
}>;

function parsePasswordHash(hash: string): ParsedHash | null {
  if (typeof hash !== "string" || hash.length > PASSWORD_HASH_MAX_LENGTH) return null;
  const match = PHC_PATTERN.exec(hash);
  if (!match) return null;
  const [memory, passes, parallelism] = [match[1], match[2], match[3]].map(Number);
  const salt = Buffer.from(match[4], "base64");
  const tag = Buffer.from(match[5], "base64");
  // Refuse parameters weaker than the baseline or large enough to exhaust the server.
  if (
    memory < ARGON2ID_PARAMETERS.memory ||
    memory > 262_144 ||
    passes < 1 ||
    passes > 10 ||
    parallelism < 1 ||
    parallelism > 4 ||
    salt.length < 16 ||
    tag.length < 32
  ) {
    return null;
  }
  return { memory, passes, parallelism, salt, tag };
}

export function isPasswordHash(hash: string) {
  return parsePasswordHash(hash) !== null;
}

export async function hashPassword(password: string, salt = nodeCrypto.randomBytes(ARGON2ID_PARAMETERS.saltLength)) {
  const { memory, passes, parallelism, tagLength } = ARGON2ID_PARAMETERS;
  const tag = await derive(normalizePassword(password), salt, { memory, passes, parallelism, tagLength });
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${encode(salt)}$${encode(tag)}`;
}

export async function verifyPassword(password: string, hash: string) {
  const parsed = parsePasswordHash(hash);
  if (!parsed) return false;
  const tag = await derive(normalizePassword(password), parsed.salt, {
    memory: parsed.memory,
    passes: parsed.passes,
    parallelism: parsed.parallelism,
    tagLength: parsed.tag.length,
  });
  return tag.length === parsed.tag.length && nodeCrypto.timingSafeEqual(tag, parsed.tag);
}

// Accounts without a password (or unknown emails) still pay for one full verification, so the
// response time does not reveal whether a password is configured.
let decoyHash: Promise<string> | null = null;
export async function verifyDecoyPassword(password: string) {
  decoyHash ??= hashPassword("trialtab-decoy-password", Buffer.alloc(16, 7));
  await verifyPassword(password, await decoyHash);
  return false;
}

export type PasswordPolicyProblem = "TOO_SHORT" | "TOO_LONG" | "TOO_COMMON" | "MATCHES_EMAIL";

// Obvious choices of at least PASSWORD_MIN_LENGTH characters (compared case-insensitively).
// Repeated or two-character patterns are refused separately below.
const COMMON_PASSWORDS = new Set([
  "12345678",
  "123456789",
  "1234567890",
  "12341234",
  "87654321",
  "11223344",
  "password",
  "password1",
  "password12",
  "password123",
  "passw0rd",
  "p@ssw0rd",
  "qwertyui",
  "qwerty12",
  "qwerty123",
  "1qaz2wsx",
  "asdfghjk",
  "asdf1234",
  "zxcvbnm1",
  "abcd1234",
  "abc12345",
  "abcdefgh",
  "iloveyou",
  "iloveyou1",
  "letmein1",
  "welcome1",
  "welcome123",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "superman",
  "trustno1",
  "trialtab",
  "trialtab1",
  "trialtab123",
  "mocktrial",
  "mocktrial1",
  "mocktrial123",
  "numt2026",
  "123456789012",
  "1234567890123",
  "12345678901234",
  "password1234",
  "password12345",
  "password123456",
  "passwordpassword",
  "qwertyuiop12",
  "qwerty123456",
  "iloveyou1234",
  "trialtab1234",
  "trialtabtrialtab",
  "mocktrial1234",
  "mocktrialmocktrial",
  "letmein12345",
  "welcome12345",
  "aaaaaaaaaaaa",
  "abcdefghijkl",
  "abc123abc123",
]);

// NIST SP 800-63B style: length over composition rules, any characters allowed, and a check
// against obvious choices. Lengths count Unicode code points after normalization.
export function passwordPolicyProblem(
  password: string,
  emails: readonly string[] = []
): PasswordPolicyProblem | null {
  const normalized = normalizePassword(password);
  const length = [...normalized].length;
  if (length < PASSWORD_MIN_LENGTH || normalized.trim().length === 0) return "TOO_SHORT";
  if (length > PASSWORD_MAX_LENGTH) return "TOO_LONG";
  const folded = normalized.toLowerCase();
  if (COMMON_PASSWORDS.has(folded) || new Set(folded).size <= 2) return "TOO_COMMON";
  for (const email of emails) {
    const value = email.toLowerCase();
    const local = value.split("@", 1)[0] ?? "";
    if (folded === value || (local.length >= 4 && folded === local)) return "MATCHES_EMAIL";
  }
  return null;
}
