import type { AuthenticationChallengePurpose } from "./authentication-challenge";
import type { PrismaClient } from "@/app/generated/prisma/client";
import {
  AuthenticationChallengeError,
  type AuthenticationChallengeMetadata,
  type createAuthenticationChallengeLifecycleService,
} from "./authentication-challenge-lifecycle";
import type {
  AuthenticationEmailSendResult,
  AuthenticationEmailSender,
} from "./authentication-email";
import { renderAuthenticationOtpEmail } from "./authentication-email-renderer";
import { authenticationEmailIdempotencyKey } from "./resend-authentication-email-sender-core";
import { normalizeAuthenticationEmail } from "./user-email";

export type AuthenticationEmailDeliveryErrorCode =
  | "INVALID_EMAIL"
  | "EMAIL_NOT_VERIFIED"
  | "EMAIL_ALREADY_VERIFIED"
  | "ACCOUNT_DISABLED"
  | "CONFIGURATION_ERROR"
  | "CHALLENGE_ISSUANCE_FAILED";

const messages: Record<AuthenticationEmailDeliveryErrorCode, string> = {
  INVALID_EMAIL: "Authentication email is invalid.",
  EMAIL_NOT_VERIFIED: "A verified authentication email is required.",
  EMAIL_ALREADY_VERIFIED: "The authentication email is already verified.",
  ACCOUNT_DISABLED: "The account is disabled.",
  CONFIGURATION_ERROR: "Authentication email delivery is unavailable.",
  CHALLENGE_ISSUANCE_FAILED: "Authentication challenge issuance failed.",
};

export class AuthenticationEmailDeliveryError extends Error {
  constructor(readonly code: AuthenticationEmailDeliveryErrorCode) {
    super(messages[code]);
    this.name = "AuthenticationEmailDeliveryError";
  }
}

type ChallengeService = Pick<
  ReturnType<typeof createAuthenticationChallengeLifecycleService>,
  "issue"
>;

function mapChallengeError(error: unknown): never {
  if (error instanceof AuthenticationChallengeError) {
    if (
      error.code === "EMAIL_NOT_VERIFIED" ||
      error.code === "EMAIL_ALREADY_VERIFIED" ||
      error.code === "ACCOUNT_DISABLED"
    ) {
      throw new AuthenticationEmailDeliveryError(error.code);
    }
    if (error.code === "CONFIGURATION_ERROR") {
      throw new AuthenticationEmailDeliveryError("CONFIGURATION_ERROR");
    }
  }
  throw new AuthenticationEmailDeliveryError("CHALLENGE_ISSUANCE_FAILED");
}

function safeChallenge(challenge: AuthenticationChallengeMetadata) {
  return {
    id: challenge.id,
    selector: challenge.selector,
    purpose: challenge.purpose,
    expiresAt: challenge.expiresAt,
  };
}

function failedSender(): AuthenticationEmailSendResult {
  return {
    kind: "FAILED",
    providerName: "email-provider",
    failureCode: "EMAIL_SENDER_FAILED",
    failureMessage: "Authentication email sender failed.",
  };
}

export function createAuthenticationEmailDeliveryService(options: {
  database: PrismaClient;
  challenges: ChallengeService;
  getSender: () => AuthenticationEmailSender;
}) {
  async function issueForDelivery(input: {
    purpose: AuthenticationChallengePurpose;
    email: string;
    now?: Date;
  }) {
    let normalized;
    try {
      normalized = normalizeAuthenticationEmail(input.email);
    } catch {
      throw new AuthenticationEmailDeliveryError("INVALID_EMAIL");
    }

    let issued;
    try {
      issued = await options.challenges.issue({
        purpose: input.purpose,
        normalizedEmail: normalized.normalizedEmail,
        ...(input.now ? { now: input.now } : {}),
      });
    } catch (error) {
      return mapChallengeError(error);
    }

    let recipientEmail = normalized.displayEmail;
    if (input.purpose === "SIGN_IN") {
      const verifiedEmail = await options.database.userEmail.findUnique({
        where: { normalizedEmail: normalized.normalizedEmail },
        select: { displayEmail: true },
      });
      if (!verifiedEmail) {
        throw new AuthenticationEmailDeliveryError("CHALLENGE_ISSUANCE_FAILED");
      }
      try {
        const storedEmail = normalizeAuthenticationEmail(
          verifiedEmail.displayEmail
        );
        if (storedEmail.normalizedEmail !== normalized.normalizedEmail) {
          throw new Error("Stored authentication email is inconsistent.");
        }
        recipientEmail = storedEmail.displayEmail;
      } catch {
        throw new AuthenticationEmailDeliveryError(
          "CHALLENGE_ISSUANCE_FAILED"
        );
      }
    }

    const rendered = renderAuthenticationOtpEmail({
      purpose: input.purpose,
      otp: issued.otp,
      expiresAt: issued.challenge.expiresAt,
    });
    return {
      challenge: safeChallenge(issued.challenge),
      async deliver(): Promise<AuthenticationEmailSendResult> {
        try {
          return await options.getSender().sendOtp({
            recipientEmail,
            purpose: input.purpose,
            challengeId: issued.challenge.id,
            ...rendered,
            idempotencyKey: authenticationEmailIdempotencyKey(
              issued.challenge.id
            ),
          });
        } catch {
          return failedSender();
        }
      },
    };
  }

  return {
    issueForDelivery,
    async issueAndSend(input: {
      purpose: AuthenticationChallengePurpose;
      email: string;
      now?: Date;
    }) {
      const issued = await issueForDelivery(input);
      const delivery = await issued.deliver();
      return {
        kind: delivery.kind,
        challenge: issued.challenge,
        delivery,
      };
    },
  };
}
