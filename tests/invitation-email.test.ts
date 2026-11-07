import assert from "node:assert/strict";
import test from "node:test";

import {
  buildActivationUrl,
  renderActivationInvitation,
} from "../lib/identity/invitation-email-renderer";
import {
  InvitationEmailConfigurationError,
  parseInvitationEmailConfiguration,
  createResendInvitationEmailSender,
} from "../lib/identity/resend-invitation-email-sender-core";

const activationId = "N1-2345-6789-BCDF-GHJK-MNPQ-RSTW-XYZ2";
const expiresAt = new Date("2026-09-15T12:00:00.000Z");

test("invitation configuration is explicit, trusted, and server-oriented", () => {
  assert.deepEqual(
    parseInvitationEmailConfiguration({
      apiKey: "re_test_key",
      fromAddress: "NUMT <noreply@example.test>",
      applicationOrigin: "https://tab.numt.example/",
    }),
    {
      apiKey: "re_test_key",
      fromAddress: "NUMT <noreply@example.test>",
      applicationOrigin: "https://tab.numt.example",
    }
  );

  const invalidConfigurations = [
    { apiKey: undefined, fromAddress: "noreply@example.test", applicationOrigin: "https://tab.numt.example" },
    { apiKey: "re_test", fromAddress: "not-an-address", applicationOrigin: "https://tab.numt.example" },
    { apiKey: "re_test", fromAddress: "noreply@example.test\r\nBcc: attacker@example.test", applicationOrigin: "https://tab.numt.example" },
    { apiKey: "re_test", fromAddress: "noreply@example.test", applicationOrigin: "http://tab.numt.example" },
    { apiKey: "re_test", fromAddress: "noreply@example.test", applicationOrigin: "https://tab.numt.example/path" },
    { apiKey: "re_test", fromAddress: "noreply@example.test", applicationOrigin: "https://user:pass@tab.numt.example" },
  ];

  for (const input of invalidConfigurations) {
    assert.throws(
      () => parseInvitationEmailConfiguration(input),
      InvitationEmailConfigurationError
    );
  }

  assert.equal(
    parseInvitationEmailConfiguration({
      apiKey: "re_test",
      fromAddress: "noreply@example.test",
      applicationOrigin: "http://localhost:3000",
    }).applicationOrigin,
    "http://localhost:3000"
  );
});

test("activation links use the trusted origin and fragment token transport", () => {
  const url = buildActivationUrl("https://tab.numt.example", activationId);

  assert.equal(
    url,
    `https://tab.numt.example/activate#id=${encodeURIComponent(activationId)}`
  );
  assert.equal(new URL(url).search, "");
  assert.equal(new URL(url).hash.startsWith("#id="), true);
});

