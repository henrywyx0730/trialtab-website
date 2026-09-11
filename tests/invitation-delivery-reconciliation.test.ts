import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createInvitationDeliveryReconciliationService } from "../lib/identity/invitation-delivery-reconciliation";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const now = new Date("2026-08-26T12:00:00.000Z");
const future = new Date("2030-08-30T12:00:00.000Z");

type Service = ReturnType<typeof createInvitationDeliveryReconciliationService>;

async function seedFixture(prisma: PrismaClient) {
  await prisma.tournament.create({
    data: { id: "tournament-x", name: "Tournament X", rounds: 4, format: "4v4" },
  });
  await prisma.team.create({
    data: { id: "team-x", tournamentId: "tournament-x", teamNumber: "1" },
  });
  await prisma.teamMember.create({
    data: { id: "member-x", teamId: "team-x", name: "Member X" },
  });
  await prisma.tournamentIdentity.create({
    data: {
      id: "identity-x",
      tournamentId: "tournament-x",
      type: "PARTICIPANT",
      teamMemberId: "member-x",
      contactEmail: "member@example.test",
    },
  });
  await prisma.activationCredential.create({
    data: {
      id: "credential-x",
      tournamentIdentityId: "identity-x",
      verifier: Uint8Array.from(Buffer.alloc(32, 1)),
      encryptedCiphertext: Uint8Array.from(Buffer.alloc(28, 2)),
      encryptionIv: Uint8Array.from(Buffer.alloc(12, 3)),
      authenticationTag: Uint8Array.from(Buffer.alloc(16, 4)),
      encryptionKeyVersion: "test-v1",
      expiresAt: future,
    },
  });
}

async function withFixture(
  run: (context: {
    prisma: PrismaClient;
    service: Service;
    createPeer: () => Service;
  }) => Promise<void>
) {
  const database = createDisposableTestDatabase(
    "numt-delivery-reconciliation-",
    repositoryRoot
  );
  deployCommittedMigrations(repositoryRoot, database);
  const prisma = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: database.databaseUrl }),
  });
  const peers: PrismaClient[] = [];

  try {
    await seedFixture(prisma);
    await run({
      prisma,
      service: createInvitationDeliveryReconciliationService({ database: prisma }),
      createPeer() {
        const peer = new PrismaClient({
          adapter: new PrismaBetterSqlite3({ url: database.databaseUrl }),
        });
        peers.push(peer);
        return createInvitationDeliveryReconciliationService({ database: peer });
      },
    });
  } finally {
    await Promise.all(peers.map((peer) => peer.$disconnect()));
    await prisma.$disconnect();
    database.cleanup();
  }
}

async function createAttempt(
  prisma: PrismaClient,
  id: string,
  status: "PENDING" | "ACCEPTED" | "DELIVERED" | "FAILED",
  providerMessageId?: string
) {
  return prisma.invitationDeliveryAttempt.create({
    data: {
      id,
      activationCredentialId: "credential-x",
      recipientEmail: "member@example.test",
      status,
      acceptedAt: ["ACCEPTED", "DELIVERED"].includes(status) ? now : null,
      deliveredAt: status === "DELIVERED" ? now : null,
      failedAt: status === "FAILED" ? now : null,
      providerName: providerMessageId ? "resend" : null,
      providerMessageId,
    },
  });
}

function event(input: {
  providerEventId: string;
  providerEventType: string;
  deliveryEffect: "ACCEPTED" | "DELIVERED" | "FAILED" | "IGNORED";
  deliveryAttemptId?: string;
  providerMessageId?: string;
  failureCode?: string;
  failureMessage?: string;
}) {
  return {
    providerName: "resend",
    now,
    ...input,
  };
}

