import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import {
  createAdminJudgeManagementHandlers,
  JUDGE_DELETION_REVOCATION_REASON,
} from "../lib/authorization/admin-judge-management";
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

// The two production records the deletion feature was requested for, modeled
// exactly in a disposable database. Production data is never touched.
const ERRONEOUS_HENRY = "cmwgydttu000108l2zp2k865t";
const CORRECT_HENRY_WU = "cmwgyesjo000208l2q5yxrc5l";

const origin = "https://trialtab.example";
const now = new Date("2030-01-02T03:04:05.000Z");
const invitedAt = new Date("2030-01-01T00:00:00.000Z");
const week = 7 * 24 * 60 * 60 * 1000;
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

function activationIdFrom(message: InvitationEmailMessage | undefined) {
  const activationId = message?.text.match(/\/activate#id=(N1-[A-Z0-9-]+)/)?.[1];
  assert.ok(activationId, "invitation link was sent");
  return activationId;
}

// Lets a test observe the exact database the handlers use (for example, to
// make the Judge delete fail the way PostgreSQL does) without changing the
// fixture data or the other services.
type HandlerDatabaseWrapper = <T extends object>(database: T) => T;

async function makeFixture(wrapHandlerDatabase?: HandlerDatabaseWrapper) {
  const temporary = createDisposableTestDatabase("trialtab-judge-deletion-");
  deployCommittedMigrations(process.cwd(), temporary);
  const { PrismaClient } = await import("../app/generated/prisma/client");
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "numt-fall", name: "NUMT Fall", rounds: 4, format: "4v4" },
      { id: "other", name: "Other Tournament", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({
    data: [
      { id: "admin-numt" },
      { id: "admin-other" },
      { id: "henry-wu-user" },
      { id: "participant-numt" },
    ],
  });
  await database.userEmail.create({
    data: {
      id: "email-henry-wu",
      userId: "henry-wu-user",
      displayEmail: "henry.wu@example.test",
      normalizedEmail: "henry.wu@example.test",
      verifiedAt: invitedAt,
      isPrimary: true,
    },
  });
  await database.tournamentMembership.createMany({
    data: [
      { id: "m-admin-numt", userId: "admin-numt", tournamentId: "numt-fall", role: "ADMIN" },
      { id: "m-admin-other", userId: "admin-other", tournamentId: "other", role: "ADMIN" },
      { id: "m-henry-wu", userId: "henry-wu-user", tournamentId: "numt-fall", role: "JUDGE" },
      { id: "m-participant", userId: "participant-numt", tournamentId: "numt-fall", role: "PARTICIPANT" },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-1", tournamentId: "numt-fall", teamNumber: "101" },
      { id: "team-2", tournamentId: "numt-fall", teamNumber: "102" },
    ],
  });
  await database.pairing.createMany({
    data: [
      { id: "pairing-r1", tournamentId: "numt-fall", roundNumber: 1, room: "A101", prosecutionId: "team-1", defenseId: "team-2" },
      { id: "pairing-r2", tournamentId: "numt-fall", roundNumber: 2, room: "A102", prosecutionId: "team-2", defenseId: "team-1" },
    ],
  });
  await database.judge.createMany({
    data: [
      { id: ERRONEOUS_HENRY, tournamentId: "numt-fall", name: "Henry", accessCode: "unused-henry" },
      { id: CORRECT_HENRY_WU, tournamentId: "numt-fall", name: "Henry Wu", accessCode: "unused-henry-wu" },
      { id: "judge-legacy", tournamentId: "numt-fall", name: "Legacy Only", email: "legacy@example.test", accessCode: "legacy" },
      { id: "judge-other", tournamentId: "other", name: "Other Judge", accessCode: "other" },
    ],
  });
  await database.tournamentIdentity.createMany({
    data: [
      {
        id: "identity-henry",
        tournamentId: "numt-fall",
        type: "JUDGE",
        judgeId: ERRONEOUS_HENRY,
        contactEmail: "henry.typo@example.test",
        createdAt: invitedAt,
      },
      {
        id: "identity-henry-wu",
        tournamentId: "numt-fall",
        type: "JUDGE",
        judgeId: CORRECT_HENRY_WU,
        contactEmail: "henry.wu@example.test",
        claimedByUserId: "henry-wu-user",
        claimedAt: invitedAt,
        createdAt: invitedAt,
      },
      {
        id: "identity-other",
        tournamentId: "other",
        type: "JUDGE",
        judgeId: "judge-other",
        contactEmail: "other@example.test",
      },
    ],
  });
  // Henry Wu holds counted competition history that must never change.
  await database.judgeAssignment.create({
    data: { id: "assignment-henry-wu", pairingId: "pairing-r1", judgeId: CORRECT_HENRY_WU, position: "PRESIDING", status: "submitted" },
  });
  await database.ballot.create({
    data: {
      id: "ballot-henry-wu",
      pairingId: "pairing-r1",
      judgeAssignmentId: "assignment-henry-wu",
      judgeName: "Henry Wu",
      prosecutionTotal: 80,
      defenseTotal: 75,
      winnerTeamId: "team-1",
      margin: 5,
      provenance: "JUDGE_ONLINE",
      lifecycleStatus: "SUBMITTED",
      submitted: true,
    },
  });
  await database.score.create({
    data: { id: "score-henry-wu", ballotId: "ballot-henry-wu", side: "P", category: "opening", value: 8, comment: "Kept" },
  });
  await database.ballotRevision.create({
    data: {
      id: "revision-henry-wu",
      ballotId: "ballot-henry-wu",
      revisionNumber: 1,
      actorUserId: "henry-wu-user",
      actorRole: "JUDGE",
      action: "SUBMITTED",
      lifecycleStatus: "SUBMITTED",
      snapshotJson: JSON.stringify({ ballot: {}, scores: [], awardNominations: [] }),
    },
  });

  const credentials = createActivationCredentialLifecycleService({
    database,
    getKeyring: () =>
      parseActivationEncryptionKeyring({
        activeKeyVersion: "test-v1",
        encodedKeys: `test-v1:${Buffer.alloc(32, 17).toString("base64")}`,
      }),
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
  const sender = new FakeInvitationSender();
  const invitations = createInvitationSendingService({
    database,
    activationCredentials: credentials,
    deliveryTracking: createInvitationDeliveryTrackingService({ database }),
    emailSender: sender,
    applicationOrigin: origin,
  });

  // Henry: invited, email delivered (with a provider webhook), then revoked.
  await invitations.sendInitialInvitationForIdentity({
    tournamentIdentityId: "identity-henry",
    expiresAt: new Date(invitedAt.getTime() + week),
    now: invitedAt,
  });
  const henryAttempt = await database.invitationDeliveryAttempt.findFirstOrThrow({
    where: { activationCredential: { tournamentIdentityId: "identity-henry" } },
  });
  await database.invitationDeliveryAttempt.update({
    where: { id: henryAttempt.id },
    data: { status: "DELIVERED", deliveredAt: invitedAt },
  });
  await database.invitationDeliveryProviderEvent.create({
    data: {
      id: "event-henry-delivered",
      providerName: "fake",
      providerEventId: "evt-henry-1",
      providerEventType: "email.delivered",
      providerMessageId: henryAttempt.providerMessageId,
      invitationDeliveryAttemptId: henryAttempt.id,
      processedAt: invitedAt,
      processingOutcome: "APPLIED",
    },
  });
  await credentials.revoke({
    credentialId: henryAttempt.activationCredentialId,
    reason: "Duplicate roster entry",
    now: invitedAt,
  });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<string, Awaited<ReturnType<typeof sessions.createForUser>>>();
  for (const userId of ["admin-numt", "admin-other", "henry-wu-user", "participant-numt"]) {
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
    database: wrapHandlerDatabase ? wrapHandlerDatabase(database) : database,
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
    } = {}
  ) {
    const url = new URL(`${origin}/api/judges`);
    if (options.tournamentId) url.searchParams.set("tournamentId", options.tournamentId);
    const headers = new Headers();
    const session = options.userId ? issued.get(options.userId) : undefined;
    if (session) headers.set("cookie", `${configuration.cookieName}=${session.token}`);
    if (method !== "GET") {
      headers.set("origin", options.requestOrigin ?? origin);
      headers.set("sec-fetch-site", "same-origin");
      headers.set("content-type", "application/json");
      if (session) {
        headers.set(
          "x-numt-csrf",
          options.csrf ?? createSessionCsrfToken(session.session.id, csrfKeyring)
        );
      }
    }
    return new Request(url, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(options.body ?? {}),
    });
  }

  function deleteJudge(
    judgeId: string,
    options: { userId?: string; tournamentId?: string; csrf?: string; requestOrigin?: string } = {}
  ) {
    return handlers.mutateJudge(
      request("PATCH", {
        userId: options.userId ?? "admin-numt",
        csrf: options.csrf,
        requestOrigin: options.requestOrigin,
        body: {
          action: "DELETE_JUDGE",
          tournamentId: options.tournamentId ?? "numt-fall",
          judgeId,
        },
      })
    );
  }

  return { database, handlers, request, deleteJudge, sender, invitations, challenges, claims, temporary };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function fixture(
  run: (context: Fixture) => Promise<void>,
  wrapHandlerDatabase?: HandlerDatabaseWrapper
) {
  const context = await makeFixture(wrapHandlerDatabase);
  try {
    await run(context);
  } finally {
    await context.database.$disconnect();
    context.temporary.cleanup();
  }
}

// Every table, in full, so an assertion can prove nothing else changed.
async function snapshot(database: Fixture["database"]) {
  const order = { id: "asc" } as const;
  return {
    tournaments: await database.tournament.findMany({ orderBy: order }),
    users: await database.user.findMany({ orderBy: order }),
    userEmails: await database.userEmail.findMany({ orderBy: order }),
    sessions: await database.session.findMany({ orderBy: order }),
    memberships: await database.tournamentMembership.findMany({ orderBy: order }),
    roleGrants: await database.tournamentRoleGrant.findMany({ orderBy: order }),
    identities: await database.tournamentIdentity.findMany({ orderBy: order }),
    credentials: await database.activationCredential.findMany({ orderBy: order }),
    deliveryAttempts: await database.invitationDeliveryAttempt.findMany({ orderBy: order }),
    providerEvents: await database.invitationDeliveryProviderEvent.findMany({ orderBy: order }),
    judges: await database.judge.findMany({ orderBy: order }),
    conflicts: await database.judgeConflict.findMany({ orderBy: order }),
    assignments: await database.judgeAssignment.findMany({ orderBy: order }),
    pairings: await database.pairing.findMany({ orderBy: order }),
    ballots: await database.ballot.findMany({ orderBy: order }),
    scores: await database.score.findMany({ orderBy: order }),
    revisions: await database.ballotRevision.findMany({ orderBy: order }),
    userAccounts: await database.userAccount.findMany({ orderBy: order }),
  };
}

async function body(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

async function directory(context: Fixture, tournamentId = "numt-fall") {
  const response = await context.handlers.listJudges(
    context.request("GET", { userId: "admin-numt", tournamentId })
  );
  assert.equal(response.status, 200);
  return (await response.json()) as Array<Record<string, unknown>>;
}

test("Henry case: the erroneous revoked entry is deletable and the active Henry Wu is protected", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    const listed = await directory(context);
    const byId = new Map(listed.map((judge) => [judge.id, judge]));
    assert.equal(byId.get(ERRONEOUS_HENRY)?.deletable, true);
    assert.equal(byId.get(ERRONEOUS_HENRY)?.invitationStatus, "REVOKED");
    assert.equal(byId.get(CORRECT_HENRY_WU)?.deletable, false);
    assert.equal(byId.get(CORRECT_HENRY_WU)?.accessStatus, "ACTIVE");

    // Deleting Henry Wu is refused and changes nothing at all.
    const before = await snapshot(database);
    const refused = await deleteJudge(CORRECT_HENRY_WU);
    assert.equal(refused.status, 409);
    assert.deepEqual(await body(refused), { error: "JUDGE_NOT_DELETABLE" });
    assert.deepEqual(await snapshot(database), before);

    // Deleting Henry removes only his roster row and retires his identity.
    const deleted = await deleteJudge(ERRONEOUS_HENRY);
    assert.equal(deleted.status, 200);
    assert.deepEqual(await body(deleted), { deleted: true });
    const after = await snapshot(database);

    assert.deepEqual(
      after.judges.map(({ id }) => id).sort(),
      before.judges.map(({ id }) => id).filter((id) => id !== ERRONEOUS_HENRY).sort()
    );
    const retired = after.identities.find(({ id }) => id === "identity-henry");
    const original = before.identities.find(({ id }) => id === "identity-henry");
    assert.ok(retired && original);
    assert.deepEqual(
      { ...retired, updatedAt: original.updatedAt },
      {
        ...original,
        judgeId: null,
        retiredAt: now,
        retiredJudgeName: "Henry",
      }
    );

    // The already-revoked credential keeps its own reason and timestamps, and
    // every delivery attempt and provider event is byte-for-byte preserved.
    assert.deepEqual(after.credentials, before.credentials);
    const henryCredential = after.credentials.find(
      ({ tournamentIdentityId }) => tournamentIdentityId === "identity-henry"
    );
    assert.equal(henryCredential?.status, "REVOKED");
    assert.equal(henryCredential?.revocationReason, "Duplicate roster entry");
    assert.deepEqual(after.deliveryAttempts, before.deliveryAttempts);
    assert.deepEqual(after.providerEvents, before.providerEvents);
    assert.equal(after.deliveryAttempts.length, 1);
    assert.equal(after.providerEvents.length, 1);

    // Everything else, including all of Henry Wu's identity, account,
    // membership, grants, assignment, Ballot, score, and revision, is unchanged.
    const { judges: _beforeJudges, identities: _beforeIdentities, ...beforeRest } = before;
    const { judges: _afterJudges, identities: afterIdentities, ...afterRest } = after;
    void _beforeJudges;
    void _beforeIdentities;
    void _afterJudges;
    assert.deepEqual(afterRest, beforeRest);
    assert.deepEqual(
      afterIdentities.filter(({ id }) => id !== "identity-henry"),
      before.identities.filter(({ id }) => id !== "identity-henry")
    );

    const relisted = await directory(context);
    // The directory orders by name: "Henry Wu" before "Legacy Only".
    assert.deepEqual(relisted.map(({ id }) => id), [CORRECT_HENRY_WU, "judge-legacy"]);

    // A repeated delete reports the Judge as gone, without side effects.
    const settled = await snapshot(database);
    const again = await deleteJudge(ERRONEOUS_HENRY);
    assert.equal(again.status, 404);
    assert.deepEqual(await snapshot(database), settled);
  }));

test("deleting a Judge with an outstanding invitation invalidates the link but keeps delivery history", () =>
  fixture(async (context) => {
    const { database, handlers, request, deleteJudge, sender, claims } = context;
    const invited = await handlers.inviteJudge(
      request("POST", {
        userId: "admin-numt",
        body: { tournamentId: "numt-fall", name: "Pending Typo", email: "pending@example.test" },
      })
    );
    assert.equal(invited.status, 201);
    const activationId = activationIdFrom(sender.messages.at(-1));
    const judge = await database.judge.findFirstOrThrow({ where: { name: "Pending Typo" } });
    const identity = await database.tournamentIdentity.findUniqueOrThrow({ where: { judgeId: judge.id } });
    const attemptsBefore = await database.invitationDeliveryAttempt.findMany({
      where: { activationCredential: { tournamentIdentityId: identity.id } },
    });
    assert.equal(attemptsBefore.length, 1);
    assert.equal(
      (await claims.preview({ activationId, now })).kind,
      "AVAILABLE",
      "the link works before deletion"
    );
    assert.equal(
      (await directory(context)).find(({ id }) => id === judge.id)?.deletable,
      true
    );

    const deleted = await deleteJudge(judge.id);
    assert.equal(deleted.status, 200);

    const credential = await database.activationCredential.findFirstOrThrow({
      where: { tournamentIdentityId: identity.id },
    });
    assert.equal(credential.status, "REVOKED");
    assert.equal(credential.revocationReason, JUDGE_DELETION_REVOCATION_REASON);
    assert.deepEqual(credential.revokedAt, now);
    assert.equal(credential.encryptedCiphertext, null);
    assert.equal(credential.encryptionIv, null);
    assert.equal(credential.authenticationTag, null);
    assert.deepEqual(
      await database.invitationDeliveryAttempt.findMany({
        where: { activationCredentialId: credential.id },
      }),
      attemptsBefore
    );
    const retired = await database.tournamentIdentity.findUniqueOrThrow({ where: { id: identity.id } });
    assert.equal(retired.judgeId, null);
    assert.equal(retired.retiredJudgeName, "Pending Typo");
    assert.equal(retired.contactEmail, "pending@example.test");

    // The emailed link can no longer be previewed or claimed.
    assert.deepEqual(await claims.preview({ activationId, now }), { kind: "UNAVAILABLE" });
    assert.deepEqual(
      await claims.prepareAccountEstablishment({ activationId, email: "pending@example.test", now }),
      { kind: "GENERIC_NOOP" }
    );
    const challenge = await context.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "pending@example.test",
      now,
    });
    await assert.rejects(
      claims.completeAccountEstablishment({
        activationId,
        challengeSelector: challenge.selector,
        otp: challenge.otp,
        presentedSession: null,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ACTIVATION_INVALID_OR_UNAVAILABLE"
    );
    assert.equal(
      await database.tournamentMembership.count({ where: { tournamentId: "numt-fall", role: "JUDGE" } }),
      1,
      "only Henry Wu holds a JUDGE membership"
    );

    // The same address can be invited again under the corrected name.
    const reinvited = await handlers.inviteJudge(
      request("POST", {
        userId: "admin-numt",
        body: { tournamentId: "numt-fall", name: "Pending Corrected", email: "PENDING@example.test" },
      })
    );
    assert.equal(reinvited.status, 201);
    // A live duplicate is still refused.
    const duplicate = await handlers.inviteJudge(
      request("POST", {
        userId: "admin-numt",
        body: { tournamentId: "numt-fall", name: "Pending Again", email: "pending@example.test" },
      })
    );
    assert.equal(duplicate.status, 409);
  }));

test("a never-invited roster entry is deleted without creating or touching identity records", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    const before = await snapshot(database);
    const deleted = await deleteJudge("judge-legacy");
    assert.equal(deleted.status, 200);
    const after = await snapshot(database);
    assert.equal(after.judges.some(({ id }) => id === "judge-legacy"), false);
    assert.deepEqual(after.identities, before.identities);
    assert.deepEqual(after.credentials, before.credentials);
  }));

