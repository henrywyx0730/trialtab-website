import type {
  AuthenticationChallenge,
  Prisma,
  PrismaClient,
} from "@/app/generated/prisma/client";

import {
  AUTHENTICATION_OTP_LIFETIME_MS,
  AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS,
  canonicalizeAuthenticationOtp,
  computeAuthenticationOtpVerifier,
  generateAuthenticationChallengeSelector,
  generateAuthenticationOtp,
  verifyAuthenticationOtpVerifier,
  type AuthenticationChallengePurpose,
  type AuthenticationOtpKeyring,
} from "./authentication-challenge";
import { normalizeAuthenticationEmail } from "./user-email";

export type AuthenticationChallengeErrorCode =
  | "INVALID_NORMALIZED_EMAIL"
  | "INVALID_PURPOSE"
  | "EMAIL_NOT_VERIFIED"
  | "EMAIL_ALREADY_VERIFIED"
  | "ACCOUNT_DISABLED"
  | "INVALID_OR_EXPIRED_CHALLENGE"
  | "TOO_MANY_ATTEMPTS"
  | "CHALLENGE_REPLACED"
  | "PURPOSE_MISMATCH"
  | "CONFIGURATION_ERROR"
  | "CONCURRENT_CHALLENGE_CONFLICT"
  | "DATA_INTEGRITY_ERROR";

const errorMessages: Record<AuthenticationChallengeErrorCode, string> = {
  INVALID_NORMALIZED_EMAIL: "A valid normalized email is required.",
  INVALID_PURPOSE: "Authentication challenge purpose is invalid.",
  EMAIL_NOT_VERIFIED: "A verified authentication email is required.",
  EMAIL_ALREADY_VERIFIED: "The authentication email is already verified.",
  ACCOUNT_DISABLED: "The account is disabled.",
  INVALID_OR_EXPIRED_CHALLENGE: "The authentication challenge is invalid or expired.",
  TOO_MANY_ATTEMPTS: "The authentication challenge has too many failed attempts.",
  CHALLENGE_REPLACED: "The authentication challenge was replaced.",
  PURPOSE_MISMATCH: "The authentication challenge purpose does not match.",
  CONFIGURATION_ERROR: "Authentication challenge configuration is unavailable.",
  CONCURRENT_CHALLENGE_CONFLICT:
    "Another authentication challenge operation won the race.",
  DATA_INTEGRITY_ERROR: "Authentication challenge data is inconsistent.",
};

const FAILED_ATTEMPT_CONCURRENCY_RETRIES = 3;

export class AuthenticationChallengeError extends Error {
  readonly code: AuthenticationChallengeErrorCode;
  readonly cause?: unknown;

  constructor(
    code: AuthenticationChallengeErrorCode,
    options?: { cause?: unknown }
  ) {
    super(errorMessages[code]);
    this.name = "AuthenticationChallengeError";
    this.code = code;
    Object.defineProperty(this, "cause", {
      value: options?.cause,
      enumerable: false,
    });
  }
}

export type AuthenticationChallengeMetadata = {
  id: string;
  selector: string;
  purpose: AuthenticationChallenge["purpose"];
  normalizedEmail: string;
  userId: string | null;
  verifierKeyVersion: string;
  failedAttempts: number;
  status: AuthenticationChallenge["status"];
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
  invalidationReason: AuthenticationChallenge["invalidationReason"];
};

export type IssuedAuthenticationChallenge = {
  kind: "ISSUED";
  selector: string;
  otp: string;
  challenge: AuthenticationChallengeMetadata;
};

export type VerifiedAuthenticationChallenge = {
  id: string;
  selector: string;
  purpose: AuthenticationChallenge["purpose"];
  normalizedEmail: string;
  userId: string | null;
  createdAt: Date;
  expiresAt: Date;
};

type ConsumeCallback<T> = (context: {
  transaction: Prisma.TransactionClient;
  challenge: VerifiedAuthenticationChallenge;
}) => Promise<T>;

type ConsumeError = {
  kind: "ERROR";
  code: AuthenticationChallengeErrorCode;
};

type PendingFailedAttempt = {
  kind: "FAILED_ATTEMPT";
  challengeId: string;
};

type ConsumeSuccess<T> = {
  kind: "CONSUMED";
  challenge: AuthenticationChallengeMetadata;
  result: T;
};

function challengeError(
  code: AuthenticationChallengeErrorCode,
  cause?: unknown
) {
  return new AuthenticationChallengeError(code, { cause });
}

