import type {
  InvitationEmailMessage,
  InvitationEmailSender,
} from "./invitation-email";

export const RESEND_API_KEY_ENV = "NUMT_RESEND_API_KEY";
export const INVITATION_FROM_ADDRESS_ENV = "NUMT_INVITATION_FROM_ADDRESS";
export const PUBLIC_APP_ORIGIN_ENV = "NUMT_PUBLIC_APP_ORIGIN";
export const RESEND_DELIVERY_ATTEMPT_TAG = "numt_delivery_attempt_id";

export type InvitationEmailConfiguration = {
  apiKey: string;
  fromAddress: string;
  applicationOrigin: string;
};

export class InvitationEmailConfigurationError extends Error {
  constructor() {
    super("Invitation email configuration is invalid or incomplete.");
    this.name = "InvitationEmailConfigurationError";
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
    ): Promise<{
      data: { id: string } | null;
      error: unknown | null;
    }>;
  };
};

function configurationError(): never {
  throw new InvitationEmailConfigurationError();
}

function normalizeRequired(value: string | undefined) {
  const normalized = value?.trim();
  if (!normalized) configurationError();
  return normalized;
}

function isEmailAddress(value: string) {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

function validateFromAddress(value: string) {
  if (/[\r\n]/.test(value)) configurationError();
  const namedAddress = value.match(/^.+\s<([^<>]+)>$/);
  const email = namedAddress?.[1] ?? value;
  if (!isEmailAddress(email)) configurationError();
  return value;
}

function validateApplicationOrigin(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return configurationError();
  }

  const localHttp =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !localHttp) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  ) {
    return configurationError();
  }
  return url.origin;
}

export function parseInvitationEmailConfiguration(input: {
  apiKey?: string;
  fromAddress?: string;
  applicationOrigin?: string;
}): InvitationEmailConfiguration {
  return {
    apiKey: normalizeRequired(input.apiKey),
    fromAddress: validateFromAddress(normalizeRequired(input.fromAddress)),
    applicationOrigin: validateApplicationOrigin(
      normalizeRequired(input.applicationOrigin)
    ),
  };
}

export function createResendInvitationEmailSender(options: {
  client: ResendClientLike;
  fromAddress: string;
}): InvitationEmailSender {
  return {
    async sendInvitation(message: InvitationEmailMessage) {
      try {
        const response = await options.client.emails.send(
          {
            from: options.fromAddress,
            to: [message.recipientEmail],
            subject: message.subject,
            text: message.text,
            html: message.html,
            tags: [
              {
                name: RESEND_DELIVERY_ATTEMPT_TAG,
                value: message.idempotencyKey,
              },
            ],
          },
          { idempotencyKey: message.idempotencyKey }
        );

        if (response.error || !response.data?.id) {
          return {
            kind: "FAILED" as const,
            providerName: "resend",
            failureCode: "RESEND_REJECTED",
            failureMessage: "Resend rejected the invitation email.",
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
          failureMessage: "Resend could not accept the invitation email.",
        };
      }
    },
  };
}