test("email.sent reconciliation repairs PENDING and never moves terminal states backward", async () => {
  await withFixture(async ({ prisma, service }) => {
    await createAttempt(prisma, "pending", "PENDING");
    await createAttempt(prisma, "accepted", "ACCEPTED", "email-accepted");
    await createAttempt(prisma, "delivered", "DELIVERED", "email-delivered");
    await createAttempt(prisma, "failed", "FAILED", "email-failed");

    const applied = await service.reconcile(
      event({
        providerEventId: "sent-pending",
        providerEventType: "email.sent",
        deliveryEffect: "ACCEPTED",
        deliveryAttemptId: "pending",
        providerMessageId: "email-pending",
      })
    );
    assert.deepEqual(applied, { duplicate: false, outcome: "APPLIED" });
    assert.equal(
      (await prisma.invitationDeliveryAttempt.findUniqueOrThrow({ where: { id: "pending" } })).status,
      "ACCEPTED"
    );
    assert.equal(
      (await prisma.invitationDeliveryAttempt.findUniqueOrThrow({ where: { id: "pending" } })).providerMessageId,
      "email-pending"
    );

    for (const [attemptId, providerMessageId, expectedOutcome] of [
      ["accepted", "email-accepted", "APPLIED"],
      ["delivered", "email-delivered", "IGNORED"],
      ["failed", "email-failed", "IGNORED"],
    ] as const) {
      const result = await service.reconcile(
        event({
          providerEventId: `sent-${attemptId}`,
          providerEventType: "email.sent",
          deliveryEffect: "ACCEPTED",
          deliveryAttemptId: attemptId,
          providerMessageId,
        })
      );
      assert.equal(result.outcome, expectedOutcome);
    }
  });
});

test("delivery and failure reconciliation are monotonic and preserve the first terminal outcome", async () => {
  await withFixture(async ({ prisma, service }) => {
    for (const status of ["PENDING", "ACCEPTED"] as const) {
      const deliveredId = `delivered-from-${status.toLowerCase()}`;
      await createAttempt(prisma, deliveredId, status);
      const delivered = await service.reconcile(
        event({
          providerEventId: `event-${deliveredId}`,
          providerEventType: "email.delivered",
          deliveryEffect: "DELIVERED",
          deliveryAttemptId: deliveredId,
          providerMessageId: `email-${deliveredId}`,
        })
      );
      assert.equal(delivered.outcome, "APPLIED");
      const row = await prisma.invitationDeliveryAttempt.findUniqueOrThrow({
        where: { id: deliveredId },
      });
      assert.equal(row.status, "DELIVERED");
      assert.ok(row.acceptedAt);
      assert.ok(row.deliveredAt);

      const failedId = `failed-from-${status.toLowerCase()}`;
      await createAttempt(prisma, failedId, status);
      const failed = await service.reconcile(
        event({
          providerEventId: `event-${failedId}`,
          providerEventType: "email.failed",
          deliveryEffect: "FAILED",
          deliveryAttemptId: failedId,
          providerMessageId: `email-${failedId}`,
          failureCode: "RESEND_EMAIL_FAILED",
          failureMessage: "Mailbox rejected the message.",
        })
      );
      assert.equal(failed.outcome, "APPLIED");
      assert.equal(
        (await prisma.invitationDeliveryAttempt.findUniqueOrThrow({ where: { id: failedId } })).status,
        "FAILED"
      );
    }

    await createAttempt(prisma, "terminal-delivered", "DELIVERED", "email-terminal-delivered");
    await createAttempt(prisma, "terminal-failed", "FAILED", "email-terminal-failed");
    assert.equal(
      (
        await service.reconcile(
          event({
            providerEventId: "failure-after-delivered",
            providerEventType: "email.bounced",
            deliveryEffect: "FAILED",
            deliveryAttemptId: "terminal-delivered",
            providerMessageId: "email-terminal-delivered",
          })
        )
      ).outcome,
      "CONFLICT"
    );
    assert.equal(
      (
        await service.reconcile(
          event({
            providerEventId: "delivery-after-failed",
            providerEventType: "email.delivered",
            deliveryEffect: "DELIVERED",
            deliveryAttemptId: "terminal-failed",
            providerMessageId: "email-terminal-failed",
          })
        )
      ).outcome,
      "CONFLICT"
    );
    assert.equal(
      (await prisma.invitationDeliveryAttempt.findUniqueOrThrow({ where: { id: "terminal-delivered" } })).status,
      "DELIVERED"
    );
    assert.equal(
      (await prisma.invitationDeliveryAttempt.findUniqueOrThrow({ where: { id: "terminal-failed" } })).status,
      "FAILED"
    );
  });
});