function isConcurrentDatabaseError(error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";

  return [
    "P1008",
    "P2002",
    "P2028",
    "P2034",
    "SQLITE_BUSY",
    "SQLITE_BUSY_SNAPSHOT",
  ].includes(code);
}

function mapUnexpectedError(error: unknown): never {
  if (error instanceof AuthenticationChallengeError) throw error;
  if (isConcurrentDatabaseError(error)) {
    throw challengeError("CONCURRENT_CHALLENGE_CONFLICT", error);
  }
  throw challengeError("DATA_INTEGRITY_ERROR", error);
}

function validPurpose(
  value: string
): value is AuthenticationChallengePurpose {
  return (
    value === "SIGN_IN" ||
    value === "ACCOUNT_ESTABLISHMENT" ||
    value === "ADMIN_BOOTSTRAP"
  );
}

function validatePurpose(value: string): AuthenticationChallengePurpose {
  if (!validPurpose(value)) throw challengeError("INVALID_PURPOSE");
  return value;
}

function validateNow(value: Date) {
  if (!Number.isFinite(value.getTime())) {
    throw challengeError("DATA_INTEGRITY_ERROR");
  }
}

function validateNormalizedEmail(value: string) {
  try {
    const normalized = normalizeAuthenticationEmail(value);
    if (
      normalized.normalizedEmail !== value ||
      normalized.displayEmail !== value
    ) {
      throw challengeError("INVALID_NORMALIZED_EMAIL");
    }
    return value;
  } catch (error) {
    if (error instanceof AuthenticationChallengeError) throw error;
    throw challengeError("INVALID_NORMALIZED_EMAIL");
  }
}

function metadata(
  challenge: AuthenticationChallenge
): AuthenticationChallengeMetadata {
  return {
    id: challenge.id,
    selector: challenge.selector,
    purpose: challenge.purpose,
    normalizedEmail: challenge.normalizedEmail,
    userId: challenge.userId,
    verifierKeyVersion: challenge.verifierKeyVersion,
    failedAttempts: challenge.failedAttempts,
    status: challenge.status,
    createdAt: challenge.createdAt,
    updatedAt: challenge.updatedAt,
    expiresAt: challenge.expiresAt,
    consumedAt: challenge.consumedAt,
    invalidatedAt: challenge.invalidatedAt,
    invalidationReason: challenge.invalidationReason,
  };
}

function verifiedChallenge(
  challenge: AuthenticationChallenge
): VerifiedAuthenticationChallenge {
  return {
    id: challenge.id,
    selector: challenge.selector,
    purpose: challenge.purpose,
    normalizedEmail: challenge.normalizedEmail,
    userId: challenge.userId,
    createdAt: challenge.createdAt,
    expiresAt: challenge.expiresAt,
  };
}

function loadKeyring(getKeyring: () => AuthenticationOtpKeyring) {
  try {
    return getKeyring();
  } catch (error) {
    throw challengeError("CONFIGURATION_ERROR", error);
  }
}

function activeKey(keyring: AuthenticationOtpKeyring) {
  const key = keyring.keys.get(keyring.activeKeyVersion);
  if (!key || key.length !== 32) {
    throw challengeError("CONFIGURATION_ERROR");
  }
  return key;
}

async function resolveIssuanceUser(
  transaction: Prisma.TransactionClient,
  purpose: AuthenticationChallengePurpose,
  normalizedEmail: string
) {
  const email = await transaction.userEmail.findUnique({
    where: { normalizedEmail },
    include: { user: true },
  });

  if (purpose === "ACCOUNT_ESTABLISHMENT") {
    if (email) throw challengeError("EMAIL_ALREADY_VERIFIED");
    return null;
  }
  if (!email) {
    if (purpose === "ADMIN_BOOTSTRAP") return null;
    throw challengeError("EMAIL_NOT_VERIFIED");
  }
  if (email.user.status !== "ACTIVE") {
    throw challengeError("ACCOUNT_DISABLED");
  }
  return email.userId;
}

function terminalError(challenge: AuthenticationChallenge): ConsumeError {
  if (
    challenge.status === "INVALIDATED" &&
    challenge.invalidationReason === "REPLACED"
  ) {
    return { kind: "ERROR", code: "CHALLENGE_REPLACED" };
  }
  if (
    challenge.status === "INVALIDATED" &&
    challenge.invalidationReason === "MAX_ATTEMPTS"
  ) {
    return { kind: "ERROR", code: "TOO_MANY_ATTEMPTS" };
  }
  return { kind: "ERROR", code: "INVALID_OR_EXPIRED_CHALLENGE" };
}