test("Judge deletion is ADMIN-only, tournament-scoped, and CSRF/origin protected", () =>
  fixture(async (context) => {
    const { database, handlers, request, deleteJudge } = context;
    const before = await snapshot(database);

    const anonymous = await handlers.mutateJudge(
      request("PATCH", {
        body: { action: "DELETE_JUDGE", tournamentId: "numt-fall", judgeId: ERRONEOUS_HENRY },
      })
    );
    assert.equal(anonymous.status, 401);
    for (const userId of ["henry-wu-user", "participant-numt", "admin-other"]) {
      assert.equal((await deleteJudge(ERRONEOUS_HENRY, { userId })).status, 403, userId);
    }
    // An ADMIN of another tournament cannot reach this Judge through their own scope.
    assert.equal(
      (await deleteJudge(ERRONEOUS_HENRY, { userId: "admin-other", tournamentId: "other" })).status,
      404
    );
    // An ADMIN cannot delete another tournament's Judge through their own scope.
    assert.equal((await deleteJudge("judge-other")).status, 404);
    assert.equal(
      (await deleteJudge(ERRONEOUS_HENRY, { csrf: "forged" })).status,
      403
    );
    assert.equal(
      (await deleteJudge(ERRONEOUS_HENRY, { requestOrigin: "https://evil.example" })).status,
      403
    );
    assert.equal(
      (
        await handlers.mutateJudge(
          request("PATCH", {
            userId: "admin-numt",
            body: { action: "DELETE_JUDGE", tournamentId: "numt-fall" },
          })
        )
      ).status,
      400
    );
    assert.deepEqual(await snapshot(database), before);
  }));

