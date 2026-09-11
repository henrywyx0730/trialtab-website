import { handleConfiguredResendWebhook } from "@/lib/identity/resend-webhook.server";

export const runtime = "nodejs";

export const POST = handleConfiguredResendWebhook;
