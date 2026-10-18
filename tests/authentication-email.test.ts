import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { formatAuthenticationOtp } from "../lib/identity/authentication-challenge";
import { renderAuthenticationOtpEmail } from "../lib/identity/authentication-email-renderer";
import {
  AUTHENTICATION_FROM_ADDRESS_ENV,
  AUTHENTICATION_CHALLENGE_TAG,
  AUTHENTICATION_IDEMPOTENCY_PREFIX,
  AUTHENTICATION_PURPOSE_TAG,
  AuthenticationEmailConfigurationError,
  authenticationEmailIdempotencyKey,
  createResendAuthenticationEmailSender,
  parseAuthenticationEmailConfiguration,
} from "../lib/identity/resend-authentication-email-sender-core";

const otp = formatAuthenticationOtp("23456789");
const expiresAt = new Date("2030-01-02T03:14:05.000Z");

test("authentication OTP renderer is purpose-specific, secret-minimal, and link-free", () => {
  const signIn = renderAuthenticationOtpEmail({
    purpose: "SIGN_IN",
    otp,
    expiresAt,
  });
  const establishment = renderAuthenticationOtpEmail({
    purpose: "ACCOUNT_ESTABLISHMENT",
    otp,
    expiresAt,
  });
  const bootstrap = renderAuthenticationOtpEmail({
    purpose: "ADMIN_BOOTSTRAP",
    otp,
    expiresAt,
  });

  assert.equal(signIn.subject, "Your TrialTab sign-in code");
  assert.equal(establishment.subject, "Your TrialTab verification code");
  assert.equal(bootstrap.subject, "Your TrialTab administrator setup code");
  for (const message of [signIn, establishment]) {
    assert.match(message.text, /TrialTab/);
    assert.doesNotMatch(message.text + message.html, /NUMT/);
    assert.match(message.text, new RegExp(otp));
    assert.match(message.html, new RegExp(otp));
    assert.match(message.text, /10 minutes/i);
    assert.match(message.text, /single[- ]use/i);
    assert.match(message.text, /did not request/i);
    assert.doesNotMatch(
      message.text + message.html,
      /https?:|magic.?link|Activation ID|TournamentIdentity|session token|ADMIN|PARTICIPANT|JUDGE|verifier|key version/i
    );
  }
  assert.match(signIn.text, /sign in/i);
  assert.doesNotMatch(signIn.text, /set up|establish|create.*account/i);
  assert.match(establishment.text, /verify.*email/i);
  assert.doesNotMatch(establishment.text, /your existing account|account already exists/i);
  assert.match(bootstrap.text, /one-time administrator setup/i);
  assert.match(bootstrap.text, /trusted TrialTab operator/i);
  assert.doesNotMatch(
    bootstrap.text + bootstrap.html,
    /bootstrap selector|tournament id|user id|session|Activation ID|membership.*granted|administrator.*granted/i
  );
  assert.throws(() =>
    renderAuthenticationOtpEmail({
      purpose: "RECOVERY" as "SIGN_IN",
      otp,
      expiresAt,
    })
  );
  assert.throws(() =>
    renderAuthenticationOtpEmail({
      purpose: "SIGN_IN",
      otp: "<script>",
      expiresAt,
    })
  );
});

test("authentication sender configuration is dedicated, explicit, and bounded", () => {
  assert.equal(AUTHENTICATION_FROM_ADDRESS_ENV, "NUMT_AUTH_FROM_ADDRESS");
  assert.deepEqual(
    parseAuthenticationEmailConfiguration({
      apiKey: " re_test ",
      fromAddress: "NUMT Auth <auth@example.test>",
    }),
    {
      apiKey: "re_test",
      fromAddress: "NUMT Auth <auth@example.test>",
    }
  );
  for (const input of [
    { apiKey: undefined, fromAddress: "auth@example.test" },
    { apiKey: "re_test", fromAddress: undefined },
    { apiKey: "re_test", fromAddress: "not-an-address" },
    {
      apiKey: "re_test",
      fromAddress: "auth@example.test\r\nBcc: attacker@example.test",
    },
  ]) {
    assert.throws(
      () => parseAuthenticationEmailConfiguration(input),
      AuthenticationEmailConfigurationError
    );
  }
});

