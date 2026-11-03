import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  createE2eAuthenticationEmailSender,
  createE2eInvitationEmailSender,
} from "../lib/identity/e2e-email-sink";

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "trialtab-e2e-email-"));
  chmodSync(directory, 0o700);
  const path = join(directory, "messages.jsonl");
  writeFileSync(path, "", { mode: 0o600 });
  return { directory, path };
}

function environment(path: string) {
  return {
    NODE_ENV: "development",
    TRIALTAB_APPLICATION_MODE: "beta",
    TRIALTAB_DATA_PARTITION: "beta",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "http://127.0.0.1:3418",
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "http://127.0.0.1:3417",
    NUMT_PUBLIC_APP_ORIGIN: "http://127.0.0.1:3417",
    TRIALTAB_E2E_EMAIL_SINK_PATH: path,
  };
}

test("the browser email sink accepts only isolated local Beta configuration", async () => {
  const temporary = fixture();
  try {
    assert.ok(createE2eAuthenticationEmailSender(environment(temporary.path)));
    for (const override of [
      { TRIALTAB_APPLICATION_MODE: "official" },
      { TRIALTAB_DATA_PARTITION: "official" },
      { NODE_ENV: "production" },
      { VERCEL: "1" },
      { NUMT_PUBLIC_APP_ORIGIN: "https://trialtab.org" },
    ]) {
      assert.throws(() =>
        createE2eAuthenticationEmailSender({
          ...environment(temporary.path),
          ...override,
        })
      );
    }
  } finally {
    rmSync(temporary.directory, { recursive: true, force: true });
  }
});

test("the browser email sink records only test messages in its protected file", async () => {
  const temporary = fixture();
  try {
    const authentication = createE2eAuthenticationEmailSender(
      environment(temporary.path)
    );
    const invitation = createE2eInvitationEmailSender(environment(temporary.path));
    assert.ok(authentication && invitation);
    await authentication.sendOtp({
      recipientEmail: "judge@example.test",
      purpose: "SIGN_IN",
      challengeId: "challenge",
      subject: "Sign in",
      text: "Code ABCD-2345",
      html: "<p>Code</p>",
      idempotencyKey: "auth",
    });
    await invitation.sendInvitation({
      recipientEmail: "invite@example.test",
      subject: "Invitation",
      text: "https://example.test/activate#secret",
      html: "<p>Invitation</p>",
      idempotencyKey: "invite",
    });
    const messages = readFileSync(temporary.path, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(messages.map(({ kind }) => kind), [
      "authentication",
      "invitation",
    ]);
    await assert.rejects(() =>
      createE2eInvitationEmailSender(environment(temporary.path))!.sendInvitation({
        recipientEmail: "person@example.com",
        subject: "no",
        text: "no",
        html: "no",
        idempotencyKey: "no",
      })
    );
  } finally {
    rmSync(temporary.directory, { recursive: true, force: true });
  }
});
