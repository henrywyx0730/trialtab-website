import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { parseActivationEncryptionKeyring } from "../lib/identity/activation-credential";
import { createActivationCredentialLifecycleService } from "../lib/identity/activation-credential-lifecycle";
import type {
  InvitationEmailMessage,
  InvitationEmailSendResult,
  InvitationEmailSender,
} from "../lib/identity/invitation-email";
import { createInvitationDeliveryTrackingService } from "../lib/identity/invitation-delivery-tracking";
import {
  InvitationSendingError,
  createInvitationSendingService,
  type InvitationSendingErrorCode,
} from "../lib/identity/invitation-sending";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const day = 24 * 60 * 60 * 1000;
const now = new Date();
const shortExpiry = new Date(now.getTime() + day);
const afterShortExpiry = new Date(now.getTime() + 2 * day);
const future = new Date(now.getTime() + 7 * day);
const later = new Date(now.getTime() + 14 * day);

function testKeyring() {
  return parseActivationEncryptionKeyring({
    activeKeyVersion: "test-v1",
    encodedKeys: `test-v1:${Buffer.alloc(32, 17).toString("base64")}`,
  });
}

class FakeInvitationEmailSender implements InvitationEmailSender {
  readonly messages: InvitationEmailMessage[] = [];
  private readonly results: InvitationEmailSendResult[];

  constructor(...results: InvitationEmailSendResult[]) {
    this.results = results;
  }

  async sendInvitation(message: InvitationEmailMessage) {
    this.messages.push(structuredClone(message));
    return (
      this.results.shift() ?? {
        kind: "ACCEPTED" as const,
        providerName: "fake",
        providerMessageId: `fake-${this.messages.length}`,
      }
    );
  }
}

async function expectSendingError(
  action: Promise<unknown>,
  code: InvitationSendingErrorCode
) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof InvitationSendingError);
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /N1-[A-Z0-9-]+/);
    assert.doesNotMatch(JSON.stringify(error), /cause|N1-[A-Z0-9-]+/);
    return true;
  });
}

async function seedFixture(prisma: PrismaClient) {
  await prisma.tournament.createMany({
    data: [
      {
        id: "tournament-a",
        name: "NUMT Summer",
        rounds: 4,
        format: "4v4",
      },
      {
        id: "tournament-b",
        name: "Other Tournament",
        rounds: 4,
        format: "4v4",
      },
    ],
  });
  await prisma.team.createMany({
    data: [
      {
        id: "team-a",
        tournamentId: "tournament-a",
        teamNumber: "5",
        name: "Objection Overruled",
      },
      { id: "team-b", tournamentId: "tournament-b", teamNumber: "9" },
    ],
  });
  await prisma.teamMember.createMany({
    data: [
      { id: "member-initial", teamId: "team-a", name: "Initial Participant" },
      { id: "member-resend", teamId: "team-a", name: "Resend Participant" },
      { id: "member-expired", teamId: "team-a", name: "Expired Participant" },
      { id: "member-revoked", teamId: "team-a", name: "Revoked Participant" },
      { id: "member-missing", teamId: "team-a", name: "Missing Email" },
      { id: "member-claimed", teamId: "team-a", name: "Claimed Participant" },
      { id: "member-cross", teamId: "team-b", name: "Cross Tournament" },
    ],
  });
  await prisma.judge.create({
    data: {
      id: "judge-a",
      tournamentId: "tournament-a",
      name: "Judge Rivera",
      accessCode: "legacy-code",
    },
  });
  await prisma.user.create({ data: { id: "claimed-user" } });
  await prisma.tournamentIdentity.createMany({
    data: [
      {
        id: "identity-initial",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-initial",
        contactEmail: "initial@example.test",
      },
      {
        id: "identity-resend",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-resend",
        contactEmail: "old@example.test",
      },
      {
        id: "identity-expired",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-expired",
        contactEmail: "expired@example.test",
      },
      {
        id: "identity-revoked",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-revoked",
        contactEmail: "revoked@example.test",
      },
      {
        id: "identity-missing",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-missing",
      },
      {
        id: "identity-claimed",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-claimed",
        contactEmail: "claimed@example.test",
        claimedByUserId: "claimed-user",
        claimedAt: now,
      },
      {
        id: "identity-cross",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-cross",
        contactEmail: "cross@example.test",
      },
      {
        id: "identity-judge",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-a",
        contactEmail: "judge@example.test",
      },
    ],
  });
}

