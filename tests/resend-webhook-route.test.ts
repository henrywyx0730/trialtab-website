import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { Webhook } from "standardwebhooks";

import {
  RESEND_WEBHOOK_SECRET_ENV,
  createResendWebhookVerifier,
  parseResendWebhookConfiguration,
} from "../lib/identity/resend-webhook-verifier";
import {
  createResendWebhookHandler,
  projectVerifiedResendEvent,
} from "../lib/identity/resend-webhook";

const repositoryRoot = process.cwd();
const webhookSecret = `whsec_${Buffer.alloc(32, 23).toString("base64")}`;

function signedRequest(input: {
  body: string;
  eventId?: string;
  signedBody?: string;
  omit?: "id" | "timestamp" | "signature";
}) {
  const eventId = input.eventId ?? "svix-event-1";
  const timestamp = new Date();
  const signature = new Webhook(webhookSecret).sign(
    eventId,
    timestamp,
    input.signedBody ?? input.body
  );
  const headers = new Headers({ "Content-Type": "application/json" });
  if (input.omit !== "id") headers.set("svix-id", eventId);
  if (input.omit !== "timestamp") {
    headers.set("svix-timestamp", String(Math.floor(timestamp.getTime() / 1000)));
  }
  if (input.omit !== "signature") headers.set("svix-signature", signature);

  return new Request("http://localhost/api/webhooks/resend", {
    method: "POST",
    headers,
    body: input.body,
  });
}

function streamingRequest(body: string, headers: HeadersInit = {}) {
  const encoded = new TextEncoder().encode(body);
  const midpoint = Math.floor(encoded.byteLength / 2);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded.slice(0, midpoint));
      controller.enqueue(encoded.slice(midpoint));
      controller.close();
    },
  });
  return new Request("http://localhost/api/webhooks/resend", {
    method: "POST",
    headers: {
      "content-length": "1",
      "svix-id": "svix-oversized",
      "svix-timestamp": String(Math.floor(Date.now() / 1000)),
      "svix-signature": "v1,not-processed",
      ...headers,
    },
    body: stream,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}

function emailEvent(input?: {
  type?: string;
  emailId?: string;
  attemptId?: string;
}) {
  return {
    type: input?.type ?? "email.sent",
    created_at: "2026-08-26T12:00:00.000Z",
    data: {
      created_at: "2026-08-26T12:00:00.000Z",
      email_id: input?.emailId ?? "resend-email-1",
      message_id: "message-1",
      from: "NUMT <noreply@example.test>",
      to: ["member@example.test"],
      subject: "NUMT invitation",
      tags: input?.attemptId
        ? { numt_delivery_attempt_id: input.attemptId }
        : {},
    },
  };
}

test("webhook configuration is secret-only, explicit, and fail-closed", () => {
  assert.equal(RESEND_WEBHOOK_SECRET_ENV, "NUMT_RESEND_WEBHOOK_SECRET");
  assert.equal(
    parseResendWebhookConfiguration({ webhookSecret }).webhookSecret,
    webhookSecret
  );
  for (const value of [undefined, "", "   ", "not-a-webhook-secret"]) {
    assert.throws(
      () => parseResendWebhookConfiguration({ webhookSecret: value }),
      /configuration is invalid or incomplete/i
    );
  }
});

test("valid signed raw Resend event is projected and accepted", async () => {
  const calls: unknown[] = [];
  const handler = createResendWebhookHandler({
    verify: createResendWebhookVerifier({ webhookSecret }),
    async reconcile(input) {
      calls.push(input);
      return { duplicate: false, outcome: "APPLIED" };
    },
  });
  const body = JSON.stringify(emailEvent({ attemptId: "attempt-1" }), null, 2);
  const response = await handler(signedRequest({ body }));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    providerName: "resend",
    providerEventId: "svix-event-1",
    providerEventType: "email.sent",
    providerMessageId: "resend-email-1",
    deliveryAttemptId: "attempt-1",
    deliveryEffect: "ACCEPTED",
  });
});

test("bounded streaming preserves a leading UTF-8 BOM for exact signature input", async () => {
  const body = `\uFEFF${JSON.stringify(emailEvent())}`;
  let verifiedPayload = "";
  const handler = createResendWebhookHandler({
    verify(input) {
      verifiedPayload = input.payload;
      return emailEvent() as never;
    },
    async reconcile() {
      return { duplicate: false, outcome: "APPLIED" };
    },
  });

  const response = await handler(signedRequest({ body }));

  assert.equal(response.status, 200);
  assert.equal(verifiedPayload, body);
});

test("verified authentication OTP events bypass invitation reconciliation", async () => {
  let reconciliationCalls = 0;
  const handler = createResendWebhookHandler({
    verify: createResendWebhookVerifier({ webhookSecret }),
    async reconcile() { reconciliationCalls += 1; return { duplicate: false, outcome: "APPLIED" }; },
  });
  for (const [index, purpose] of ["sign_in", "admin_bootstrap"].entries()) {
    const event = emailEvent();
    event.data.subject = "Your NUMT authentication code";
    event.data.tags = { numt_auth_challenge_id: `challenge-${index + 1}`, numt_auth_purpose: purpose } as typeof event.data.tags;
    const response = await handler(signedRequest({body:JSON.stringify(event),eventId:`svix-auth-${index}`}));
    assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});
  }
  assert.equal(reconciliationCalls,0);
});

