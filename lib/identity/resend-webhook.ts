import type {
  ProviderDeliveryEvent,
  ProviderDeliveryReconciliationResult,
} from "./invitation-delivery-reconciliation";
import type {
  ResendWebhookHeaders,
  ResendWebhookVerifier,
} from "./resend-webhook-verifier";
import { RESEND_DELIVERY_ATTEMPT_TAG } from "./resend-invitation-email-sender-core";
import { AUTHENTICATION_CHALLENGE_TAG } from "./resend-authentication-email-sender-core";

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null
    ? (value as UnknownRecord)
    : null;
}

function boundedString(value: unknown, maximum: number) {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized ? normalized.slice(0, maximum) : undefined;
}

function failureDetails(eventType: string, data: UnknownRecord) {
  if (eventType === "email.failed") {
    const failed = record(data.failed);
    return {
      failureCode: "RESEND_EMAIL_FAILED",
      failureMessage: boundedString(failed?.reason, 1000),
    };
  }
  if (eventType === "email.bounced") {
    const bounce = record(data.bounce);
    return {
      failureCode: "RESEND_EMAIL_BOUNCED",
      failureMessage: boundedString(bounce?.message, 1000),
    };
  }
  if (eventType === "email.suppressed") {
    const suppressed = record(data.suppressed);
    return {
      failureCode: "RESEND_EMAIL_SUPPRESSED",
      failureMessage: boundedString(suppressed?.message, 1000),
    };
  }
  return {};
}

function deliveryEffect(eventType: string): ProviderDeliveryEvent["deliveryEffect"] {
  if (eventType === "email.sent") return "ACCEPTED";
  if (eventType === "email.delivered") return "DELIVERED";
  if (
    eventType === "email.failed" ||
    eventType === "email.bounced" ||
    eventType === "email.suppressed"
  ) {
    return "FAILED";
  }
  return "IGNORED";
}

function isAuthenticationOtpEvent(event: unknown) {
  const data = record(record(event)?.data);
  const tags = record(data?.tags);
  return boundedString(tags?.[AUTHENTICATION_CHALLENGE_TAG], 128) !== undefined;
}

export function projectVerifiedResendEvent(input: {
  providerEventId: string;
  event: unknown;
}): ProviderDeliveryEvent {
  const event = record(input.event);
  const data = record(event?.data) ?? {};
  const tags = record(data.tags);
  const providerEventType = boundedString(event?.type, 100) ?? "unknown";
  const providerMessageId = boundedString(data.email_id, 255);
  const deliveryAttemptId = boundedString(
    tags?.[RESEND_DELIVERY_ATTEMPT_TAG],
    255
  );

  return {
    providerName: "resend",
    providerEventId: input.providerEventId,
    providerEventType,
    ...(providerMessageId ? { providerMessageId } : {}),
    ...(deliveryAttemptId ? { deliveryAttemptId } : {}),
    deliveryEffect: deliveryEffect(providerEventType),
    ...failureDetails(providerEventType, data),
  };
}

function webhookHeaders(request: Request): ResendWebhookHeaders | null {
  const id = request.headers.get("svix-id")?.trim();
  const timestamp = request.headers.get("svix-timestamp")?.trim();
  const signature = request.headers.get("svix-signature")?.trim();
  return id && timestamp && signature ? { id, timestamp, signature } : null;
}

export function createResendWebhookHandler(options: {
  verify: ResendWebhookVerifier;
  reconcile: (
    input: ProviderDeliveryEvent
  ) => Promise<ProviderDeliveryReconciliationResult>;
}) {
  return async (request: Request): Promise<Response> => {
    const headers = webhookHeaders(request);
    if (!headers) {
      return Response.json({ error: "Invalid webhook" }, { status: 400 });
    }

    const payload = await request.text();
    let verifiedEvent: unknown;
    try {
      verifiedEvent = options.verify({ payload, headers });
    } catch {
      return Response.json({ error: "Invalid webhook" }, { status: 400 });
    }

    try {
      if (isAuthenticationOtpEvent(verifiedEvent)) {
        return Response.json({ ok: true });
      }
      await options.reconcile(
        projectVerifiedResendEvent({
          providerEventId: headers.id,
          event: verifiedEvent,
        })
      );
      return Response.json({ ok: true });
    } catch {
      return Response.json(
        { error: "Webhook processing failed" },
        { status: 500 }
      );
    }
  };
}
