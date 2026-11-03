import { readFileSync } from "node:fs";

import { expect } from "@playwright/test";

type AuthenticationMessage = Readonly<{
  kind: "authentication";
  recipientEmail: string;
  purpose: "SIGN_IN" | "ACCOUNT_ESTABLISHMENT" | "ADMIN_BOOTSTRAP";
  text: string;
}>;

type InvitationMessage = Readonly<{
  kind: "invitation";
  recipientEmail: string;
  text: string;
}>;

type E2eEmailMessage = AuthenticationMessage | InvitationMessage;

function sinkPath() {
  const path = process.env.TRIALTAB_E2E_EMAIL_SINK_PATH;
  if (!path) throw new Error("TrialTab E2E email sink is required.");
  return path;
}

export function readE2eEmailMessages(): E2eEmailMessage[] {
  const content = readFileSync(sinkPath(), "utf8").trim();
  if (!content) return [];
  return content.split("\n").map((line) => JSON.parse(line) as E2eEmailMessage);
}

export function e2eEmailMessageCount() {
  return readE2eEmailMessages().length;
}

export async function waitForAuthenticationOtp(input: {
  recipientEmail: string;
  purpose: AuthenticationMessage["purpose"];
  after: number;
}) {
  let message: AuthenticationMessage | undefined;
  await expect
    .poll(() => {
      message = readE2eEmailMessages()
        .slice(input.after)
        .find(
          (candidate): candidate is AuthenticationMessage =>
            candidate.kind === "authentication" &&
            candidate.recipientEmail === input.recipientEmail &&
            candidate.purpose === input.purpose
        );
      return Boolean(message);
    })
    .toBe(true);
  const otp = message?.text.match(/\b[A-Z2-9]{4}-[A-Z2-9]{4}\b/u)?.[0];
  if (!otp) throw new Error("E2E authentication message did not contain an OTP.");
  return otp;
}

export async function waitForActivationUrl(input: {
  recipientEmail: string;
  after: number;
}) {
  let message: InvitationMessage | undefined;
  await expect
    .poll(() => {
      message = readE2eEmailMessages()
        .slice(input.after)
        .find(
          (candidate): candidate is InvitationMessage =>
            candidate.kind === "invitation" &&
            candidate.recipientEmail === input.recipientEmail
        );
      return Boolean(message);
    })
    .toBe(true);
  const url = message?.text.match(/https?:\/\/[^\s]+/u)?.[0];
  if (!url) throw new Error("E2E invitation message did not contain an activation URL.");
  return url;
}
