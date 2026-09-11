import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../app/generated/prisma/client";
import {
  DeliveryTrackingError,
  createInvitationDeliveryTrackingService,
} from "../lib/identity/invitation-delivery-tracking";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const now = new Date("2026-08-26T12:00:00.000Z");
const future = new Date("2026-08-30T12:00:00.000Z");
const past = new Date("2026-08-25T12:00:00.000Z");

async function withFixture(
  run: (context: {
    prisma: PrismaClient;
    service: ReturnType<typeof createInvitationDeliveryTrackingService>;
    createPeer: () => ReturnType<typeof createInvitationDeliveryTrackingService>;
  }) => Promise<void>
) {
  const testDatabase = createDisposableTestDatabase(
    "numt-invitation-delivery-service-",
    repositoryRoot
  );
  deployCommittedMigrations(repositoryRoot, testDatabase);
  const prisma = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: testDatabase.databaseUrl }),
  });
  const peers: PrismaClient[] = [];
  const createService = (database: PrismaClient) =>
    createInvitationDeliveryTrackingService({ database });

  try {
    await prisma.tournament.createMany({
      data: [
        { id: "tournament-x", name: "Tournament X", rounds: 4, format: "4v4" },
        { id: "tournament-y", name: "Tournament Y", rounds: 4, format: "4v4" },
      ],
    });
    await prisma.team.createMany({
      data: [
        { id: "team-active", tournamentId: "tournament-x", teamNumber: "1" },
        { id: "team-claimed", tournamentId: "tournament-x", teamNumber: "2" },
        { id: "team-expired", tournamentId: "tournament-x", teamNumber: "3" },
        { id: "team-revoked", tournamentId: "tournament-x", teamNumber: "4" },
        { id: "team-consumed", tournamentId: "tournament-x", teamNumber: "5" },
        { id: "team-terminal-expired", tournamentId: "tournament-x", teamNumber: "6" },
      ],
    });
    await prisma.teamMember.createMany({
      data: [
        { id: "member-active", teamId: "team-active", name: "Active Member" },
        { id: "member-claimed", teamId: "team-claimed", name: "Claimed Member" },
        { id: "member-expired", teamId: "team-expired", name: "Expired Member" },
        { id: "member-revoked", teamId: "team-revoked", name: "Revoked Member" },
        { id: "member-consumed", teamId: "team-consumed", name: "Consumed Member" },
        {
          id: "member-terminal-expired",
          teamId: "team-terminal-expired",
          name: "Terminal Expired Member",
        },
      ],
    });
    await prisma.user.create({ data: { id: "user-claimed" } });
    await prisma.tournamentIdentity.createMany({
      data: [
        {
          id: "identity-active",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-active",
          contactEmail: "old@example.test",
        },
        {
          id: "identity-expired",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-expired",
        },
        {
          id: "identity-revoked",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-revoked",
        },
        {
          id: "identity-consumed",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-consumed",
        },
        {
          id: "identity-terminal-expired",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-terminal-expired",
        },
        {
          id: "identity-claimed",
          tournamentId: "tournament-x",
          type: "PARTICIPANT",
          teamMemberId: "member-claimed",
          claimedByUserId: "user-claimed",
          claimedAt: now,
        },
      ],
    });
    await prisma.activationCredential.createMany({
      data: [
        {
          id: "credential-active",
          tournamentIdentityId: "identity-active",
          verifier: Uint8Array.from(Buffer.alloc(32, 1)),
          encryptedCiphertext: Uint8Array.from(Buffer.alloc(28, 2)),
          encryptionIv: Uint8Array.from(Buffer.alloc(12, 3)),
          authenticationTag: Uint8Array.from(Buffer.alloc(16, 4)),
          encryptionKeyVersion: "test-v1",
          createdAt: new Date("2026-08-20T00:00:00.000Z"),
          updatedAt: new Date("2026-08-20T00:00:00.000Z"),
          expiresAt: future,
        },
        {
          id: "credential-expired",
          tournamentIdentityId: "identity-expired",
          verifier: Uint8Array.from(Buffer.alloc(32, 5)),
          encryptedCiphertext: Uint8Array.from(Buffer.alloc(28, 6)),
          encryptionIv: Uint8Array.from(Buffer.alloc(12, 7)),
          authenticationTag: Uint8Array.from(Buffer.alloc(16, 8)),
          encryptionKeyVersion: "test-v1",
          createdAt: new Date("2026-08-20T00:00:00.000Z"),
          updatedAt: new Date("2026-08-20T00:00:00.000Z"),
          expiresAt: past,
        },
        {
          id: "credential-claimed",
          tournamentIdentityId: "identity-claimed",
          verifier: Uint8Array.from(Buffer.alloc(32, 9)),
          encryptedCiphertext: Uint8Array.from(Buffer.alloc(28, 10)),
          encryptionIv: Uint8Array.from(Buffer.alloc(12, 11)),
          authenticationTag: Uint8Array.from(Buffer.alloc(16, 12)),
          encryptionKeyVersion: "test-v1",
          createdAt: new Date("2026-08-20T00:00:00.000Z"),
          updatedAt: new Date("2026-08-20T00:00:00.000Z"),
          expiresAt: future,
        },
        {
          id: "credential-revoked",
          tournamentIdentityId: "identity-revoked",
          verifier: Uint8Array.from(Buffer.alloc(32, 13)),
          encryptedCiphertext: null,
          encryptionIv: null,
          authenticationTag: null,
          encryptionKeyVersion: "test-v1",
          status: "REVOKED",
          createdAt: new Date("2026-08-20T00:00:00.000Z"),
          updatedAt: now,
          expiresAt: future,
          revokedAt: now,
          revocationReason: "Test revocation",
        },
        {
          id: "credential-consumed",
          tournamentIdentityId: "identity-consumed",
          verifier: Uint8Array.from(Buffer.alloc(32, 14)),
          encryptedCiphertext: null,
          encryptionIv: null,
          authenticationTag: null,
          encryptionKeyVersion: "test-v1",
          status: "CONSUMED",
          createdAt: new Date("2026-08-20T00:00:00.000Z"),
          updatedAt: now,
          expiresAt: future,
          consumedAt: now,
        },
        {
          id: "credential-terminal-expired",
          tournamentIdentityId: "identity-terminal-expired",
          verifier: Uint8Array.from(Buffer.alloc(32, 15)),
          encryptedCiphertext: null,
          encryptionIv: null,
          authenticationTag: null,
          encryptionKeyVersion: "test-v1",
          status: "EXPIRED",
          createdAt: new Date("2026-08-20T00:00:00.000Z"),
          updatedAt: now,
          expiresAt: future,
          expiredAt: now,
        },
      ],
    });

    await run({
      prisma,
      service: createService(prisma),
      createPeer() {
        const peer = new PrismaClient({
          adapter: new PrismaBetterSqlite3({ url: testDatabase.databaseUrl }),
        });
        peers.push(peer);
        return createService(peer);
      },
    });
  } finally {
    await Promise.all(peers.map((peer) => peer.$disconnect()));
    await prisma.$disconnect();
    testDatabase.cleanup();
  }
}