test("assignments, conflicts, legacy logins, and consumed invitations block deletion", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    await database.judge.createMany({
      data: [
        { id: "judge-assigned", tournamentId: "numt-fall", name: "Assigned", accessCode: "a" },
        { id: "judge-conflict", tournamentId: "numt-fall", name: "Conflicted", accessCode: "b" },
        { id: "judge-login", tournamentId: "numt-fall", name: "Legacy Login", accessCode: "c" },
        { id: "judge-consumed", tournamentId: "numt-fall", name: "Consumed", accessCode: "d" },
      ],
    });
    // A revoked-membership assignment without a Ballot still blocks deletion.
    await database.judgeAssignment.create({
      data: { id: "assignment-blocking", pairingId: "pairing-r2", judgeId: "judge-assigned", position: "SCORING", status: "membership_revoked" },
    });
    await database.judgeConflict.create({
      data: { id: "conflict-1", judgeId: "judge-conflict", teamId: "team-1" },
    });
    await database.userAccount.create({
      data: { id: "legacy-account", tournamentId: "numt-fall", role: "JUDGE", name: "Legacy Login", accessCode: "legacy-login", judgeId: "judge-login" },
    });
    await database.tournamentIdentity.create({
      data: { id: "identity-consumed", tournamentId: "numt-fall", type: "JUDGE", judgeId: "judge-consumed", contactEmail: "consumed@example.test" },
    });
    await database.activationCredential.create({
      data: {
        id: "credential-consumed",
        tournamentIdentityId: "identity-consumed",
        verifier: Uint8Array.from(Buffer.alloc(32, 5)),
        encryptionKeyVersion: "test-v1",
        status: "CONSUMED",
        expiresAt: new Date(now.getTime() + week),
        consumedAt: now,
      },
    });

    const listed = new Map((await directory(context)).map((judge) => [judge.id, judge.deletable]));
    const before = await snapshot(database);
    for (const judgeId of ["judge-assigned", "judge-conflict", "judge-login", "judge-consumed"]) {
      assert.equal(listed.get(judgeId), false, judgeId);
      const refused = await deleteJudge(judgeId);
      assert.equal(refused.status, 409, judgeId);
      assert.deepEqual(await body(refused), { error: "JUDGE_NOT_DELETABLE" });
    }
    assert.deepEqual(await snapshot(database), before);
  }));