test("authentication idempotency is stable, challenge-specific, and secret-free", () => {
  const first = authenticationEmailIdempotencyKey("challenge-1");
  assert.equal(first, `${AUTHENTICATION_IDEMPOTENCY_PREFIX}challenge-1`);
  assert.equal(authenticationEmailIdempotencyKey("challenge-1"), first);
  assert.notEqual(authenticationEmailIdempotencyKey("challenge-2"), first);
  assert.doesNotMatch(first, /@|2345|6789/);
  assert.ok(first.length <= 256);
  assert.throws(() => authenticationEmailIdempotencyKey("invalid challenge"));
});

test("Resend authentication adapter maps exact fields with isolated idempotency and tags", async () => {
  const calls: unknown[][] = [];
  const sender = createResendAuthenticationEmailSender({
    fromAddress: "NUMT Auth <auth@example.test>",
    client: {
      emails: {
        async send(...args: unknown[]) {
          calls.push(args);
          return { data: { id: "resend-auth-1" }, error: null };
        },
      },
    },
  });
  const message = {
    recipientEmail: "person@example.test",
    purpose: "SIGN_IN" as const,
    challengeId: "challenge-1",
    subject: "Your TrialTab sign-in code",
    text: `Code ${otp}`,
    html: `<p>Code ${otp}</p>`,
    idempotencyKey: "numt-auth-otp:challenge-1",
  };
  assert.deepEqual(await sender.sendOtp(message), {
    kind: "ACCEPTED",
    providerName: "resend",
    providerMessageId: "resend-auth-1",
  });
  assert.deepEqual(calls, [
    [
      {
        from: "NUMT Auth <auth@example.test>",
        to: ["person@example.test"],
        subject: message.subject,
        text: message.text,
        html: message.html,
        tags: [
          { name: AUTHENTICATION_CHALLENGE_TAG, value: "challenge-1" },
          { name: AUTHENTICATION_PURPOSE_TAG, value: "sign_in" },
        ],
      },
      { idempotencyKey: "numt-auth-otp:challenge-1" },
    ],
  ]);
  const payload = calls[0][0] as { tags: unknown };
  const metadata = JSON.stringify([payload.tags, calls[0][1]]);
  assert.doesNotMatch(metadata,new RegExp(otp));
  assert.doesNotMatch(metadata,/person@example\.test|numt_delivery_attempt_id/);

  await sender.sendOtp({
    ...message,
    purpose: "ACCOUNT_ESTABLISHMENT",
    challengeId: "challenge-2",
    idempotencyKey: "numt-auth-otp:challenge-2",
  });
  assert.deepEqual((calls[1][0] as { tags: unknown }).tags, [
    { name: AUTHENTICATION_CHALLENGE_TAG, value: "challenge-2" },
    { name: AUTHENTICATION_PURPOSE_TAG, value: "account_establishment" },
  ]);

  await sender.sendOtp({
    ...message,
    purpose: "ADMIN_BOOTSTRAP",
    challengeId: "challenge-3",
    idempotencyKey: "numt-auth-otp:challenge-3",
  });
  assert.deepEqual((calls[2][0] as { tags: unknown }).tags, [
    { name: AUTHENTICATION_CHALLENGE_TAG, value: "challenge-3" },
    { name: AUTHENTICATION_PURPOSE_TAG, value: "admin_bootstrap" },
  ]);
  assert.doesNotMatch(
    JSON.stringify((calls[2][0] as { tags: unknown }).tags),
    /bootstrap selector|admin@example|tournament|session/i
  );

  for (const client of [
    {
      emails: {
        async send() {
          return { data: null, error: { message: `Rejected ${otp}` } };
        },
      },
    },
    {
      emails: {
        async send() {
          throw new Error(`Network ${otp}`);
        },
      },
    },
  ]) {
    const result = await createResendAuthenticationEmailSender({
      fromAddress: "auth@example.test",
      client,
    }).sendOtp(message);
    assert.equal(result.kind, "FAILED");
    assert.doesNotMatch(JSON.stringify(result), new RegExp(otp));
    assert.doesNotMatch(JSON.stringify(result), /Network|Rejected/);
  }
});

test("authentication email server boundaries do not expose secrets to clients", () => {
  for (const file of [
    "resend-authentication-email-sender.server.ts",
    "authentication-email-delivery-service.server.ts",
  ]) {
    assert.match(
      readFileSync(`lib/identity/${file}`, "utf8"),
      /^import "server-only";/
    );
  }
  const source = readFileSync(
    "lib/identity/resend-authentication-email-sender.server.ts",
    "utf8"
  );
  assert.doesNotMatch(source, /NEXT_PUBLIC|NUMT_INVITATION_FROM_ADDRESS/);
});