test("missing or invalid signatures and body tampering never reach reconciliation", async () => {
  let reconciliationCalls = 0;
  const handler = createResendWebhookHandler({
    verify: createResendWebhookVerifier({ webhookSecret }),
    async reconcile() {
      reconciliationCalls += 1;
      return { duplicate: false, outcome: "APPLIED" };
    },
  });
  const body = JSON.stringify(emailEvent());

  for (const omit of ["id", "timestamp", "signature"] as const) {
    const response = await handler(signedRequest({ body, omit }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Invalid webhook" });
  }

  const invalidSignature = await handler(
    new Request("http://localhost/api/webhooks/resend", {
      method: "POST",
      headers: {
        "svix-id": "svix-invalid",
        "svix-timestamp": String(Math.floor(Date.now() / 1000)),
        "svix-signature": "v1,invalid",
      },
      body,
    })
  );
  assert.equal(invalidSignature.status, 400);

  const tampered = await handler(
    signedRequest({
      signedBody: body,
      body: body.replace("resend-email-1", "resend-email-tampered"),
      eventId: "svix-tampered",
    })
  );
  assert.equal(tampered.status, 400);
  assert.equal(reconciliationCalls, 0);
});

test("oversized streaming payloads fail before signature verification or reconciliation", async () => {
  let verificationCalls = 0;
  let reconciliationCalls = 0;
  const handler = createResendWebhookHandler({
    verify() {
      verificationCalls += 1;
      return emailEvent() as never;
    },
    async reconcile() {
      reconciliationCalls += 1;
      return { duplicate: false, outcome: "APPLIED" };
    },
  });

  const response = await handler(streamingRequest("x".repeat(64 * 1024 + 1)));

  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Webhook payload too large" });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  assert.equal(verificationCalls, 0);
  assert.equal(reconciliationCalls, 0);
});

test("malformed signed payloads are bounded and webhook responses are never cached or CORS-enabled", async () => {
  const handler = createResendWebhookHandler({
    verify: createResendWebhookVerifier({ webhookSecret }),
    async reconcile() {
      assert.fail("malformed payload must not reconcile");
    },
  });
  const response = await handler(signedRequest({ body: "not-json" }));

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Invalid webhook" });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("Resend event projection maps only bounded delivery semantics", () => {
  const cases = [
    ["email.sent", "ACCEPTED"],
    ["email.delivered", "DELIVERED"],
    ["email.failed", "FAILED"],
    ["email.bounced", "FAILED"],
    ["email.suppressed", "FAILED"],
    ["email.delivery_delayed", "IGNORED"],
    ["email.complained", "IGNORED"],
    ["email.opened", "IGNORED"],
    ["email.clicked", "IGNORED"],
    ["email.scheduled", "IGNORED"],
  ] as const;

  for (const [type, expected] of cases) {
    const projected = projectVerifiedResendEvent({
      providerEventId: `svix-${type}`,
      event: emailEvent({ type, attemptId: "attempt-1" }),
    });
    assert.equal(projected.deliveryEffect, expected);
    assert.equal(projected.providerMessageId, "resend-email-1");
    assert.equal(projected.deliveryAttemptId, "attempt-1");
  }

  const failed = projectVerifiedResendEvent({
    providerEventId: "svix-failed",
    event: {
      ...emailEvent({ type: "email.failed" }),
      data: {
        ...emailEvent().data,
        failed: { reason: "  Bounded provider failure  " },
      },
    },
  });
  assert.equal(failed.failureCode, "RESEND_EMAIL_FAILED");
  assert.equal(failed.failureMessage, "Bounded provider failure");
});

test("all verified webhook outcomes share a generic acknowledgment while database errors are retryable", async () => {
  const body = JSON.stringify(emailEvent());
  const responseBodies: unknown[] = [];
  for (const result of [
    { duplicate: true, outcome: "APPLIED" as const },
    { duplicate: false, outcome: "IGNORED" as const },
    { duplicate: false, outcome: "UNMATCHED" as const },
    { duplicate: false, outcome: "CONFLICT" as const },
  ]) {
    const handler = createResendWebhookHandler({
      verify: createResendWebhookVerifier({ webhookSecret }),
      async reconcile() {
        return result;
      },
    });
    const response = await handler(signedRequest({ body }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    responseBodies.push(await response.json());
  }

  assert.deepEqual(responseBodies, [
    { ok: true },
    { ok: true },
    { ok: true },
    { ok: true },
  ]);

  const failingHandler = createResendWebhookHandler({
    verify: createResendWebhookVerifier({ webhookSecret }),
    async reconcile() {
      throw new Error("database contains private details");
    },
  });
  const response = await failingHandler(signedRequest({ body }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Webhook processing failed" });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("production route delegates only to the configured signed handler", () => {
  const route = readFileSync(
    join(repositoryRoot, "app", "api", "webhooks", "resend", "route.ts"),
    "utf8"
  );
  const serverBoundary = readFileSync(
    join(repositoryRoot, "lib", "identity", "resend-webhook.server.ts"),
    "utf8"
  );
  const handlerBoundary = readFileSync(
    join(repositoryRoot, "lib", "identity", "resend-webhook.ts"),
    "utf8"
  );

  assert.match(route, /handleConfiguredResendWebhook/);
  assert.doesNotMatch(route, /request\.json\(|JSON\.parse|webhookSecret|process\.env/);
  assert.match(serverBoundary, /import\s+["']server-only["']/);
  assert.match(handlerBoundary, /request\.body\.getReader\(\)/);
  assert.match(handlerBoundary, /RESEND_WEBHOOK_MAX_BODY_BYTES/);
  assert.doesNotMatch(handlerBoundary, /request\.(?:json|text)\(\)/);
  assert.doesNotMatch(serverBoundary, /NEXT_PUBLIC/);
});