test("deletion re-checks eligibility server-side when the roster changed after it was loaded", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    // The ADMIN loaded a roster in which Henry was deletable...
    assert.equal(
      (await directory(context)).find(({ id }) => id === ERRONEOUS_HENRY)?.deletable,
      true
    );
    // ...then Henry was assigned to a round before the confirmation was sent.
    await database.judgeAssignment.create({
      data: { id: "assignment-late", pairingId: "pairing-r2", judgeId: ERRONEOUS_HENRY, position: "SCORING" },
    });
    const before = await snapshot(database);
    const refused = await deleteJudge(ERRONEOUS_HENRY);
    assert.equal(refused.status, 409);
    assert.deepEqual(await body(refused), { error: "JUDGE_NOT_DELETABLE" });
    assert.deepEqual(await snapshot(database), before);
  }));

test("a Judge who claims the invitation before confirmation can no longer be deleted", () =>
  fixture(async (context) => {
    const { database, handlers, request, deleteJudge, sender, claims, challenges } = context;
    assert.equal(
      (
        await handlers.inviteJudge(
          request("POST", {
            userId: "admin-numt",
            body: { tournamentId: "numt-fall", name: "Fast Claimer", email: "fast@example.test" },
          })
        )
      ).status,
      201
    );
    const activationId = activationIdFrom(sender.messages.at(-1));
    const judge = await database.judge.findFirstOrThrow({ where: { name: "Fast Claimer" } });
    assert.equal(
      (await directory(context)).find(({ id }) => id === judge.id)?.deletable,
      true
    );
    const challenge = await challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "fast@example.test",
      now,
    });
    await claims.completeAccountEstablishment({
      activationId,
      challengeSelector: challenge.selector,
      otp: challenge.otp,
      presentedSession: null,
      now,
    });
    const before = await snapshot(database);
    const refused = await deleteJudge(judge.id);
    assert.equal(refused.status, 409);
    assert.deepEqual(await snapshot(database), before);
  }));