async function recordFailedAttemptOnce(
  database: PrismaClient,
  challengeId: string,
  now: Date
): Promise<ConsumeError> {
  const incremented = await database.authenticationChallenge.updateMany({
    where: {
      id: challengeId,
      status: "ACTIVE",
      failedAttempts: {
        lt: AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS - 1,
      },
      expiresAt: { gt: now },
    },
    data: { failedAttempts: { increment: 1 } },
  });
  if (incremented.count === 1) {
    return { kind: "ERROR", code: "INVALID_OR_EXPIRED_CHALLENGE" };
  }

  const invalidated = await database.authenticationChallenge.updateMany({
    where: {
      id: challengeId,
      status: "ACTIVE",
      failedAttempts: AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS - 1,
      expiresAt: { gt: now },
    },
    data: {
      failedAttempts: AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS,
      status: "INVALIDATED",
      invalidatedAt: now,
      invalidationReason: "MAX_ATTEMPTS",
    },
  });
  if (invalidated.count === 1) {
    return { kind: "ERROR", code: "TOO_MANY_ATTEMPTS" };
  }

  const latest = await database.authenticationChallenge.findUnique({
    where: { id: challengeId },
  });
  if (!latest) {
    return { kind: "ERROR", code: "INVALID_OR_EXPIRED_CHALLENGE" };
  }
  if (latest.status !== "ACTIVE") return terminalError(latest);
  return { kind: "ERROR", code: "CONCURRENT_CHALLENGE_CONFLICT" };
}

async function recordFailedAttempt(
  database: PrismaClient,
  challengeId: string,
  now: Date
): Promise<ConsumeError> {
  let lastConflict: unknown;
  for (
    let attempt = 0;
    attempt < FAILED_ATTEMPT_CONCURRENCY_RETRIES;
    attempt += 1
  ) {
    try {
      return await recordFailedAttemptOnce(database, challengeId, now);
    } catch (error) {
      if (!isConcurrentDatabaseError(error)) throw error;
      lastConflict = error;
    }
  }
  throw challengeError("CONCURRENT_CHALLENGE_CONFLICT", lastConflict);
}