async function expectDeliveryError(
  action: Promise<unknown>,
  code: DeliveryTrackingError["code"]
) {
  await assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof DeliveryTrackingError);
    assert.equal(error.code, code);
    return true;
  });
}

test("creates immutable PENDING snapshots and permits separate resend attempts", async () => {
  await withFixture(async ({ prisma, service }) => {
    const first = await service.createAttempt({
      activationCredentialId: "credential-active",
      recipientEmail: " old@example.test ",
      now,
    });
    assert.equal(first.status, "PENDING");
    assert.equal(first.recipientEmail, "old@example.test");

    await prisma.tournamentIdentity.update({
      where: { id: "identity-active" },
      data: { contactEmail: "corrected@example.test" },
    });
    const second = await service.createAttempt({
      activationCredentialId: "credential-active",
      recipientEmail: "corrected@example.test",
      now: new Date("2026-08-26T12:01:00.000Z"),
    });
    const history = await service.getDeliveryHistory({
      activationCredentialId: "credential-active",
    });
    const identityHistory = await service.getDeliveryHistory({
      tournamentIdentityId: "identity-active",
    });

    assert.deepEqual(history.map((attempt) => attempt.id), [first.id, second.id]);
    assert.deepEqual(identityHistory.map((attempt) => attempt.id), [first.id, second.id]);
    assert.deepEqual(history.map((attempt) => attempt.recipientEmail), [
      "old@example.test",
      "corrected@example.test",
    ]);
    assert.equal((await prisma.activationCredential.findUniqueOrThrow({ where: { id: "credential-active" } })).status, "ACTIVE");
  });
});

test("creation rejects non-deliverable credentials, claimed identities, and missing recipients", async () => {
  await withFixture(async ({ service }) => {
    await expectDeliveryError(
      service.createAttempt({ activationCredentialId: "credential-expired", recipientEmail: "x@example.test", now }),
      "CREDENTIAL_NOT_DELIVERABLE"
    );
    await expectDeliveryError(
      service.createAttempt({ activationCredentialId: "credential-claimed", recipientEmail: "x@example.test", now }),
      "IDENTITY_ALREADY_CLAIMED"
    );
    await expectDeliveryError(
      service.createAttempt({ activationCredentialId: "credential-active", recipientEmail: "  ", now }),
      "RECIPIENT_MISSING"
    );
    await expectDeliveryError(
      service.createAttempt({ activationCredentialId: "does-not-exist", recipientEmail: "x@example.test", now }),
      "CREDENTIAL_NOT_FOUND"
    );
    for (const activationCredentialId of [
      "credential-revoked",
      "credential-consumed",
      "credential-terminal-expired",
    ]) {
      await expectDeliveryError(
        service.createAttempt({ activationCredentialId, recipientEmail: "x@example.test", now }),
        "CREDENTIAL_NOT_DELIVERABLE"
      );
    }
  });
});

