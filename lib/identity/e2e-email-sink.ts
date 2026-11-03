import { constants, closeSync, fstatSync, lstatSync, openSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { resolveApplicationModeConfiguration } from "@/lib/application-mode";

import type { AuthenticationEmailSender } from "./authentication-email";
import type { InvitationEmailSender } from "./invitation-email";

const CONFIGURATION_ERROR = "Browser email sink configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

function reject(): never {
  throw new Error(CONFIGURATION_ERROR);
}

function ownedMode(path: string, mode: number) {
  const status = lstatSync(path);
  const currentUser = process.getuid?.();
  return (
    !status.isSymbolicLink() &&
    (currentUser === undefined || status.uid === currentUser) &&
    (status.mode & 0o777) === mode
  );
}

function resolveSinkPath(environment: Environment) {
  const sinkPath = environment.TRIALTAB_E2E_EMAIL_SINK_PATH?.trim();
  if (!sinkPath) return null;
  const mode = resolveApplicationModeConfiguration(environment);
  const resolved = resolve(sinkPath);
  const fromTemporaryRoot = relative(resolve(tmpdir()), resolved);
  if (
    environment.NODE_ENV !== "development" ||
    mode.deployed ||
    mode.mode !== "beta" ||
    mode.dataPartition !== "beta" ||
    mode.currentOrigin !== "http://127.0.0.1:3417" ||
    mode.betaOrigin !== "http://127.0.0.1:3417" ||
    mode.officialOrigin !== "http://127.0.0.1:3418" ||
    !isAbsolute(sinkPath) ||
    (fromTemporaryRoot === "" || fromTemporaryRoot.startsWith("..")) ||
    !ownedMode(dirname(resolved), 0o700) ||
    !ownedMode(resolved, 0o600)
  ) {
    reject();
  }
  return resolved;
}

function append(path: string, value: unknown) {
  if (!ownedMode(dirname(path), 0o700) || !ownedMode(path, 0o600)) reject();
  const descriptor = openSync(
    path,
    constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW
  );
  try {
    const status = fstatSync(descriptor);
    const currentUser = process.getuid?.();
    if (
      !status.isFile() ||
      (currentUser !== undefined && status.uid !== currentUser) ||
      (status.mode & 0o777) !== 0o600
    ) {
      reject();
    }
    writeSync(descriptor, `${JSON.stringify(value)}\n`, undefined, "utf8");
  } finally {
    closeSync(descriptor);
  }
}

function testRecipient(recipientEmail: string) {
  if (!/^[a-z0-9._+-]+@example\.test$/iu.test(recipientEmail)) reject();
  return recipientEmail;
}

export function createE2eAuthenticationEmailSender(
  environment: Environment
): AuthenticationEmailSender | null {
  const path = resolveSinkPath(environment);
  if (!path) return null;
  return {
    async sendOtp(message) {
      append(path, {
        kind: "authentication",
        recipientEmail: testRecipient(message.recipientEmail),
        purpose: message.purpose,
        subject: message.subject,
        text: message.text,
      });
      return {
        kind: "ACCEPTED",
        providerName: "trialtab-e2e-sink",
        providerMessageId: null,
      };
    },
  };
}

export function createE2eInvitationEmailSender(
  environment: Environment
): InvitationEmailSender | null {
  const path = resolveSinkPath(environment);
  if (!path) return null;
  return {
    async sendInvitation(message) {
      append(path, {
        kind: "invitation",
        recipientEmail: testRecipient(message.recipientEmail),
        subject: message.subject,
        text: message.text,
      });
      return {
        kind: "ACCEPTED",
        providerName: "trialtab-e2e-sink",
        providerMessageId: null,
      };
    },
  };
}