test("concurrent deletes of one Judge delete exactly once", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    const responses = await Promise.all([
      deleteJudge(ERRONEOUS_HENRY),
      deleteJudge(ERRONEOUS_HENRY),
      deleteJudge(ERRONEOUS_HENRY),
    ]);
    const statuses = responses.map(({ status }) => status);
    assert.equal(statuses.filter((status) => status === 200).length, 1, statuses.join(","));
    assert.ok(statuses.every((status) => [200, 404, 409].includes(status)), statuses.join(","));
    assert.equal(await database.judge.count({ where: { id: ERRONEOUS_HENRY } }), 0);
    const identity = await database.tournamentIdentity.findUniqueOrThrow({ where: { id: "identity-henry" } });
    assert.equal(identity.judgeId, null);
    assert.equal(identity.retiredJudgeName, "Henry");
    assert.equal(await database.invitationDeliveryAttempt.count(), 1);
  }));

test("deletion racing an assignment or a resend never leaves an assigned or claimable deleted Judge", () =>
  fixture(async (context) => {
    const { database, handlers, request, deleteJudge, invitations } = context;
    const outcomes = new Set<number>();
    for (let round = 0; round < 6; round += 1) {
      const judgeId = `race-judge-${round}`;
      await database.judge.create({
        data: { id: judgeId, tournamentId: "numt-fall", name: `Race ${round}`, accessCode: `race-${round}` },
      });
      const identity = await database.tournamentIdentity.create({
        data: { tournamentId: "numt-fall", type: "JUDGE", judgeId, contactEmail: `race-${round}@example.test` },
      });
      await invitations.sendInitialInvitationForIdentity({
        tournamentIdentityId: identity.id,
        expiresAt: new Date(now.getTime() + week),
        now,
      });

      // Stagger the competing writes so both orderings are exercised: in
      // even rounds they start before the deletion, in odd rounds after it.
      const deletionFirst = round % 2 === 1;
      const after = <T,>(delay: number, operation: () => Promise<T>) =>
        delay === 0
          ? operation()
          : new Promise<void>((resolve) => setTimeout(resolve, delay)).then(operation);
      const later = <T,>(operation: () => Promise<T>) => after(deletionFirst ? 30 : 0, operation);
      const [assigned, resent, deleted] = await Promise.allSettled([
        later(() =>
          database.judgeAssignment.create({
            data: { pairingId: "pairing-r2", judgeId, position: "SCORING" },
          })
        ),
        later(() =>
          handlers.mutateJudge(
            request("PATCH", {
              userId: "admin-numt",
              body: { action: "RESEND_INVITATION", tournamentId: "numt-fall", judgeId },
            })
          )
        ),
        after(deletionFirst ? 0 : 30, () => deleteJudge(judgeId)),
      ]);
      outcomes.add(deleted.status === "fulfilled" ? deleted.value.status : 0);
      assert.equal(deleted.status, "fulfilled");
      const deleteStatus = deleted.status === "fulfilled" ? deleted.value.status : 0;
      assert.ok([200, 409].includes(deleteStatus), `round ${round}: ${deleteStatus}`);
      const judgeExists = (await database.judge.count({ where: { id: judgeId } })) === 1;
      const assignments = await database.judgeAssignment.count({ where: { judgeId } });
      if (deleteStatus === 200) {
        assert.equal(judgeExists, false);
        assert.equal(assigned.status, "rejected", "an assignment cannot reference a deleted Judge");
        assert.equal(assignments, 0);
        assert.equal(
          await database.activationCredential.count({
            where: { tournamentIdentityId: identity.id, status: "ACTIVE" },
          }),
          0,
          "no usable invitation survives deletion"
        );
      } else {
        assert.equal(judgeExists, true);
        const retired = await database.tournamentIdentity.findUniqueOrThrow({ where: { id: identity.id } });
        assert.equal(retired.judgeId, judgeId);
        assert.equal(retired.retiredAt, null);
      }
      void resent;
    }
    assert.deepEqual([...outcomes].sort(), [200, 409], "both race orderings ran");
  }));