async function withFixture(
  run: (context: {
    prisma: PrismaClient;
    sender: FakeInvitationEmailSender;
    createService: (sender?: FakeInvitationEmailSender) => ReturnType<
      typeof createInvitationSendingService
    >;
  }) => Promise<void>,
  sender = new FakeInvitationEmailSender()
) {
  const database = createDisposableTestDatabase(
    "numt-invitation-sending-",
    repositoryRoot
  );
  deployCommittedMigrations(repositoryRoot, database);
  const prisma = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: database.databaseUrl }),
  });

  try {
    await seedFixture(prisma);
    const createService = (transport = sender) =>
      createInvitationSendingService({
        database: prisma,
        activationCredentials: createActivationCredentialLifecycleService({
          database: prisma,
          getKeyring: testKeyring,
        }),
        deliveryTracking: createInvitationDeliveryTrackingService({
          database: prisma,
        }),
        emailSender: transport,
        applicationOrigin: "https://tab.numt.example",
      });

    await run({ prisma, sender, createService });
  } finally {
    await prisma.$disconnect();
    database.cleanup();
  }
}

test("initial participant send creates ACTIVE credential and ACCEPTED attempt", async () => {
  await withFixture(async ({ prisma, sender, createService }) => {
    const result = await createService().sendInitialInvitationForIdentity({
      tournamentIdentityId: "identity-initial",
      expiresAt: future,
      now,
    });

    assert.equal(result.kind, "ACCEPTED");
    assert.equal(result.credential.status, "ACTIVE");
    assert.equal(result.attempt.status, "ACCEPTED");
    assert.equal(result.attempt.providerName, "fake");
    assert.equal(result.attempt.providerMessageId, "fake-1");
    assert.equal(sender.messages.length, 1);
    assert.equal(sender.messages[0].recipientEmail, "initial@example.test");
    assert.equal(sender.messages[0].idempotencyKey, result.attempt.id);
    assert.match(sender.messages[0].text, /Initial Participant/);
    assert.match(sender.messages[0].text, /Team 5 - Objection Overruled/);
    assert.match(sender.messages[0].text, /NUMT Summer/);
    assert.match(sender.messages[0].text, /N1-/);
    assert.match(sender.messages[0].text, /\/activate#id=/);

    const storedCredential = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: result.credential.id },
    });
    const storedAttempt = await prisma.invitationDeliveryAttempt.findUniqueOrThrow({
      where: { id: result.attempt.id },
    });
    const serializedRows = JSON.stringify({
      storedCredential,
      storedAttempt,
    });
    const rawId = sender.messages[0].text.match(/N1-[A-Z0-9-]+/)?.[0];

    assert.ok(rawId);
    assert.doesNotMatch(serializedRows, new RegExp(rawId));
    assert.equal(storedCredential.status, "ACTIVE");
    assert.equal(storedAttempt.status, "ACCEPTED");
  });
});

test("provider failure records FAILED while preserving the ACTIVE credential", async () => {
  const sender = new FakeInvitationEmailSender({
    kind: "FAILED",
    providerName: "fake",
    failureCode: "FAKE_REJECTED",
    failureMessage: "Fake provider rejected the invitation email.",
  });

  await withFixture(async ({ prisma, createService }) => {
    const service = createService();
    const result = await service.sendInitialInvitationForIdentity({
      tournamentIdentityId: "identity-judge",
      expiresAt: future,
      now,
    });

    assert.equal(result.kind, "FAILED");
    assert.equal(result.attempt.status, "FAILED");
    assert.equal(result.attempt.failureCode, "FAKE_REJECTED");
    assert.equal(result.credential.status, "ACTIVE");
    assert.equal(
      await prisma.activationCredential.count({ where: { status: "ACTIVE" } }),
      1
    );
    assert.equal(sender.messages.length, 1);
    assert.match(sender.messages[0].text, /Judge Rivera/);
    assert.match(sender.messages[0].text, /Judge/);
    assert.doesNotMatch(sender.messages[0].text, /Team 5/);

    const resent = await service.resendInvitationForIdentity({
      tournamentIdentityId: "identity-judge",
      replacementExpiresAt: later,
      now,
    });
    assert.equal(resent.kind, "ACCEPTED");
    assert.equal(resent.credential.id, result.credential.id);
    assert.equal(
      sender.messages[0].text.match(/N1-[A-Z0-9-]+/)?.[0],
      sender.messages[1].text.match(/N1-[A-Z0-9-]+/)?.[0]
    );
    assert.equal(
      await prisma.invitationDeliveryAttempt.count({
        where: { activationCredentialId: result.credential.id },
      }),
      2
    );
  }, sender);
});

test("exact resend reuses the ACTIVE Activation ID and snapshots a corrected recipient", async () => {
  await withFixture(async ({ prisma, sender, createService }) => {
    const service = createService();
    const first = await service.sendInitialInvitationForIdentity({
      tournamentIdentityId: "identity-resend",
      expiresAt: future,
      now,
    });
    await prisma.tournamentIdentity.update({
      where: { id: "identity-resend" },
      data: { contactEmail: "corrected@example.test" },
    });
    const second = await service.resendInvitationForIdentity({
      tournamentIdentityId: "identity-resend",
      replacementExpiresAt: later,
      now,
    });

    assert.equal(first.credential.id, second.credential.id);
    assert.equal(sender.messages.length, 2);
    assert.equal(sender.messages[0].recipientEmail, "old@example.test");
    assert.equal(sender.messages[1].recipientEmail, "corrected@example.test");
    assert.equal(
      sender.messages[0].text.match(/N1-[A-Z0-9-]+/)?.[0],
      sender.messages[1].text.match(/N1-[A-Z0-9-]+/)?.[0]
    );
    const attempts = await prisma.invitationDeliveryAttempt.findMany({
      orderBy: { createdAt: "asc" },
    });
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].activationCredentialId, first.credential.id);
    assert.equal(attempts[1].activationCredentialId, first.credential.id);
    assert.equal(attempts[0].recipientEmail, "old@example.test");
    assert.equal(attempts[1].recipientEmail, "corrected@example.test");
  });
});