export function createAuthenticationChallengeLifecycleService(options: {
  database: PrismaClient;
  getKeyring: () => AuthenticationOtpKeyring;
}) {
  const { database, getKeyring } = options;

  async function issue(input: {
    purpose: AuthenticationChallengePurpose;
    normalizedEmail: string;
    now?: Date;
  }): Promise<IssuedAuthenticationChallenge> {
    const operationNow = input.now ?? new Date();
    validateNow(operationNow);
    const purpose = validatePurpose(input.purpose);
    const normalizedEmail = validateNormalizedEmail(input.normalizedEmail);
    const keyring = loadKeyring(getKeyring);
    const key = activeKey(keyring);
    const selector = generateAuthenticationChallengeSelector();
    const otp = generateAuthenticationOtp();
    const verifier = computeAuthenticationOtpVerifier(
      { selector, purpose, normalizedEmail, otp },
      key
    );
    const expiresAt = new Date(
      operationNow.getTime() + AUTHENTICATION_OTP_LIFETIME_MS
    );

    try {
      const challenge = await database.$transaction(async (transaction) => {
        const userId = await resolveIssuanceUser(
          transaction,
          purpose,
          normalizedEmail
        );
        const invalidated = await transaction.authenticationChallenge.updateMany({
          where: { normalizedEmail, status: "ACTIVE" },
          data: {
            status: "INVALIDATED",
            invalidatedAt: operationNow,
            invalidationReason: "REPLACED",
          },
        });
        if (invalidated.count > 1) {
          throw challengeError("DATA_INTEGRITY_ERROR");
        }

        return transaction.authenticationChallenge.create({
          data: {
            selector,
            purpose,
            normalizedEmail,
            userId,
            verifier: Uint8Array.from(verifier),
            verifierKeyVersion: keyring.activeKeyVersion,
            createdAt: operationNow,
            updatedAt: operationNow,
            expiresAt,
          },
        });
      });

      return {
        kind: "ISSUED",
        selector,
        otp,
        challenge: metadata(challenge),
      };
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  async function consume<T>(input: {
    selector: string;
    otp: string;
    expectedPurpose: AuthenticationChallengePurpose;
    now?: Date;
    // This callback must perform database work only. External I/O must happen later.
    onConsumed: ConsumeCallback<T>;
  }): Promise<ConsumeSuccess<T>> {
    const operationNow = input.now ?? new Date();
    validateNow(operationNow);
    const expectedPurpose = validatePurpose(input.expectedPurpose);
    const keyring = loadKeyring(getKeyring);

    try {
      const outcome = await database.$transaction(async (transaction) => {
        const challenge = await transaction.authenticationChallenge.findUnique({
          where: { selector: input.selector },
          include: { user: true },
        });
        if (!challenge) {
          return {
            kind: "ERROR",
            code: "INVALID_OR_EXPIRED_CHALLENGE",
          } satisfies ConsumeError;
        }
        if (challenge.purpose !== expectedPurpose) {
          return { kind: "ERROR", code: "PURPOSE_MISMATCH" } satisfies ConsumeError;
        }
        if (challenge.status !== "ACTIVE") return terminalError(challenge);
        if (challenge.expiresAt <= operationNow) {
          const expired = await transaction.authenticationChallenge.updateMany({
            where: {
              id: challenge.id,
              status: "ACTIVE",
              failedAttempts: challenge.failedAttempts,
              expiresAt: { lte: operationNow },
            },
            data: { status: "EXPIRED" },
          });
          return {
            kind: "ERROR",
            code:
              expired.count === 1
                ? "INVALID_OR_EXPIRED_CHALLENGE"
                : "CONCURRENT_CHALLENGE_CONFLICT",
          } satisfies ConsumeError;
        }
        if (
          challenge.failedAttempts >= AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS
        ) {
          return { kind: "ERROR", code: "TOO_MANY_ATTEMPTS" } satisfies ConsumeError;
        }
        if (
          (challenge.purpose === "SIGN_IN" ||
            challenge.purpose === "ADMIN_BOOTSTRAP") &&
          challenge.user &&
          challenge.user.status !== "ACTIVE"
        ) {
          return { kind: "ERROR", code: "ACCOUNT_DISABLED" } satisfies ConsumeError;
        }

        const key = keyring.keys.get(challenge.verifierKeyVersion);
        if (!key || key.length !== 32) {
          return { kind: "ERROR", code: "CONFIGURATION_ERROR" } satisfies ConsumeError;
        }

        let canonicalOtp: string;
        try {
          canonicalOtp = canonicalizeAuthenticationOtp(input.otp);
        } catch {
          return {
            kind: "FAILED_ATTEMPT",
            challengeId: challenge.id,
          } satisfies PendingFailedAttempt;
        }
        const matches = verifyAuthenticationOtpVerifier(
          {
            selector: challenge.selector,
            purpose: challenge.purpose,
            normalizedEmail: challenge.normalizedEmail,
            otp: canonicalOtp,
          },
          challenge.verifier,
          key
        );
        if (!matches) {
          return {
            kind: "FAILED_ATTEMPT",
            challengeId: challenge.id,
          } satisfies PendingFailedAttempt;
        }

        const consumed = await transaction.authenticationChallenge.updateMany({
          where: {
            id: challenge.id,
            status: "ACTIVE",
            failedAttempts: challenge.failedAttempts,
            expiresAt: { gt: operationNow },
          },
          data: { status: "CONSUMED", consumedAt: operationNow },
        });
        if (consumed.count !== 1) {
          return {
            kind: "ERROR",
            code: "CONCURRENT_CHALLENGE_CONFLICT",
          } satisfies ConsumeError;
        }

        const consumedChallenge =
          await transaction.authenticationChallenge.findUniqueOrThrow({
            where: { id: challenge.id },
          });
        const result = await input.onConsumed({
          transaction,
          challenge: verifiedChallenge(consumedChallenge),
        });
        return {
          kind: "CONSUMED",
          challenge: metadata(consumedChallenge),
          result,
        } satisfies ConsumeSuccess<T>;
      });

      if (outcome.kind === "ERROR") throw challengeError(outcome.code);
      if (outcome.kind === "FAILED_ATTEMPT") {
        const failedAttempt = await recordFailedAttempt(
          database,
          outcome.challengeId,
          operationNow
        );
        throw challengeError(failedAttempt.code);
      }
      return outcome;
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  return { issue, consume };
}