test("participant and judge invitation rendering is complete and HTML-safe", () => {
  const participant = renderActivationInvitation({
    applicationOrigin: "https://tab.numt.example",
    activationId,
    expiresAt,
    identity: {
      type: "PARTICIPANT",
      tournamentName: "NUMT <Summer>\r\nBcc: unwanted@example.test",
      personName: "Alice & Bob",
      teamDisplay: "Team 5 - Objection Overruled",
    },
  });
  const judge = renderActivationInvitation({
    applicationOrigin: "https://tab.numt.example",
    activationId,
    expiresAt,
    identity: {
      type: "JUDGE",
      tournamentName: "NUMT Summer",
      personName: "Judge Rivera",
    },
  });

  for (const message of [participant, judge]) {
    assert.match(message.subject, /TrialTab invitation/);
    assert.match(message.text, new RegExp(activationId));
    assert.match(message.html, new RegExp(activationId));
    assert.match(message.text, /temporary/i);
    assert.match(message.text, /do not forward or share/i);
    assert.match(message.text, /not intended for you/i);
    assert.match(message.text, /September 15, 2026/i);
    assert.match(message.text, /\/activate#id=/);
    assert.doesNotMatch(message.text, /verifier|ciphertext|internal id/i);
    assert.doesNotMatch(message.html, /verifier|ciphertext|internal id/i);
  }

  assert.match(participant.text, /Participant/);
  assert.match(participant.text, /TrialTab invitation/);
  assert.match(participant.text, /Team 5 - Objection Overruled/);
  assert.match(judge.text, /Judge/);
  assert.match(judge.subject, /NUMT Summer/);
  assert.doesNotMatch(judge.text, /Team /);
  assert.match(participant.html, /NUMT &lt;Summer&gt;/);
  assert.match(participant.html, /Alice &amp; Bob/);
  assert.doesNotMatch(participant.html, /NUMT <Summer>/);
  assert.doesNotMatch(participant.subject, /[\r\n]/);
  assert.doesNotMatch(participant.subject, /Bcc:/);
});

test("Resend mapping uses one idempotent request and bounded provider results", async () => {
  const calls: unknown[][] = [];
  const acceptedSender = createResendInvitationEmailSender({
    fromAddress: "NUMT <noreply@example.test>",
    client: {
      emails: {
        async send(...args: unknown[]) {
          calls.push(args);
          return { data: { id: "resend-message-1" }, error: null };
        },
      },
    },
  });
  const message = {
    recipientEmail: "alice@example.test",
    subject: "TrialTab invitation",
    text: "Plain text",
    html: "<p>HTML</p>",
    idempotencyKey: "delivery-attempt-1",
  };

  assert.deepEqual(await acceptedSender.sendInvitation(message), {
    kind: "ACCEPTED",
    providerName: "resend",
    providerMessageId: "resend-message-1",
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    {
      from: "NUMT <noreply@example.test>",
      to: ["alice@example.test"],
      subject: "TrialTab invitation",
      text: "Plain text",
      html: "<p>HTML</p>",
      tags: [
        {
          name: "numt_delivery_attempt_id",
          value: "delivery-attempt-1",
        },
      ],
    },
    { idempotencyKey: "delivery-attempt-1" },
  ]);

  const rejectedSender = createResendInvitationEmailSender({
    fromAddress: "noreply@example.test",
    client: {
      emails: {
        async send() {
          return {
            data: null,
            error: {
              name: "validation_error",
              message: `Provider rejected ${activationId}`,
            },
          };
        },
      },
    },
  });
  const failed = await rejectedSender.sendInvitation(message);

  assert.deepEqual(failed, {
    kind: "FAILED",
    providerName: "resend",
    failureCode: "RESEND_REJECTED",
    failureMessage: "Resend rejected the invitation email.",
  });
  assert.doesNotMatch(JSON.stringify(failed), new RegExp(activationId));

  const throwingSender = createResendInvitationEmailSender({
    fromAddress: "noreply@example.test",
    client: {
      emails: {
        async send() {
          throw new Error(`Network failure for ${activationId}`);
        },
      },
    },
  });
  const thrownFailure = await throwingSender.sendInvitation(message);

  assert.deepEqual(thrownFailure, {
    kind: "FAILED",
    providerName: "resend",
    failureCode: "RESEND_REQUEST_FAILED",
    failureMessage: "Resend could not accept the invitation email.",
  });
  assert.doesNotMatch(JSON.stringify(thrownFailure), new RegExp(activationId));
});

test("invitation email has one Accept invitation action and no separate Activation ID", () => {
  const message = renderActivationInvitation({
    applicationOrigin: "https://tab.numt.example",
    activationId,
    expiresAt: new Date("2026-09-15T12:00:00.000Z"),
    identity: { type: "JUDGE", tournamentName: "NUMT Summer", personName: "Judge Person" },
  });
  assert.equal(message.html.match(/<a\s/gu)?.length, 1);
  assert.match(message.html, />Accept invitation<\/a>/u);
  assert.match(message.text, /^Accept invitation: https:\/\/tab\.numt\.example\/activate#id=/mu);
  assert.doesNotMatch(message.text, /Activation ID/u);
  assert.doesNotMatch(message.html, /Activation ID/u);
  assert.match(message.text, /works once/u);
  assert.doesNotMatch(message.text, /UTC UTC/u);
});
