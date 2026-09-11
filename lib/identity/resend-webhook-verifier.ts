import { Resend, type WebhookEventPayload } from "resend";

export const RESEND_WEBHOOK_SECRET_ENV = "NUMT_RESEND_WEBHOOK_SECRET";

export type ResendWebhookHeaders = {
  id: string;
  timestamp: string;
  signature: string;
};

export type ResendWebhookVerificationInput = {
  payload: string;
  headers: ResendWebhookHeaders;
};

export type ResendWebhookVerifier = (
  input: ResendWebhookVerificationInput
) => WebhookEventPayload;

export class ResendWebhookConfigurationError extends Error {
  constructor() {
    super("Resend webhook configuration is invalid or incomplete.");
    this.name = "ResendWebhookConfigurationError";
  }
}

export function parseResendWebhookConfiguration(input: {
  webhookSecret?: string;
}) {
  const webhookSecret = input.webhookSecret?.trim();
  if (
    !webhookSecret ||
    !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(webhookSecret)
  ) {
    throw new ResendWebhookConfigurationError();
  }
  return { webhookSecret };
}

export function createResendWebhookVerifier(options: {
  webhookSecret: string;
  client?: Pick<Resend, "webhooks">;
}): ResendWebhookVerifier {
  const configuration = parseResendWebhookConfiguration(options);
  // The SDK constructor requires an API key, but webhook verification uses only
  // the separately configured signing secret and performs no API request.
  const client = options.client ?? new Resend("re_webhook_verification_only");

  return (input) =>
    client.webhooks.verify({
      payload: input.payload,
      headers: input.headers,
      webhookSecret: configuration.webhookSecret,
    });
}