test("duplicate, ignored, unmatched, and conflicting correlations are durably recorded", async () => {
  await withFixture(async ({ prisma, service }) => {
    await createAttempt(prisma, "tag-attempt", "PENDING");
    await createAttempt(prisma, "message-attempt", "ACCEPTED", "email-message-attempt");

    const input = event({
      providerEventId: "duplicate-event",
      providerEventType: "email.sent",
      deliveryEffect: "ACCEPTED",
      deliveryAttemptId: "tag-attempt",
      providerMessageId: "email-tag-attempt",
    });
    assert.deepEqual(await service.reconcile(input), {
      duplicate: false,
      outcome: "APPLIED",
    });
    assert.deepEqual(await service.reconcile(input), {
      duplicate: true,
      outcome: "APPLIED",
    });
    assert.equal(
      await prisma.invitationDeliveryProviderEvent.count({
        where: { providerName: "resend", providerEventId: "duplicate-event" },
      }),
      1
    );

    const ignored = await service.reconcile(
      event({
        providerEventId: "ignored-event",
        providerEventType: "email.opened",
        deliveryEffect: "IGNORED",
        deliveryAttemptId: "tag-attempt",
        providerMessageId: "email-tag-attempt",
      })
    );
    assert.equal(ignored.outcome, "IGNORED");

    const unmatched = await service.reconcile(
      event({
        providerEventId: "unmatched-event",
        providerEventType: "email.delivered",
        deliveryEffect: "DELIVERED",
        providerMessageId: "email-unknown",
      })
    );
    assert.equal(unmatched.outcome, "UNMATCHED");

    const conflict = await service.reconcile(
      event({
        providerEventId: "correlation-conflict",
        providerEventType: "email.delivered",
        deliveryEffect: "DELIVERED",
        deliveryAttemptId: "tag-attempt",
        providerMessageId: "email-message-attempt",
      })
    );
    assert.equal(conflict.outcome, "CONFLICT");
    const receipt = await prisma.invitationDeliveryProviderEvent.findUniqueOrThrow({
      where: {
        providerName_providerEventId: {
          providerName: "resend",
          providerEventId: "correlation-conflict",
        },
      },
    });
    assert.equal(receipt.invitationDeliveryAttemptId, null);
  });
});

test("provider-message correlation works without a tag and webhook failures do not affect credentials", async () => {
  await withFixture(async ({ prisma, service }) => {
    await createAttempt(prisma, "provider-only", "ACCEPTED", "email-provider-only");
    const result = await service.reconcile(
      event({
        providerEventId: "provider-only-failed",
        providerEventType: "email.suppressed",
        deliveryEffect: "FAILED",
        providerMessageId: "email-provider-only",
        failureCode: "RESEND_EMAIL_SUPPRESSED",
        failureMessage: "Recipient is suppressed.",
      })
    );
    assert.equal(result.outcome, "APPLIED");
    assert.equal(
      (await prisma.invitationDeliveryAttempt.findUniqueOrThrow({ where: { id: "provider-only" } })).status,
      "FAILED"
    );
    assert.equal(
      (await prisma.activationCredential.findUniqueOrThrow({ where: { id: "credential-x" } })).status,
      "ACTIVE"
    );
  });
});