test("the database refuses to delete a referenced Judge or to claim a retired identity", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    // Direct deletes are refused by ON DELETE RESTRICT, never cascaded.
    await assert.rejects(database.judge.delete({ where: { id: CORRECT_HENRY_WU } }));
    await assert.rejects(database.judge.delete({ where: { id: ERRONEOUS_HENRY } }));
    assert.equal(await database.judge.count({ where: { id: { in: [ERRONEOUS_HENRY, CORRECT_HENRY_WU] } } }), 2);

    assert.equal((await deleteJudge(ERRONEOUS_HENRY)).status, 200);
    // A retired identity can never be claimed or re-pointed without its marker.
    await assert.rejects(
      database.tournamentIdentity.update({
        where: { id: "identity-henry" },
        data: { claimedByUserId: "participant-numt", claimedAt: now },
      })
    );
    await assert.rejects(
      database.tournamentIdentity.update({
        where: { id: "identity-henry" },
        data: { retiredAt: null, retiredJudgeName: null },
      })
    );
    // A Judge identity without a Judge requires the retirement marker.
    await assert.rejects(
      database.tournamentIdentity.create({
        data: { tournamentId: "numt-fall", type: "JUDGE", contactEmail: "orphan@example.test" },
      })
    );
    await assert.rejects(
      database.tournamentIdentity.create({
        data: { tournamentId: "numt-fall", type: "JUDGE", retiredAt: now, retiredJudgeName: "   " },
      })
    );
    // Participants and live Judge identities never carry retirement fields.
    await database.teamMember.create({ data: { id: "member-1", teamId: "team-1", name: "Member" } });
    await assert.rejects(
      database.tournamentIdentity.create({
        data: { tournamentId: "numt-fall", type: "PARTICIPANT", teamMemberId: "member-1", retiredAt: now, retiredJudgeName: "x" },
      })
    );
    await assert.rejects(
      database.tournamentIdentity.update({
        where: { id: "identity-henry-wu" },
        data: { retiredAt: now, retiredJudgeName: "Henry Wu" },
      })
    );
    const retired = await database.tournamentIdentity.findUniqueOrThrow({ where: { id: "identity-henry" } });
    assert.equal(retired.claimedByUserId, null);
    assert.equal(retired.retiredJudgeName, "Henry");
  }));

