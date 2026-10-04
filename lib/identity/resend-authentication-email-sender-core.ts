import type {
  AuthenticationEmailMessage,
  AuthenticationEmailSender,
} from "./authentication-email";

export const RESEND_API_KEY_ENV = "NUMT_RESEND_API_KEY";
export const AUTHENTICATION_FROM_ADDRESS_ENV = "NUMT_AUTH_FROM_ADDRESS";
export const AUTHENTICATION_CHALLENGE_TAG = "numt_auth_challenge_id";
export const AUTHENTICATION_PURPOSE_TAG = "numt_auth_purpose";
export const AUTHENTICATION_IDEMPOTENCY_PREFIX = "numt-auth-otp:";

export class AuthenticationEmailConfigurationError extends Error {
  constructor() {
    super("Authentication email configuration is invalid or incomplete.");
    this.name = "AuthenticationEmailConfigurationError";
  }
}

type ResendClientLike = {
  emails: {
    send(
      payload: {
        from: string;
        to: string[];
        subject: string;
        text: string;
        html: string;
        tags: { name: string; value: string }[];
      },
      options: { idempotencyKey: string }
    ): Promise<{ data: { id: string } | null; error: unknown | null }>;
  };
};

function configurationError(): never {
  throw new AuthenticationEmailConfigurationError();
}

function required(value: string | undefined) {
  const normalized = value?.trim();
  if (!normalized) configurationError();
  return normalized;
}

function validateFromAddress(value: string) {
  if (/[\r\n]/.test(value)) configurationError();
  const namedAddress = value.match(/^.+\s<([^<>]+)>$/);
  const email = namedAddress?.[1] ?? value;
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) {
    configurationError();
  }
  return value;
}

export function parseAuthenticationEmailConfiguration(input: {
  apiKey?: string;
  fromAddress?: string;
}) {
  return {
    apiKey: required(input.apiKey),
    fromAddress: validateFromAddress(required(input.fromAddress)),
  };
}

export function authenticationEmailIdempotencyKey(challengeId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(challengeId)) {
    throw new Error("Authentication challenge identifier is invalid.");
  }
  return `${AUTHENTICATION_IDEMPOTENCY_PREFIX}${challengeId}`;
}

function purposeTag(message: AuthenticationEmailMessage) {
  if (message.purpose === "SIGN_IN") return "sign_in";
  if (message.purpose === "ACCOUNT_ESTABLISHMENT") {
    return "account_establishment";
  }
  if (message.purpose === "ADMIN_BOOTSTRAP") return "admin_bootstrap";
  throw new Error("Authentication email purpose is invalid.");
}

export function createResendAuthenticationEmailSender(options: {
  client: ResendClientLike;
  fromAddress: string;
}): AuthenticationEmailSender {
  return {
    async sendOtp(message) {
      try {
        if (
          message.idempotencyKey !==
          authenticationEmailIdempotencyKey(message.challengeId)
        ) {
          throw new Error("Authentication email idempotency key is invalid.");
        }
        const response = await options.client.emails.send(
          {
            from: options.fromAddress,
            to: [message.recipientEmail],
            subject: message.subject,
            text: message.text,
            html: message.html,
            tags: [
              { name: AUTHENTICATION_CHALLENGE_TAG, value: message.challengeId },
              { name: AUTHENTICATION_PURPOSE_TAG, value: purposeTag(message) },
            ],
          },
          { idempotencyKey: message.idempotencyKey }
        );
        if (response.error || !response.data?.id) {
          return {
            kind: "FAILED" as const,
            providerName: "resend",
            failureCode: "RESEND_REJECTED",
            failureMessage: "Resend rejected the authentication email.",
          };
        }
        return {
          kind: "ACCEPTED" as const,
          providerName: "resend",
          providerMessageId: response.data.id,
        };
      } catch {
        return {
          kind: "FAILED" as const,
          providerName: "resend",
          failureCode: "RESEND_REQUEST_FAILED",
          failureMessage: "Resend could not accept the authentication email.",
        };
      }
    },
  };
}