test("expired resend replaces the credential while revoked regeneration is explicit", async () => {
  await withFixture(async ({ prisma, sender, createService }) => {
    const credentials = createActivationCredentialLifecycleService({
      database: prisma,
      getKeyring: testKeyring,
    });
    const expired = await credentials.createForIdentity({
      tournamentIdentityId: "identity-expired",
      expiresAt: shortExpiry,
      now,
    });
    const service = createService();
    const replacement = await service.resendInvitationForIdentity({
      tournamentIdentityId: "identity-expired",
      replacementExpiresAt: future,
      now: afterShortExpiry,
    });

    assert.notEqual(replacement.credential.id, expired.credential.id);
    assert.notEqual(
      sender.messages[0].text.match(/N1-[A-Z0-9-]+/)?.[0],
      expired.activationId
    );
    assert.equal(
      (await prisma.activationCredential.findUniqueOrThrow({
        where: { id: expired.credential.id },
      })).status,
      "EXPIRED"
    );
    assert.equal(replacement.attempt.activationCredentialId, replacement.credential.id);

    const revoked = await credentials.createForIdentity({
      tournamentIdentityId: "identity-revoked",
      expiresAt: future,
      now,
    });
    await credentials.revoke({
      credentialId: revoked.credential.id,
      reason: "Address correction required",
      now,
    });
    await expectSendingError(
      service.resendInvitationForIdentity({
        tournamentIdentityId: "identity-revoked",
        replacementExpiresAt: later,
        now,
      }),
      "CREDENTIAL_NOT_RESENDABLE"
    );

    const explicitReplacement =
      await service.regenerateAndSendInvitationForIdentity({
        tournamentIdentityId: "identity-revoked",
        expiresAt: later,
        now,
      });
    assert.notEqual(explicitReplacement.credential.id, revoked.credential.id);
    assert.equal(explicitReplacement.credential.status, "ACTIVE");
  });
});

test("claimed, missing-contact, and cross-tournament identities fail before sending", async () => {
  await withFixture(async ({ prisma, sender, createService }) => {
    const service = createService();
    await expectSendingError(
      service.sendInitialInvitationForIdentity({
        tournamentIdentityId: "identity-claimed",
        expiresAt: future,
        now,
      }),
      "IDENTITY_ALREADY_CLAIMED"
    );
    await expectSendingError(
      service.sendInitialInvitationForIdentity({
        tournamentIdentityId: "identity-missing",
        expiresAt: future,
        now,
      }),
      "CONTACT_EMAIL_MISSING"
    );
    await expectSendingError(
      service.sendInitialInvitationForIdentity({
        tournamentIdentityId: "identity-cross",
        expiresAt: future,
        now,
      }),
      "INVALID_TOURNAMENT_IDENTITY"
    );

    const credentials = createActivationCredentialLifecycleService({
      database: prisma,
      getKeyring: testKeyring,
    });
    const terminal = await credentials.createForIdentity({
      tournamentIdentityId: "identity-resend",
      expiresAt: future,
      now,
    });
    await prisma.activationCredential.update({
      where: { id: terminal.credential.id },
      data: {
        status: "CONSUMED",
        consumedAt: now,
        encryptedCiphertext: null,
        encryptionIv: null,
        authenticationTag: null,
      },
    });
    await expectSendingError(
      service.resendInvitationForIdentity({
        tournamentIdentityId: "identity-resend",
        replacementExpiresAt: later,
        now,
      }),
      "CREDENTIAL_NOT_RESENDABLE"
    );
    await expectSendingError(
      service.regenerateAndSendInvitationForIdentity({
        tournamentIdentityId: "identity-resend",
        expiresAt: later,
        now,
      }),
      "CREDENTIAL_NOT_RESENDABLE"
    );
    assert.equal(sender.messages.length, 0);
  });
});

test("email sending remains server-only and has no runtime route exposure", () => {
  const serverFiles = [
    "lib/identity/resend-invitation-email-sender.server.ts",
    "lib/identity/invitation-sending-service.server.ts",
  ];
  for (const path of serverFiles) {
    assert.match(readFileSync(join(repositoryRoot, path), "utf8"), /import "server-only"/);
  }

  const appFiles = readdirSync(join(repositoryRoot, "app"), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
  assert.doesNotMatch(appFiles, /invitation-sending|resend-invitation|from ["']resend["']/);
});