// PostgreSQL through @prisma/adapter-neon: the adapter maps only 23503 to a
// Prisma code. ON DELETE RESTRICT raises 23001 (restrict_violation), which a
// local PostgreSQL 18 rehearsal observed for both races below. Prisma has no
// code for it, so the model query rethrows the DriverAdapterError itself, with
// the SQLSTATE only in cause.originalCode. This builds that exact shape.
function postgresqlDriverAdapterError(sqlState: string, message: string) {
  return Object.assign(new Error(message), {
    name: "DriverAdapterError",
    cause: {
      originalCode: sqlState,
      originalMessage: message,
      kind: "postgres",
      code: sqlState,
      severity: "ERROR",
      message,
    },
  });
}

// Runs the handler's real transaction, but makes its final Judge delete fail
// the way PostgreSQL does when a concurrent transaction committed a row that
// references the Judge. Every earlier write in that transaction (credential
// revocation, identity retirement) must then roll back.
function failJudgeDeleteWith(error: () => Error): HandlerDatabaseWrapper {
  return <T extends object>(database: T) => {
    const withFailingDelete = (client: object) =>
      new Proxy(client, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver);
          if (property !== "judge") return value;
          return new Proxy(value as object, {
            get(judge, judgeProperty, judgeReceiver) {
              if (judgeProperty === "deleteMany") {
                return async () => {
                  throw error();
                };
              }
              return Reflect.get(judge, judgeProperty, judgeReceiver);
            },
          });
        },
      });
    return new Proxy(database, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (property !== "$transaction" || typeof value !== "function") return value;
        return (operation: unknown, options?: unknown) =>
          typeof operation === "function"
            ? value.call(
                target,
                (tx: object) => (operation as (tx: object) => unknown)(withFailingDelete(tx)),
                options
              )
            : value.call(target, operation, options);
      },
    });
  };
}

