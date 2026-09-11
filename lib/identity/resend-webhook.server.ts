import "server-only";

import { invitationDeliveryReconciliationService } from "./invitation-delivery-reconciliation-service.server";
import { createResendWebhookHandler } from "./resend-webhook";
import {
  RESEND_WEBHOOK_SECRET_ENV,
  createResendWebhookVerifier,
  parseResendWebhookConfiguration,
} from "./resend-webhook-verifier";

export async function handleConfiguredResendWebhook(request: Request) {
  let webhookSecret: string;
  try {
    webhookSecret = parseResendWebhookConfiguration({
      webhookSecret: process.env[RESEND_WEBHOOK_SECRET_ENV],
    }).webhookSecret;
  } catch {
    return Response.json(
      { error: "Webhook processing failed" },
      { status: 500 }
    );
  }

  return createResendWebhookHandler({
    verify: createResendWebhookVerifier({ webhookSecret }),
    reconcile: invitationDeliveryReconciliationService.reconcile,
  })(request);
}