test("bounced and suppressed events fail nonterminal attempts, replay safely, and never change credentials", async () => {
  await withFixture(async ({ prisma, service }) => {
    for (const [eventType, failureCode] of [
      ["email.bounced", "RESEND_EMAIL_BOUNCED"],
      ["email.suppressed", "RESEND_EMAIL_SUPPRESSED"],
    ] as const) {
      for (const status of ["PENDING", "ACCEPTED"] as const) {
        const attemptId = `${eventType}-${status}`;
        const providerMessageId = `email-${attemptId}`;
        await createAttempt(prisma, attemptId, status, providerMessageId);
        const input = event({
          providerEventId: `svix-${attemptId}`,
          providerEventType: eventType,
          deliveryEffect: "FAILED",
          deliveryAttemptId: attemptId,
          providerMessageId,
          failureCode,
          failureMessage: "Bounded diagnostic",
        });

        assert.deepEqual(await service.reconcile(input), {
          duplicate: false,
          outcome: "APPLIED",
        });
        assert.deepEqual(await service.reconcile(input), {
          duplicate: true,
          outcome: "APPLIED",
        });
        assert.equal(
          (
            await prisma.invitationDeliveryAttempt.findUniqueOrThrow({
              where: { id: attemptId },
            })
          ).status,
          "FAILED"
        );
      }
    }

    assert.equal(
      (
        await prisma.activationCredential.findUniqueOrThrow({
          where: { id: "credential-x" },
        })
      ).status,
      "ACTIVE"
    );
  });
});

test("delayed, complained, opened, and clicked receipts preserve delivery state", async () => {
  await withFixture(async ({ prisma, service }) => {
    await createAttempt(prisma, "ignored-attempt", "ACCEPTED", "email-ignored");

    for (const eventType of [
      "email.delivery_delayed",
      "email.complained",
      "email.opened",
      "email.clicked",
    ]) {
      const result = await service.reconcile(
        event({
          providerEventId: `svix-${eventType}`,
          providerEventType: eventType,
          deliveryEffect: "IGNORED",
          deliveryAttemptId: "ignored-attempt",
          providerMessageId: "email-ignored",
        })
      );
      assert.equal(result.outcome, "IGNORED");
    }

    assert.equal(
      (
        await prisma.invitationDeliveryAttempt.findUniqueOrThrow({
          where: { id: "ignored-attempt" },
        })
      ).status,
      "ACCEPTED"
    );
  });
});

test("concurrent duplicate and competing terminal events never create duplicate receipts or oscillate state", async () => {
  await withFixture(async ({ prisma, service, createPeer }) => {
    await createAttempt(prisma, "duplicate-race", "PENDING");
    const peer = createPeer();
    const duplicateInput = event({
      providerEventId: "same-svix-id",
      providerEventType: "email.sent",
      deliveryEffect: "ACCEPTED",
      deliveryAttemptId: "duplicate-race",
      providerMessageId: "email-duplicate-race",
    });
    await Promise.allSettled([
      service.reconcile(duplicateInput),
      peer.reconcile(duplicateInput),
    ]);
    assert.equal(
      await prisma.invitationDeliveryProviderEvent.count({
        where: { providerName: "resend", providerEventId: "same-svix-id" },
      }),
      1
    );
    assert.equal(
      (await prisma.invitationDeliveryAttempt.findUniqueOrThrow({ where: { id: "duplicate-race" } })).status,
      "ACCEPTED"
    );
    assert.equal((await service.reconcile(duplicateInput)).duplicate, true);

    await createAttempt(prisma, "terminal-race", "ACCEPTED", "email-terminal-race");
    const terminalResults = await Promise.allSettled([
      service.reconcile(
        event({
          providerEventId: "terminal-delivery",
          providerEventType: "email.delivered",
          deliveryEffect: "DELIVERED",
          deliveryAttemptId: "terminal-race",
          providerMessageId: "email-terminal-race",
        })
      ),
      peer.reconcile(
        event({
          providerEventId: "terminal-failure",
          providerEventType: "email.bounced",
          deliveryEffect: "FAILED",
          deliveryAttemptId: "terminal-race",
          providerMessageId: "email-terminal-race",
        })
      ),
    ]);
    assert.ok(terminalResults.some((result) => result.status === "fulfilled"));
    const stored = await prisma.invitationDeliveryAttempt.findUniqueOrThrow({
      where: { id: "terminal-race" },
    });
    assert.ok(stored.status === "DELIVERED" || stored.status === "FAILED");
  });
});