const restrictViolation = () =>
  postgresqlDriverAdapterError(
    "23001",
    'update or delete on table "Judge" violates RESTRICT setting of foreign key constraint'
  );

test("PostgreSQL: an assignment committed during deletion returns 409 and rolls back the revocation and retirement", () =>
  fixture(async (context) => {
    const { database, deleteJudge, invitations } = context;
    // An invited Judge with a live link, so the deletion's transaction revokes
    // a credential and retires the identity before its Judge delete fails.
    await database.judge.create({
      data: { id: "pg-race-assign", tournamentId: "numt-fall", name: "PG Race", accessCode: "pg-race-assign" },
    });
    const identity = await database.tournamentIdentity.create({
      data: { tournamentId: "numt-fall", type: "JUDGE", judgeId: "pg-race-assign", contactEmail: "pg-race@example.test" },
    });
    await invitations.sendInitialInvitationForIdentity({
      tournamentIdentityId: identity.id,
      expiresAt: new Date(now.getTime() + week),
      now,
    });
    assert.equal(
      await database.activationCredential.count({ where: { tournamentIdentityId: identity.id, status: "ACTIVE" } }),
      1
    );
    const before = await snapshot(database);

    const response = await deleteJudge("pg-race-assign");
    assert.equal(response.status, 409);
    assert.deepEqual(await body(response), { error: "OPERATION_CONFLICT" });
    // No partial deletion and no credential change: every table is identical.
    assert.deepEqual(await snapshot(database), before);
  }, failJudgeDeleteWith(restrictViolation)));

test("PostgreSQL: a first invitation committed during deletion of a never-invited Judge returns 409 and changes nothing", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    await database.judge.create({
      data: { id: "pg-race-invite", tournamentId: "numt-fall", name: "PG Invite Race", accessCode: "pg-race-invite" },
    });
    const before = await snapshot(database);

    const response = await deleteJudge("pg-race-invite");
    assert.equal(response.status, 409);
    assert.deepEqual(await body(response), { error: "OPERATION_CONFLICT" });
    assert.deepEqual(await snapshot(database), before);
  }, failJudgeDeleteWith(restrictViolation)));

test("PostgreSQL: the erroneous Henry's deletion maps an identity CHECK refusal (23514) to 409 and keeps his history", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    const before = await snapshot(database);
    const response = await deleteJudge(ERRONEOUS_HENRY);
    assert.equal(response.status, 409);
    assert.deepEqual(await snapshot(database), before);
  }, failJudgeDeleteWith(() => postgresqlDriverAdapterError("23514", 'violates check constraint "TournamentIdentity_type_target_check"'))));

test("PostgreSQL: unrelated driver errors during deletion are not reported as conflicts", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    const before = await snapshot(database);
    // 42501: the runtime role lacks DELETE on Judge (grant not applied).
    const response = await deleteJudge(ERRONEOUS_HENRY);
    assert.equal(response.status, 503);
    assert.deepEqual(await body(response), { error: "SERVICE_UNAVAILABLE" });
    assert.deepEqual(await snapshot(database), before);
  }, failJudgeDeleteWith(() => postgresqlDriverAdapterError("42501", 'permission denied for table "Judge"'))));

test("PostgreSQL: a restrict SQLSTATE on a non-adapter error object is still not a conflict", () =>
  fixture(async (context) => {
    const { database, deleteJudge } = context;
    const before = await snapshot(database);
    const response = await deleteJudge(ERRONEOUS_HENRY);
    assert.equal(response.status, 503);
    assert.deepEqual(await snapshot(database), before);
  }, failJudgeDeleteWith(() =>
    Object.assign(new Error("unrelated"), { cause: { originalCode: "23001" } })
  )));