test("explicit delivery transitions preserve neutral metadata and protect terminal states", async () => {
  await withFixture(async ({ service }) => {
    const accepted = await service.createAttempt({
      activationCredentialId: "credential-active",
      recipientEmail: "recipient@example.test",
      now,
    });
    const acceptedRow = await service.markAccepted({
      attemptId: accepted.id,
      providerName: "test-transport",
      providerMessageId: "message-1",
      now,
    });
    assert.equal(acceptedRow.status, "ACCEPTED");
    await expectDeliveryError(
      service.markAccepted({ attemptId: accepted.id, now }),
      "INVALID_DELIVERY_TRANSITION"
    );
    const delivered = await service.markDelivered({
      attemptId: accepted.id,
      now: new Date("2026-08-26T12:05:00.000Z"),
    });
    assert.equal(delivered.status, "DELIVERED");
    assert.equal(delivered.providerName, "test-transport");
    await expectDeliveryError(service.markFailed({ attemptId: accepted.id, now }), "INVALID_DELIVERY_TRANSITION");

    const failed = await service.createAttempt({
      activationCredentialId: "credential-active",
      recipientEmail: "failure@example.test",
      now,
    });
    const failedRow = await service.markFailed({
      attemptId: failed.id,
      failureCode: "MAILBOX_UNAVAILABLE",
      failureMessage: "Mailbox unavailable",
      now,
    });
    assert.equal(failedRow.status, "FAILED");
    assert.equal(failedRow.failureCode, "MAILBOX_UNAVAILABLE");
    await expectDeliveryError(service.markAccepted({ attemptId: failed.id, now }), "INVALID_DELIVERY_TRANSITION");
    await expectDeliveryError(service.markFailed({ attemptId: failed.id, now }), "INVALID_DELIVERY_TRANSITION");

    const acceptedThenFailed = await service.createAttempt({
      activationCredentialId: "credential-active",
      recipientEmail: "accepted-failure@example.test",
      now,
    });
    await service.markAccepted({ attemptId: acceptedThenFailed.id, now });
    assert.equal(
      (await service.markFailed({ attemptId: acceptedThenFailed.id, now })).status,
      "FAILED"
    );
  });
});

test("DELIVERED and FAILED races leave exactly one terminal outcome", async () => {
  await withFixture(async ({ prisma, service, createPeer }) => {
    const attempt = await service.createAttempt({
      activationCredentialId: "credential-active",
      recipientEmail: "race@example.test",
      now,
    });
    await service.markAccepted({ attemptId: attempt.id, now });
    const peer = createPeer();
    const results = await Promise.allSettled([
      service.markDelivered({ attemptId: attempt.id, now }),
      peer.markFailed({ attemptId: attempt.id, now }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const stored = await prisma.invitationDeliveryAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    assert.ok(stored.status === "DELIVERED" || stored.status === "FAILED");
  });
});

test("delivery tracking remains internal and never stores credential secrets", () => {
  const tracking = readFileSync(
    join(repositoryRoot, "lib", "identity", "invitation-delivery-tracking.ts"),
    "utf8"
  );
  const facade = readFileSync(
    join(repositoryRoot, "lib", "identity", "invitation-delivery-tracking-service.server.ts"),
    "utf8"
  );
  const schema = readFileSync(join(repositoryRoot, "prisma", "schema.prisma"), "utf8");
  const appSources = readdirSync(join(repositoryRoot, "app"), { recursive: true })
    .filter((path): path is string => typeof path === "string" && /\.(?:ts|tsx)$/.test(path))
    .map((path) => readFileSync(join(repositoryRoot, "app", path), "utf8"))
    .join("\n");

  assert.match(facade, /import\s+["']server-only["']/);
  assert.doesNotMatch(appSources, /invitation-delivery-tracking/);
  assert.doesNotMatch(
    `${tracking}\n${facade}`,
    /fetch\(|https?:\/\/|from\s+["'](?:resend|sendgrid|postmark|ses|smtp)["']/i
  );
  const model = schema.match(/model InvitationDeliveryAttempt \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.doesNotMatch(model, /verifier|ciphertext|encryption|activationId|token/i);
});
