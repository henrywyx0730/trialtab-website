import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { createAdminJudgeManagementHandlers } from "../lib/authorization/admin-judge-management";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { parseActivationEncryptionKeyring } from "../lib/identity/activation-credential";
import { createActivationClaimService } from "../lib/identity/activation-claim";
import { createActivationCredentialLifecycleService } from "../lib/identity/activation-credential-lifecycle";
import { parseAuthenticationOtpKeyring } from "../lib/identity/authentication-challenge";
import { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import type {
  InvitationEmailMessage,
  InvitationEmailSender,
} from "../lib/identity/invitation-email";
import { createInvitationDeliveryTrackingService } from "../lib/identity/invitation-delivery-tracking";
import { createInvitationSendingService } from "../lib/identity/invitation-sending";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import {
  createSessionInTransaction,
  createSessionLifecycleService,
  revokeSessionInTransaction,
} from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const origin = "https://trialtab.example";
const now = new Date("2030-01-02T03:04:05.000Z");
const configuration = parseSessionSecurityConfiguration({
  applicationOrigin: origin,
  environment: "test",
});
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 91).toString("base64")}`,
});

class FakeInvitationSender implements InvitationEmailSender {
  readonly messages: InvitationEmailMessage[] = [];

  async sendInvitation(message: InvitationEmailMessage) {
    this.messages.push(structuredClone(message));
    return {
      kind: "ACCEPTED" as const,
      providerName: "fake",
      providerMessageId: `fake-${this.messages.length}`,
    };
  }
}

async function makeFixture() {
  const temporary = createDisposableTestDatabase("trialtab-admin-judges-");
  deployCommittedMigrations(process.cwd(), temporary);
  const { PrismaClient } = await import("../app/generated/prisma/client");
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
      { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({
    data: [
      { id: "admin-a" },
      { id: "admin-b" },
      { id: "judge-user-a" },
      { id: "participant-a" },
    ],
  });
  await database.userEmail.createMany({
    data: [
      {
        id: "email-admin-a",
        userId: "admin-a",
        displayEmail: "admin-a@example.test",
        normalizedEmail: "admin-a@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
      {
        id: "email-judge-a",
        userId: "judge-user-a",
        displayEmail: "verified-judge@example.test",
        normalizedEmail: "verified-judge@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      {
        id: "membership-admin-a",
        userId: "admin-a",
        tournamentId: "tournament-a",
        role: "ADMIN",
      },
      {
        id: "membership-admin-b",
        userId: "admin-b",
        tournamentId: "tournament-b",
        role: "ADMIN",
      },
      {
        id: "membership-judge-a",
        userId: "judge-user-a",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "membership-participant-a",
        userId: "participant-a",
        tournamentId: "tournament-a",
        role: "PARTICIPANT",
      },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
      { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202" },
    ],
  });
  await database.pairing.createMany({
    data: [
      {
        id: "pairing-a",
        tournamentId: "tournament-a",
        roundNumber: 1,
        room: "A101",
        prosecutionId: "team-a1",
        defenseId: "team-a2",
      },
      {
        id: "pairing-b",
        tournamentId: "tournament-b",
        roundNumber: 1,
        room: "B201",
        prosecutionId: "team-b1",
        defenseId: "team-b2",
      },
    ],
  });
  await database.judge.createMany({
    data: [
      {
        id: "judge-active",
        tournamentId: "tournament-a",
        name: "Active Judge",
        email: "legacy-active@example.test",
        accessCode: "legacy-active",
        notes: "must never leave the server",
      },
      {
        id: "judge-pending",
        tournamentId: "tournament-a",
        name: "Pending Judge",
        accessCode: "legacy-pending",
      },
      {
        id: "judge-legacy",
        tournamentId: "tournament-a",
        name: "Legacy Judge",
        email: "legacy-only@example.test",
        accessCode: "legacy-only",
      },
      {
        id: "judge-foreign",
        tournamentId: "tournament-b",
        name: "Foreign Judge",
        email: "foreign@example.test",
        accessCode: "legacy-foreign",
      },
    ],
  });
  await database.tournamentIdentity.createMany({
    data: [
      {
        id: "identity-active",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-active",
        contactEmail: "invited-active@example.test",
        claimedByUserId: "judge-user-a",
        claimedAt: now,
      },
      {
        id: "identity-pending",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-pending",
        contactEmail: "pending@example.test",
      },
      {
        id: "identity-foreign",
        tournamentId: "tournament-b",
        type: "JUDGE",
        judgeId: "judge-foreign",
        contactEmail: "foreign@example.test",
      },
    ],
  });
  await database.judgeAssignment.create({
    data: {
      id: "assignment-active",
      pairingId: "pairing-a",
      judgeId: "judge-active",
      position: "PRESIDING",
      status: "submitted",
    },
  });
  await database.ballot.create({
    data: {
      id: "ballot-active",
      pairingId: "pairing-a",
      judgeAssignmentId: "assignment-active",
      judgeName: "Active Judge",
      prosecutionTotal: 8,
      defenseTotal: 7,
      winnerTeamId: "team-a1",
      margin: 1,
      provenance: "JUDGE_ONLINE",
      lifecycleStatus: "SUBMITTED",
      submitted: true,
    },
  });
  await database.score.create({
    data: {
      id: "score-active",
      ballotId: "ballot-active",
      side: "P",
      category: "opening",
      value: 8,
      comment: "Preserved historical comment",
    },
  });
  await database.ballotRevision.create({
    data: {
      id: "revision-active",
      ballotId: "ballot-active",
      revisionNumber: 1,
      actorUserId: "judge-user-a",
      actorRole: "JUDGE",
      action: "SUBMITTED",
      lifecycleStatus: "SUBMITTED",
      snapshotJson: JSON.stringify({
        ballot: {},
        scores: [],
        awardNominations: [],
      }),
    },
  });

  const encryptionKeyring = () =>
    parseActivationEncryptionKeyring({
      activeKeyVersion: "test-v1",
      encodedKeys: `test-v1:${Buffer.alloc(32, 17).toString("base64")}`,
    });
  const credentials = createActivationCredentialLifecycleService({
    database,
    getKeyring: encryptionKeyring,
  });
  const challenges = createAuthenticationChallengeLifecycleService({
    database,
    getKeyring: () =>
      parseAuthenticationOtpKeyring({
        activeKeyVersion: "test-v1",
        encodedKeys: `test-v1:${Buffer.alloc(32, 18).toString("base64")}`,
      }),
  });
  const claims = createActivationClaimService({
    database,
    challenges,
    createSessionInTransaction,
    revokeSessionInTransaction,
  });
  const deliveryTracking = createInvitationDeliveryTrackingService({ database });
  const sender = new FakeInvitationSender();
  const invitations = createInvitationSendingService({
    database,
    activationCredentials: credentials,
    deliveryTracking,
    emailSender: sender,
    applicationOrigin: origin,
  });
  await invitations.sendInitialInvitationForIdentity({
    tournamentIdentityId: "identity-pending",
    expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    now,
  });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<
    string,
    Awaited<ReturnType<typeof sessions.createForUser>>
  >();
  for (const userId of ["admin-a", "admin-b", "judge-user-a", "participant-a"]) {
    issued.set(userId, await sessions.createForUser({ userId, now }));
  }
  const requestSessions = createSessionRequestService({
    lifecycleService: sessions,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeyring,
    async renewCookie() {},
  });
  const authorization = createAuthenticatedAuthorizationService({
    policy: createAuthorizationPolicyService({ database }),
    resolveAuthenticatedRequest: requestSessions.resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation:
      requestSessions.validateAuthenticatedRequestMutation,
  });
  const handlers = createAdminJudgeManagementHandlers({
    database,
    authenticateRead: authorization.authenticateRead,
    authenticateMutation: authorization.authenticateMutation,
    getInvitations: () => invitations,
    credentials,
    now: () => now,
  });

  function request(
    method: "GET" | "POST" | "PATCH",
    options: {
      userId?: string;
      tournamentId?: string;
      body?: unknown;
      csrf?: string;
      requestOrigin?: string;
      fetchSite?: string;
      contentType?: string;
    } = {}
  ) {
    const url = new URL(`${origin}/api/judges`);
    if (options.tournamentId) {
      url.searchParams.set("tournamentId", options.tournamentId);
    }
    const headers = new Headers();
    const session = options.userId ? issued.get(options.userId) : undefined;
    if (session) {
      headers.set("cookie", `${configuration.cookieName}=${session.token}`);
    }
    if (method !== "GET") {
      headers.set("origin", options.requestOrigin ?? origin);
      headers.set("sec-fetch-site", options.fetchSite ?? "same-origin");
      headers.set("content-type", options.contentType ?? "application/json");
      if (session) {
        headers.set(
          "x-numt-csrf",
          options.csrf ??
            createSessionCsrfToken(session.session.id, csrfKeyring)
        );
      }
    }
    return new Request(url, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(options.body ?? {}),
    });
  }

  return {
    database,
    handlers,
    request,
    sender,
    challenges,
    claims,
    temporary,
  };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function fixture(run: (context: Fixture) => Promise<void>) {
  const context = await makeFixture();
  try {
    await run(context);
  } finally {
    await context.database.$disconnect();
    context.temporary.cleanup();
  }
}

async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown> | unknown[]>;
}

test("ADMIN directory minimizes exact-tournament Judge identity and assignment data", () =>
  fixture(async ({ handlers, request }) => {
    const response = await handlers.listJudges(
      request("GET", { userId: "admin-a", tournamentId: "tournament-a" })
    );
    assert.equal(response.status, 200);
    const body = (await json(response)) as Array<Record<string, unknown>>;
    assert.deepEqual(
      body.map(({ id }) => id),
      ["judge-active", "judge-legacy", "judge-pending"]
    );
    const active = body.find(({ id }) => id === "judge-active");
    assert.deepEqual(active, {
      id: "judge-active",
      name: "Active Judge",
      legacyContactEmail: "legacy-active@example.test",
      identityContactEmail: "invited-active@example.test",
      verifiedAccountEmail: "verified-judge@example.test",
      identityStatus: "CLAIMED",
      invitationStatus: "CLAIMED",
      accessStatus: "ACTIVE",
      availability: { kind: "UNRESTRICTED" },
      conflictDeclaration: { status: "NOT_SUBMITTED", updatedAt: null },
      conflicts: [],
      // Claimed and assigned: never offered for deletion.
      deletable: false,
      assignments: [
        {
          id: "assignment-active",
          pairingId: "pairing-a",
          roundNumber: 1,
          room: "A101",
          position: "PRESIDING",
          status: "submitted",
          ballotStatus: "SUBMITTED",
          ballotSubmitted: true,
        },
      ],
    });
    const serialized = JSON.stringify(body);
    assert.doesNotMatch(
      serialized,
      /must never leave|accessCode|credential|verifier|judge-user-a|tournament-b|Foreign Judge/
    );
  }));

test("Judge directory denies signed-out, non-ADMIN, and cross-tournament reads", () =>
  fixture(async ({ handlers, request }) => {
    assert.equal(
      (
        await handlers.listJudges(
          request("GET", { tournamentId: "tournament-a" })
        )
      ).status,
      401
    );
    for (const userId of ["judge-user-a", "participant-a"]) {
      assert.equal(
        (
          await handlers.listJudges(
            request("GET", { userId, tournamentId: "tournament-a" })
          )
        ).status,
        403
      );
    }
    assert.equal(
      (
        await handlers.listJudges(
          request("GET", { userId: "admin-a", tournamentId: "tournament-b" })
        )
      ).status,
      403
    );
  }));

test("ADMIN invitation creation reuses the secure invitation lifecycle", () =>
  fixture(async ({ database, handlers, request, sender }) => {
    const created = await handlers.inviteJudge(
      request("POST", {
        userId: "admin-a",
        body: {
          tournamentId: "tournament-a",
          name: "New Judge",
          email: "new-judge@example.test",
        },
      })
    );
    assert.equal(created.status, 201);
    assert.deepEqual(await json(created), {
      invited: true,
      deliveryAccepted: true,
    });
    const judge = await database.judge.findFirstOrThrow({
      where: { tournamentId: "tournament-a", name: "New Judge" },
      include: {
        tournamentIdentity: { include: { activationCredentials: true } },
      },
    });
    assert.equal(judge.tournamentIdentity?.contactEmail, "new-judge@example.test");
    assert.equal(judge.tournamentIdentity?.claimedByUserId, null);
    assert.equal(judge.tournamentIdentity?.activationCredentials.length, 1);
    assert.equal(sender.messages.at(-1)?.recipientEmail, "new-judge@example.test");
    assert.equal(
      await database.tournamentMembership.count({
        where: { tournamentId: "tournament-a", role: "JUDGE" },
      }),
      1
    );

    const legacy = await handlers.inviteJudge(
      request("POST", {
        userId: "admin-a",
        body: {
          tournamentId: "tournament-a",
          judgeId: "judge-legacy",
          email: "legacy-invite@example.test",
        },
      })
    );
    assert.equal(legacy.status, 201);
    assert.equal(
      (
        await database.judge.findUniqueOrThrow({
          where: { id: "judge-legacy" },
          include: { tournamentIdentity: true },
        })
      ).tournamentIdentity?.contactEmail,
      "legacy-invite@example.test"
    );
  }));

test("ADMIN invitation, intended-email OTP proof, and claim establish one Judge membership", () =>
  fixture(async ({ database, handlers, request, sender, challenges, claims }) => {
    const response = await handlers.inviteJudge(
      request("POST", {
        userId: "admin-a",
        body: {
          tournamentId: "tournament-a",
          name: "Claiming Judge",
          email: "claiming-judge@example.test",
        },
      })
    );
    assert.equal(response.status, 201);

    const invitationText = sender.messages.at(-1)?.text ?? "";
    const activationId = invitationText.match(/\/activate#id=(N1-[A-Z0-9-]+)/)?.[1];
    assert.ok(activationId);
    assert.deepEqual(
      await claims.prepareAccountEstablishment({
        activationId,
        email: "claiming-judge@example.test",
        now,
      }),
      {
        kind: "ELIGIBLE",
        email: "claiming-judge@example.test",
        normalizedEmail: "claiming-judge@example.test",
      }
    );

    const challenge = await challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "claiming-judge@example.test",
      now,
    });
    const completed = await claims.completeAccountEstablishment({
      activationId,
      challengeSelector: challenge.selector,
      otp: challenge.otp,
      presentedSession: null,
      now,
    });

    const membership = await database.tournamentMembership.findUniqueOrThrow({
      where: {
        userId_tournamentId: {
          userId: completed.user.id,
          tournamentId: "tournament-a",
        },
      },
    });
    const claimedIdentity = await database.tournamentIdentity.findFirstOrThrow({
      where: {
        tournamentId: "tournament-a",
        claimedByUserId: completed.user.id,
      },
      include: { activationCredentials: true },
    });
    assert.equal(membership.role, "JUDGE");
    assert.equal(claimedIdentity.contactEmail, "claiming-judge@example.test");
    assert.equal(claimedIdentity.activationCredentials[0]?.status, "CONSUMED");
    assert.equal(
      await database.tournamentMembership.count({
        where: {
          userId: completed.user.id,
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
      }),
      1
    );
  }));

test("concurrent invitations cannot create duplicate Judge identities for one email", () =>
  fixture(async ({ database, handlers, request }) => {
    const responses = await Promise.all([
      handlers.inviteJudge(
        request("POST", {
          userId: "admin-a",
          body: {
            tournamentId: "tournament-a",
            name: "Concurrent Judge One",
            email: "same-judge@example.test",
          },
        })
      ),
      handlers.inviteJudge(
        request("POST", {
          userId: "admin-a",
          body: {
            tournamentId: "tournament-a",
            name: "Concurrent Judge Two",
            email: "SAME-JUDGE@example.test",
          },
        })
      ),
    ]);
    assert.deepEqual(
      responses.map(({ status }) => status).sort(),
      [201, 409]
    );
    const contacts = await database.tournamentIdentity.findMany({
      where: {
        tournamentId: "tournament-a",
        contactEmail: { not: null },
      },
      select: { contactEmail: true },
    });
    assert.equal(
      contacts.filter(
        ({ contactEmail }) => contactEmail?.toLowerCase() === "same-judge@example.test"
      ).length,
      1
    );
  }));

test("ADMIN sends a first invitation only for an exact pending identity", () =>
  fixture(async ({ database, handlers, request, sender }) => {
    await database.judge.create({
      data: {
        id: "judge-unsent",
        tournamentId: "tournament-a",
        name: "Unsent Judge",
        accessCode: "legacy-unsent",
        tournamentIdentity: {
          create: {
            id: "identity-unsent",
            tournamentId: "tournament-a",
            type: "JUDGE",
            contactEmail: "unsent@example.test",
          },
        },
      },
    });
    const before = sender.messages.length;
    const sent = await handlers.mutateJudge(
      request("PATCH", {
        userId: "admin-a",
        body: {
          action: "SEND_INVITATION",
          tournamentId: "tournament-a",
          judgeId: "judge-unsent",
        },
      })
    );
    assert.equal(sent.status, 200);
    assert.deepEqual(await json(sent), {
      sent: true,
      deliveryAccepted: true,
    });
    assert.equal(sender.messages.length, before + 1);
    assert.equal(sender.messages.at(-1)?.recipientEmail, "unsent@example.test");

    const repeated = await handlers.mutateJudge(
      request("PATCH", {
        userId: "admin-a",
        body: {
          action: "SEND_INVITATION",
          tournamentId: "tournament-a",
          judgeId: "judge-unsent",
        },
      })
    );
    assert.equal(repeated.status, 409);
  }));

test("an inconsistent consumed invitation stays visible for ADMIN review", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.activationCredential.updateMany({
      where: { tournamentIdentityId: "identity-pending", status: "ACTIVE" },
      data: {
        status: "CONSUMED",
        consumedAt: now,
        encryptedCiphertext: null,
        encryptionIv: null,
        authenticationTag: null,
      },
    });
    const response = await handlers.listJudges(
      request("GET", { userId: "admin-a", tournamentId: "tournament-a" })
    );
    assert.equal(response.status, 200);
    const body = (await json(response)) as Array<Record<string, unknown>>;
    assert.equal(
      body.find(({ id }) => id === "judge-pending")?.invitationStatus,
      "CONFLICT"
    );
  }));

test("ADMIN can resend and revoke an invitation without creating authority", () =>
  fixture(async ({ database, handlers, request, sender }) => {
    const before = sender.messages.length;
    const resent = await handlers.mutateJudge(
      request("PATCH", {
        userId: "admin-a",
        body: {
          action: "RESEND_INVITATION",
          tournamentId: "tournament-a",
          judgeId: "judge-pending",
        },
      })
    );
    assert.equal(resent.status, 200);
    assert.equal(sender.messages.length, before + 1);

    const revoked = await handlers.mutateJudge(
      request("PATCH", {
        userId: "admin-a",
        body: {
          action: "REVOKE_INVITATION",
          tournamentId: "tournament-a",
          judgeId: "judge-pending",
          reason: "Judge is no longer attending",
        },
      })
    );
    assert.equal(revoked.status, 200);
    const credential = await database.activationCredential.findFirstOrThrow({
      where: { tournamentIdentityId: "identity-pending" },
      orderBy: { createdAt: "desc" },
    });
    assert.equal(credential.status, "REVOKED");
    assert.equal(credential.revocationReason, "Judge is no longer attending");
    assert.equal(
      await database.tournamentMembership.count({
        where: { tournamentId: "tournament-a", role: "JUDGE" },
      }),
      1
    );
  }));

test("revoking Judge access preserves identity, assignment, Ballot, comments, and revisions", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.pairing.create({
      data: {
        id: "pairing-a-unscored",
        tournamentId: "tournament-a",
        roundNumber: 2,
        room: "A102",
        prosecutionId: "team-a2",
        defenseId: "team-a1",
      },
    });
    await database.judgeAssignment.create({
      data: {
        id: "assignment-active-unscored",
        pairingId: "pairing-a-unscored",
        judgeId: "judge-active",
        position: "SCORING",
        status: "assigned",
      },
    });
    const response = await handlers.mutateJudge(
      request("PATCH", {
        userId: "admin-a",
        body: {
          action: "REVOKE_ACCESS",
          tournamentId: "tournament-a",
          judgeId: "judge-active",
        },
      })
    );
    assert.equal(response.status, 200);
    assert.equal(
      await database.tournamentMembership.count({
        where: {
          userId: "judge-user-a",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
      }),
      0
    );
    assert.ok(
      await database.tournamentIdentity.findUnique({
        where: { id: "identity-active" },
      })
    );
    assert.ok(
      await database.judgeAssignment.findUnique({
        where: { id: "assignment-active" },
      })
    );
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "assignment-active-unscored" },
        })
      ).status,
      "membership_revoked"
    );
    assert.equal(
      (
        await database.score.findUniqueOrThrow({ where: { id: "score-active" } })
      ).comment,
      "Preserved historical comment"
    );
    assert.ok(
      await database.ballot.findUnique({ where: { id: "ballot-active" } })
    );
    assert.ok(
      await database.ballotRevision.findUnique({
        where: { id: "revision-active" },
      })
    );
  }));

test("ADMIN restores only the exact active claimed Judge membership", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.tournamentMembership.delete({
      where: { id: "membership-judge-a" },
    });
    await database.judgeAssignment.update({
      where: { id: "assignment-active" },
      data: { status: "membership_revoked" },
    });

    const restored = await handlers.mutateJudge(
      request("PATCH", {
        userId: "admin-a",
        body: {
          action: "RESTORE_ACCESS",
          tournamentId: "tournament-a",
          judgeId: "judge-active",
        },
      })
    );
    assert.equal(restored.status, 200);
    assert.deepEqual(await json(restored), { restored: true });
    assert.deepEqual(
      await database.tournamentMembership.findUnique({
        where: {
          userId_tournamentId: {
            userId: "judge-user-a",
            tournamentId: "tournament-a",
          },
        },
        select: { role: true },
      }),
      { role: "JUDGE" }
    );
    assert.ok(
      await database.judgeAssignment.findUnique({
        where: { id: "assignment-active" },
      })
    );
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "assignment-active" },
        })
      ).status,
      "membership_revoked"
    );

    const repeated = await handlers.mutateJudge(
      request("PATCH", {
        userId: "admin-a",
        body: {
          action: "RESTORE_ACCESS",
          tournamentId: "tournament-a",
          judgeId: "judge-active",
        },
      })
    );
    assert.equal(repeated.status, 409);
  }));

test("concurrent access restoration creates exactly one JUDGE membership", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.tournamentMembership.delete({
      where: { id: "membership-judge-a" },
    });
    const responses = await Promise.all([
      handlers.mutateJudge(
        request("PATCH", {
          userId: "admin-a",
          body: {
            action: "RESTORE_ACCESS",
            tournamentId: "tournament-a",
            judgeId: "judge-active",
          },
        })
      ),
      handlers.mutateJudge(
        request("PATCH", {
          userId: "admin-a",
          body: {
            action: "RESTORE_ACCESS",
            tournamentId: "tournament-a",
            judgeId: "judge-active",
          },
        })
      ),
    ]);
    assert.deepEqual(
      responses.map(({ status }) => status).sort(),
      [200, 409]
    );
    assert.equal(
      await database.tournamentMembership.count({
        where: {
          userId: "judge-user-a",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
      }),
      1
    );
  }));

test("restore access rejects disabled, pending, and cross-tournament identities", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.tournamentMembership.delete({
      where: { id: "membership-judge-a" },
    });
    await database.user.update({
      where: { id: "judge-user-a" },
      data: { status: "DISABLED", disabledAt: now },
    });

    for (const judgeId of ["judge-active", "judge-pending", "judge-foreign"]) {
      const response = await handlers.mutateJudge(
        request("PATCH", {
          userId: "admin-a",
          body: {
            action: "RESTORE_ACCESS",
            tournamentId: "tournament-a",
            judgeId,
          },
        })
      );
      assert.ok([404, 409].includes(response.status));
    }
    assert.equal(
      await database.tournamentMembership.count({
        where: { userId: "judge-user-a", tournamentId: "tournament-a" },
      }),
      0
    );
  }));

test("Judge mutations require exact ADMIN scope, CSRF, origin, metadata, and JSON", () =>
  fixture(async ({ database, handlers, request }) => {
    const body = {
      action: "REVOKE_ACCESS",
      tournamentId: "tournament-a",
      judgeId: "judge-active",
    };
    const attempts = [
      request("PATCH", { body }),
      request("PATCH", { userId: "judge-user-a", body }),
      request("PATCH", { userId: "admin-b", body }),
      request("PATCH", { userId: "admin-a", csrf: "invalid", body }),
      request("PATCH", {
        userId: "admin-a",
        requestOrigin: "https://attacker.example",
        body,
      }),
      request("PATCH", {
        userId: "admin-a",
        fetchSite: "cross-site",
        body,
      }),
      request("PATCH", {
        userId: "admin-a",
        contentType: "text/plain",
        body,
      }),
    ];
    const statuses = [];
    for (const attempt of attempts) {
      statuses.push((await handlers.mutateJudge(attempt)).status);
    }
    assert.deepEqual(statuses, [401, 403, 403, 403, 403, 403, 403]);
    assert.equal(
      await database.tournamentMembership.count({
        where: { id: "membership-judge-a" },
      }),
      1
    );
  }));

test("concurrent invitation and access operations return operation-specific conflicts", async () => {
  const concurrentWrite = Object.assign(new Error("serialization failure"), {
    code: "P2034",
  });
  const handlers = createAdminJudgeManagementHandlers({
    database: {
      async $transaction() {
        throw concurrentWrite;
      },
    } as never,
    async authenticateRead() {
      return { userId: "admin-a", sessionId: "session-a" };
    },
    async authenticateMutation() {
      return { userId: "admin-a", sessionId: "session-a" };
    },
    getInvitations() {
      throw new Error("Invitation delivery must not run after a failed transaction.");
    },
    credentials: {
      async revoke() {
        throw new Error("Credential revocation must not run after a failed transaction.");
      },
    },
  });

  const invited = await handlers.inviteJudge(
    new Request(`${origin}/api/judges`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tournamentId: "tournament-a",
        name: "Concurrent Judge",
        email: "concurrent@example.test",
      }),
    })
  );
  assert.equal(invited.status, 409);
  assert.deepEqual(await json(invited), { error: "OPERATION_CONFLICT" });

  const revoked = await handlers.mutateJudge(
    new Request(`${origin}/api/judges`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "REVOKE_ACCESS",
        tournamentId: "tournament-a",
        judgeId: "judge-active",
      }),
    })
  );
  assert.equal(revoked.status, 409);
  assert.deepEqual(await json(revoked), { error: "ACCESS_CONFLICT" });
});

test("nested PostgreSQL serialization failures map to operation-specific conflicts", async () => {
  const nestedConflicts = [
    Object.assign(new Error("serialization failure"), {
      name: "DriverAdapterError",
      cause: { kind: "TransactionWriteConflict", originalCode: "40001" },
    }),
    Object.assign(new Error("serialization failure"), {
      meta: {
        driverAdapterError: {
          cause: { kind: "TransactionWriteConflict", originalCode: "40001" },
        },
      },
    }),
  ];

  for (const nestedConflict of nestedConflicts) {
    const handlers = createAdminJudgeManagementHandlers({
      database: {
        async $transaction() {
          throw nestedConflict;
        },
      } as never,
      async authenticateRead() {
        return { userId: "admin-a", sessionId: "session-a" };
      },
      async authenticateMutation() {
        return { userId: "admin-a", sessionId: "session-a" };
      },
      getInvitations() {
        throw new Error("Invitation delivery must not run after a failed transaction.");
      },
      credentials: {
        async revoke() {
          throw new Error("Credential revocation must not run after a failed transaction.");
        },
      },
    });

    const invited = await handlers.inviteJudge(
      new Request(`${origin}/api/judges`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tournamentId: "tournament-a",
          name: "Concurrent Judge",
          email: "concurrent@example.test",
        }),
      })
    );
    assert.equal(invited.status, 409);
    assert.deepEqual(await json(invited), { error: "OPERATION_CONFLICT" });

    const revoked = await handlers.mutateJudge(
      new Request(`${origin}/api/judges`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "REVOKE_ACCESS",
          tournamentId: "tournament-a",
          judgeId: "judge-active",
        }),
      })
    );
    assert.equal(revoked.status, 409);
    assert.deepEqual(await json(revoked), { error: "ACCESS_CONFLICT" });
  }
});
