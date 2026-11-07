import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createActivationClaimService } from "../lib/identity/activation-claim";
import { createActivationCredentialLifecycleService } from "../lib/identity/activation-credential-lifecycle";
import { parseActivationEncryptionKeyring } from "../lib/identity/activation-credential";
import { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import { parseAuthenticationOtpKeyring } from "../lib/identity/authentication-challenge";
import {
  createSessionInTransaction,
  createSessionLifecycleService,
  revokeSessionInTransaction,
} from "../lib/identity/session-lifecycle";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const now = new Date("2030-01-02T03:04:05.000Z");
const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);
const activationKeys = parseActivationEncryptionKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 71).toString("base64")}`,
});
const otpKeys = parseAuthenticationOtpKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 72).toString("base64")}`,
});

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-activation-claim-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  await database.tournament.createMany({
    data: [
      { id: "tournament-1", name: "Tournament One", rounds: 4, format: "4v4" },
      { id: "tournament-2", name: "Tournament Two", rounds: 4, format: "4v4" },
    ],
  });
  await database.team.create({
    data: {
      id: "team-1",
      tournamentId: "tournament-1",
      teamNumber: "101",
      name: "Owls",
    },
  });
  await database.teamMember.create({
    data: { id: "member-1", teamId: "team-1", name: "Participant Person" },
  });
  await database.judge.create({
    data: {
      id: "judge-1",
      tournamentId: "tournament-1",
      name: "Judge Person",
      accessCode: "legacy-only",
    },
  });
  await database.tournamentIdentity.createMany({
    data: [
      {
        id: "judge-identity",
        tournamentId: "tournament-1",
        type: "JUDGE",
        judgeId: "judge-1",
        contactEmail: "judge-invite@example.test",
      },
      {
        id: "participant-identity",
        tournamentId: "tournament-1",
        type: "PARTICIPANT",
        teamMemberId: "member-1",
        contactEmail: "participant-invite@example.test",
      },
    ],
  });
  const activationCredentials = createActivationCredentialLifecycleService({
    database,
    getKeyring: () => activationKeys,
  });
  const challenges = createAuthenticationChallengeLifecycleService({
    database,
    getKeyring: () => otpKeys,
  });
  const claims = createActivationClaimService({
    database,
    challenges,
    createSessionInTransaction,
    revokeSessionInTransaction,
  });
  return {
    temporary,
    database,
    claims,
    challenges,
    sessions: createSessionLifecycleService({ database }),
    async issue(identityId: string) {
      return activationCredentials.createForIdentity({
        tournamentIdentityId: identityId,
        expiresAt,
        now,
      });
    },
    async cleanup() {
      await database.$disconnect();
      temporary.cleanup();
    },
  };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const fixture = await makeFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function createUser(
  fixture: Fixture,
  id: string,
  email = `${id}@example.test`
) {
  await fixture.database.user.create({ data: { id } });
  await fixture.database.userEmail.create({
    data: {
      id: `${id}-email`,
      userId: id,
      displayEmail: email,
      normalizedEmail: email.toLowerCase(),
      verifiedAt: now,
      isPrimary: true,
    },
  });
}

test("activation preview is minimal, non-consuming, and rejects every unavailable credential alike", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const valid = await fixture.claims.preview({ activationId: issued.activationId, now });
    assert.deepEqual(valid, {
      kind: "AVAILABLE",
      identity: {
        type: "JUDGE",
        displayName: "Judge Person",
        tournament: { id: "tournament-1", name: "Tournament One" },
      },
    });
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
    assert.equal(await fixture.database.user.count(), 0);
    assert.deepEqual(
      await fixture.claims.preview({ activationId: "not-an-activation-id", now }),
      { kind: "UNAVAILABLE" }
    );
    await fixture.database.activationCredential.update({
      where: { id: issued.credential.id },
      data: {
        status: "REVOKED",
        revokedAt: now,
        revocationReason: "test",
        encryptedCiphertext: null,
        encryptionIv: null,
        authenticationTag: null,
      },
    });
    assert.deepEqual(
      await fixture.claims.preview({ activationId: issued.activationId, now }),
      { kind: "UNAVAILABLE" }
    );
  }));

test("participant preview exposes only the safe operational projection", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("participant-identity");
    assert.deepEqual(
      await fixture.claims.preview({ activationId: issued.activationId, now }),
      {
        kind: "AVAILABLE",
        identity: {
          type: "PARTICIPANT",
          displayName: "Participant Person",
          tournament: { id: "tournament-1", name: "Tournament One" },
        },
      }
    );
  }));

test("consumed credentials and identities claimed after issuance share the unavailable preview", () =>
  withFixture(async (fixture) => {
    const judgeCredential = await fixture.issue("judge-identity");
    const participantCredential = await fixture.issue("participant-identity");
    await fixture.database.activationCredential.update({
      where: { id: participantCredential.credential.id },
      data: {
        status: "CONSUMED",
        consumedAt: now,
        encryptedCiphertext: null,
        encryptionIv: null,
        authenticationTag: null,
      },
    });
    await fixture.database.user.create({ data: { id: "late-claimant" } });
    await fixture.database.tournamentIdentity.update({
      where: { id: "judge-identity" },
      data: { claimedByUserId: "late-claimant", claimedAt: now },
    });
    assert.deepEqual(
      await fixture.claims.preview({
        activationId: participantCredential.activationId,
        now,
      }),
      { kind: "UNAVAILABLE" }
    );
    assert.deepEqual(
      await fixture.claims.preview({ activationId: judgeCredential.activationId, now }),
      { kind: "UNAVAILABLE" }
    );
  }));

test("new account establishment atomically consumes both proofs and creates minimum authority", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const challenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "judge-invite@example.test",
      now,
    });
    const completed = await fixture.claims.completeAccountEstablishment({
      activationId: issued.activationId,
      challengeSelector: challenge.selector,
      otp: challenge.otp,
      presentedSession: null,
      now,
    });

    const user = await fixture.database.user.findUniqueOrThrow({
      where: { id: completed.user.id },
      include: { emails: true, memberships: true, claimedTournamentIdentities: true },
    });
    assert.equal(user.status, "ACTIVE");
    assert.deepEqual(
      user.emails.map(({ displayEmail, normalizedEmail, isPrimary }) => ({
        displayEmail,
        normalizedEmail,
        isPrimary,
      })),
      [
        {
          displayEmail: "judge-invite@example.test",
          normalizedEmail: "judge-invite@example.test",
          isPrimary: true,
        },
      ]
    );
    assert.equal(user.memberships.length, 1);
    assert.equal(user.memberships[0].role, "JUDGE");
    assert.equal(user.claimedTournamentIdentities[0].id, "judge-identity");
    assert.ok(user.claimedTournamentIdentities[0].claimedAt);
    const credential = await fixture.database.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });
    assert.equal(credential.status, "CONSUMED");
    assert.ok(credential.consumedAt);
    assert.equal(credential.encryptedCiphertext, null);
    assert.equal(credential.encryptionIv, null);
    assert.equal(credential.authenticationTag, null);
    assert.equal(
      (await fixture.database.authenticationChallenge.findUniqueOrThrow({
        where: { id: challenge.challenge.id },
      })).status,
      "CONSUMED"
    );
    assert.equal(await fixture.database.session.count(), 1);
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "judge-identity" },
      })).contactEmail,
      "judge-invite@example.test"
    );
  }));

test("Judge account establishment rejects a verified email that does not match the invitation", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const challenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "forwarded-to@example.test",
      now,
    });

    await assert.rejects(
      fixture.claims.completeAccountEstablishment({
        activationId: issued.activationId,
        challengeSelector: challenge.selector,
        otp: challenge.otp,
        presentedSession: null,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "CLAIM_CONFLICT"
    );

    assert.equal(await fixture.database.user.count(), 0);
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (await fixture.database.authenticationChallenge.findUniqueOrThrow({
        where: { id: challenge.challenge.id },
      })).status,
      "ACTIVE"
    );
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
  }));

test("Participant account establishment binds the intended email and preserves proofs on mismatch", () =>
  withFixture(async (fixture) => {
    await fixture.database.tournamentIdentity.update({
      where: { id: "participant-identity" },
      data: { contactEmail: "Participant-Invite@Example.Test" },
    });
    const issued = await fixture.issue("participant-identity");
    assert.deepEqual(
      await fixture.claims.prepareAccountEstablishment({
        activationId: issued.activationId,
        email: "forwarded-to@example.test",
        now,
      }),
      { kind: "GENERIC_NOOP" }
    );
    assert.deepEqual(
      await fixture.claims.prepareAccountEstablishment({
        activationId: issued.activationId,
        email: "participant-invite@example.test",
        now,
      }),
      {
        kind: "ELIGIBLE",
        email: "participant-invite@example.test",
        normalizedEmail: "participant-invite@example.test",
      }
    );
    const forwardedChallenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "forwarded-to@example.test",
      now,
    });

    await assert.rejects(
      fixture.claims.completeAccountEstablishment({
        activationId: issued.activationId,
        challengeSelector: forwardedChallenge.selector,
        otp: forwardedChallenge.otp,
        presentedSession: null,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "CLAIM_CONFLICT"
    );

    assert.equal(await fixture.database.user.count(), 0);
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "participant-identity" },
      })).claimedByUserId,
      null
    );
    assert.equal(
      (await fixture.database.authenticationChallenge.findUniqueOrThrow({
        where: { id: forwardedChallenge.challenge.id },
      })).status,
      "ACTIVE"
    );
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );

    const matchingChallenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "participant-invite@example.test",
      now,
    });
    const completed = await fixture.claims.completeAccountEstablishment({
      activationId: issued.activationId,
      challengeSelector: matchingChallenge.selector,
      otp: matchingChallenge.otp,
      presentedSession: null,
      now,
    });
    const membership = await fixture.database.tournamentMembership.findUniqueOrThrow({
      where: {
        userId_tournamentId: {
          userId: completed.user.id,
          tournamentId: "tournament-1",
        },
      },
    });
    assert.equal(membership.role, "PARTICIPANT");
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "CONSUMED"
    );

    await assert.rejects(
      fixture.claims.completeAccountEstablishment({
        activationId: issued.activationId,
        challengeSelector: forwardedChallenge.selector,
        otp: forwardedChallenge.otp,
        presentedSession: null,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ACTIVATION_INVALID_OR_UNAVAILABLE"
    );
  }));

test("account establishment reuses an active email owner race and rejects a different browser account", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const challenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "judge-invite@example.test",
      now,
    });
    await createUser(fixture, "owner", "judge-invite@example.test");
    const ownerSession = await fixture.sessions.createForUser({ userId: "owner", now });
    const completed = await fixture.claims.completeAccountEstablishment({
      activationId: issued.activationId,
      challengeSelector: challenge.selector,
      otp: challenge.otp,
      presentedSession: {
        id: ownerSession.session.id,
        userId: "owner",
      },
      now,
    });
    assert.equal(completed.user.id, "owner");
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: ownerSession.session.id },
      })).revokeReason,
      "SECURITY_ROTATION"
    );
  }));

test("account-context conflict rolls back challenge and activation consumption", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const challenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "judge-invite@example.test",
      now,
    });
    await createUser(fixture, "other");
    const session = await fixture.sessions.createForUser({ userId: "other", now });
    await assert.rejects(
      fixture.claims.completeAccountEstablishment({
        activationId: issued.activationId,
        challengeSelector: challenge.selector,
        otp: challenge.otp,
        presentedSession: { id: session.session.id, userId: "other" },
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ACCOUNT_CONTEXT_CONFLICT"
    );
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (await fixture.database.authenticationChallenge.findUniqueOrThrow({
        where: { id: challenge.challenge.id },
      })).status,
      "ACTIVE"
    );
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
  }));

test("authenticated claim creates matching membership and rotates only the presented session", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "judge-user", "judge-invite@example.test");
    const issued = await fixture.issue("judge-identity");
    await fixture.database.invitationDeliveryAttempt.create({
      data: {
        id: "delivery-attempt",
        activationCredentialId: issued.credential.id,
        recipientEmail: "judge-invite@example.test",
        status: "ACCEPTED",
        acceptedAt: now,
        providerName: "fake",
        providerMessageId: "message-1",
      },
    });
    await fixture.database.invitationDeliveryProviderEvent.create({
      data: {
        id: "delivery-event",
        providerName: "fake",
        providerEventId: "event-1",
        providerEventType: "email.accepted",
        providerMessageId: "message-1",
        invitationDeliveryAttemptId: "delivery-attempt",
        processedAt: now,
        processingOutcome: "APPLIED",
      },
    });
    const presented = await fixture.sessions.createForUser({ userId: "judge-user", now });
    const otherDevice = await fixture.sessions.createForUser({ userId: "judge-user", now });
    const claimed = await fixture.claims.claimAuthenticated({
      activationId: issued.activationId,
      userId: "judge-user",
      sessionId: presented.session.id,
      now,
    });
    assert.deepEqual(claimed.claim, {
      tournamentId: "tournament-1",
      identityType: "JUDGE",
    });
    assert.equal(
      (await fixture.database.tournamentMembership.findFirstOrThrow()).role,
      "JUDGE"
    );
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: presented.session.id },
      })).revokeReason,
      "SECURITY_ROTATION"
    );
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: otherDevice.session.id },
      })).revokedAt,
      null
    );
    assert.notEqual(claimed.session.session.id, presented.session.id);
    const delivery = await fixture.database.invitationDeliveryAttempt.findUniqueOrThrow({
      where: { id: "delivery-attempt" },
      include: { providerEvents: true },
    });
    assert.equal(delivery.recipientEmail, "judge-invite@example.test");
    assert.equal(delivery.status, "ACCEPTED");
    assert.equal(delivery.providerEvents.length, 1);
    assert.equal(delivery.providerEvents[0].processingOutcome, "APPLIED");
  }));

test("authenticated Judge claim requires ownership of the invited verified email", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "judge-user", "different@example.test");
    const issued = await fixture.issue("judge-identity");
    const session = await fixture.sessions.createForUser({
      userId: "judge-user",
      now,
    });

    await assert.rejects(
      fixture.claims.claimAuthenticated({
        activationId: issued.activationId,
        userId: "judge-user",
        sessionId: session.session.id,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "CLAIM_CONFLICT"
    );

    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "judge-identity" },
      })).claimedByUserId,
      null
    );
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: session.session.id },
      })).revokedAt,
      null
    );
  }));

test("authenticated Participant claim requires ownership of the intended verified email", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "forwarded-user", "forwarded-to@example.test");
    const issued = await fixture.issue("participant-identity");
    const forwardedSession = await fixture.sessions.createForUser({
      userId: "forwarded-user",
      now,
    });

    await assert.rejects(
      fixture.claims.claimAuthenticated({
        activationId: issued.activationId,
        userId: "forwarded-user",
        sessionId: forwardedSession.session.id,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "CLAIM_CONFLICT"
    );

    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "participant-identity" },
      })).claimedByUserId,
      null
    );
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: forwardedSession.session.id },
      })).revokedAt,
      null
    );

    await createUser(
      fixture,
      "participant-user",
      "PARTICIPANT-INVITE@example.test"
    );
    const participantSession = await fixture.sessions.createForUser({
      userId: "participant-user",
      now,
    });
    const claimed = await fixture.claims.claimAuthenticated({
      activationId: issued.activationId,
      userId: "participant-user",
      sessionId: participantSession.session.id,
      now,
    });
    assert.equal(claimed.claim.identityType, "PARTICIPANT");
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: participantSession.session.id },
      })).revokeReason,
      "SECURITY_ROTATION"
    );

    await assert.rejects(
      fixture.claims.claimAuthenticated({
        activationId: issued.activationId,
        userId: "forwarded-user",
        sessionId: forwardedSession.session.id,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ACTIVATION_INVALID_OR_UNAVAILABLE"
    );
  }));

test("cross-role, ADMIN, and same-type identity conflicts preserve the credential and session", () =>
  withFixture(async (fixture) => {
    for (const role of ["PARTICIPANT", "ADMIN"] as const) {
      const userId = `user-${role.toLowerCase()}`;
      await createUser(fixture, userId);
      await fixture.database.tournamentMembership.create({
        data: {
          id: `membership-${role.toLowerCase()}`,
          userId,
          tournamentId: "tournament-1",
          role,
        },
      });
      await backfillFixtureRoleGrants(fixture.database);
      const identityId = role === "PARTICIPANT" ? "judge-identity" : "participant-identity";
      const issued = await fixture.issue(identityId);
      const session = await fixture.sessions.createForUser({ userId, now });
      await assert.rejects(
        fixture.claims.claimAuthenticated({
          activationId: issued.activationId,
          userId,
          sessionId: session.session.id,
          now,
        }),
        (error: unknown) =>
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "CLAIM_CONFLICT"
      );
      assert.equal(
        (await fixture.database.activationCredential.findUniqueOrThrow({
          where: { id: issued.credential.id },
        })).status,
        "ACTIVE"
      );
      assert.equal(
        (await fixture.database.session.findUniqueOrThrow({
          where: { id: session.session.id },
        })).revokedAt,
        null
      );
      await fixture.database.tournamentMembership.delete({
        where: { id: `membership-${role.toLowerCase()}` },
      });
      await fixture.database.activationCredential.delete({
        where: { id: issued.credential.id },
      });
    }
  }));

test("an existing ADMIN can claim a matching JUDGE invitation without losing ADMIN", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "admin-judge-user", "judge-invite@example.test");
    await fixture.database.tournamentMembership.create({
      data: {
        id: "admin-judge-membership",
        userId: "admin-judge-user",
        tournamentId: "tournament-1",
        role: "ADMIN",
      },
    });
    await backfillFixtureRoleGrants(fixture.database);
    const issued = await fixture.issue("judge-identity");
    const session = await fixture.sessions.createForUser({
      userId: "admin-judge-user",
      now,
    });

    const result = await fixture.claims.claimAuthenticated({
      activationId: issued.activationId,
      userId: "admin-judge-user",
      sessionId: session.session.id,
      now,
    });

    assert.equal(result.claim.identityType, "JUDGE");
    assert.equal(await fixture.database.tournamentMembership.count(), 1);
    assert.deepEqual(
      (
        await fixture.database.tournamentRoleGrant.findMany({
          where: { membershipId: "admin-judge-membership" },
          select: { role: true },
          orderBy: { role: "asc" },
        })
      ).map(({ role }) => role),
      ["ADMIN", "JUDGE"]
    );
    assert.equal(
      (
        await fixture.database.tournamentIdentity.findUniqueOrThrow({
          where: { id: "judge-identity" },
        })
      ).claimedByUserId,
      "admin-judge-user"
    );

    assert.deepEqual(
      await fixture.claims.preview({ activationId: issued.activationId, now }),
      { kind: "UNAVAILABLE" }
    );
  }));

test("matching participant membership is reused without widening authority", () =>
  withFixture(async (fixture) => {
    await createUser(
      fixture,
      "participant-user",
      "participant-invite@example.test"
    );
    await fixture.database.tournamentMembership.create({
      data: {
        id: "participant-membership",
        userId: "participant-user",
        tournamentId: "tournament-1",
        role: "PARTICIPANT",
      },
    });
    await backfillFixtureRoleGrants(fixture.database);
    const issued = await fixture.issue("participant-identity");
    const session = await fixture.sessions.createForUser({
      userId: "participant-user",
      now,
    });
    const result = await fixture.claims.claimAuthenticated({
      activationId: issued.activationId,
      userId: "participant-user",
      sessionId: session.session.id,
      now,
    });
    assert.equal(result.claim.identityType, "PARTICIPANT");
    assert.equal(await fixture.database.tournamentMembership.count(), 1);
    assert.equal(
      (await fixture.database.tournamentMembership.findFirstOrThrow()).role,
      "PARTICIPANT"
    );
  }));

test("a second same-type identity claim fails without reassignment", () =>
  withFixture(async (fixture) => {
    await fixture.database.judge.create({
      data: {
        id: "judge-2",
        tournamentId: "tournament-1",
        name: "Other Judge",
        accessCode: "legacy-2",
      },
    });
    await createUser(fixture, "judge-user");
    await fixture.database.tournamentIdentity.update({
      where: { id: "judge-identity" },
      data: { claimedByUserId: "judge-user", claimedAt: now },
    });
    await fixture.database.tournamentMembership.create({
      data: {
        id: "judge-membership",
        userId: "judge-user",
        tournamentId: "tournament-1",
        role: "JUDGE",
      },
    });
    await backfillFixtureRoleGrants(fixture.database);
    await fixture.database.tournamentIdentity.create({
      data: {
        id: "judge-identity-2",
        tournamentId: "tournament-1",
        type: "JUDGE",
        judgeId: "judge-2",
      },
    });
    const issued = await fixture.issue("judge-identity-2");
    const session = await fixture.sessions.createForUser({
      userId: "judge-user",
      now,
    });
    await assert.rejects(
      fixture.claims.claimAuthenticated({
        activationId: issued.activationId,
        userId: "judge-user",
        sessionId: session.session.id,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "CLAIM_CONFLICT"
    );
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "judge-identity-2" },
      })).claimedByUserId,
      null
    );
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
  }));

test("an already-owned opposite identity blocks self-service even if membership data is missing", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "multi-role-user");
    await fixture.database.tournamentIdentity.update({
      where: { id: "participant-identity" },
      data: { claimedByUserId: "multi-role-user", claimedAt: now },
    });
    const issued = await fixture.issue("judge-identity");
    const session = await fixture.sessions.createForUser({
      userId: "multi-role-user",
      now,
    });
    await assert.rejects(
      fixture.claims.claimAuthenticated({
        activationId: issued.activationId,
        userId: "multi-role-user",
        sessionId: session.session.id,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "CLAIM_CONFLICT"
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "judge-identity" },
      })).claimedByUserId,
      null
    );
  }));

test("invalid activation cannot consume or spend an account-establishment challenge", () =>
  withFixture(async (fixture) => {
    const challenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "protected@example.test",
      now,
    });
    await assert.rejects(
      fixture.claims.completeAccountEstablishment({
        activationId: "invalid",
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
    const stored = await fixture.database.authenticationChallenge.findUniqueOrThrow({
      where: { id: challenge.challenge.id },
    });
    assert.equal(stored.status, "ACTIVE");
    assert.equal(stored.failedAttempts, 0);
  }));

test("a session-creation failure rolls back challenge, account, membership, identity, and credential", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const challenge = await fixture.challenges.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "judge-invite@example.test",
      now,
    });
    const failingClaims = createActivationClaimService({
      database: fixture.database,
      challenges: fixture.challenges,
      async createSessionInTransaction() {
        throw new Error("injected session store failure");
      },
      revokeSessionInTransaction,
    });
    await assert.rejects(
      failingClaims.completeAccountEstablishment({
        activationId: issued.activationId,
        challengeSelector: challenge.selector,
        otp: challenge.otp,
        presentedSession: null,
        now,
      }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "STORE_FAILED"
    );
    assert.equal(await fixture.database.user.count(), 0);
    assert.equal(await fixture.database.userEmail.count(), 0);
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "judge-identity" },
      })).claimedByUserId,
      null
    );
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
    assert.equal(
      (await fixture.database.authenticationChallenge.findUniqueOrThrow({
        where: { id: challenge.challenge.id },
      })).status,
      "ACTIVE"
    );
  }));

test("competing claims cannot consume the same credential twice", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "user-a", "judge-invite@example.test");
    const sessionA = await fixture.sessions.createForUser({ userId: "user-a", now });
    const sessionB = await fixture.sessions.createForUser({ userId: "user-a", now });
    const issued = await fixture.issue("judge-identity");
    const outcomes = await Promise.allSettled([
      fixture.claims.claimAuthenticated({
        activationId: issued.activationId,
        userId: "user-a",
        sessionId: sessionA.session.id,
        now,
      }),
      fixture.claims.claimAuthenticated({
        activationId: issued.activationId,
        userId: "user-a",
        sessionId: sessionB.session.id,
        now,
      }),
    ]);
    assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(outcomes.filter(({ status }) => status === "rejected").length, 1);
    assert.equal(await fixture.database.tournamentMembership.count(), 1);
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "CONSUMED"
    );
    assert.ok(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "judge-identity" },
      })).claimedByUserId
    );
  }));

test("expired, claimed, and cross-tournament-corrupt identities are unavailable without authority writes", () =>
  withFixture(async (fixture) => {
    const expired = await fixture.issue("judge-identity");
    assert.deepEqual(
      await fixture.claims.preview({
        activationId: expired.activationId,
        now: new Date(expiresAt.getTime() + 1),
      }),
      { kind: "UNAVAILABLE" }
    );
    await fixture.database.activationCredential.delete({
      where: { id: expired.credential.id },
    });

    const corrupt = await fixture.issue("judge-identity");
    await fixture.database.judge.update({
      where: { id: "judge-1" },
      data: { tournamentId: "tournament-2" },
    });
    assert.deepEqual(
      await fixture.claims.preview({ activationId: corrupt.activationId, now }),
      { kind: "UNAVAILABLE" }
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(await fixture.database.session.count(), 0);
  }));

// One-click Judge acceptance: the valid invitation credential is the proof of
// control of the invited inbox, so no second email code is required.

async function grantAdmin(fixture: Fixture, userId: string, tournamentId = "tournament-2") {
  await fixture.database.tournamentMembership.create({
    data: {
      userId,
      tournamentId,
      role: "ADMIN",
      roleGrants: { create: { role: "ADMIN" } },
    },
  });
}

async function acceptanceSnapshot(fixture: Fixture) {
  return {
    users: await fixture.database.user.count(),
    emails: await fixture.database.userEmail.count(),
    memberships: await fixture.database.tournamentMembership.count(),
    grants: await fixture.database.tournamentRoleGrant.count(),
    sessions: await fixture.database.session.count(),
    claimed: (await fixture.database.tournamentIdentity.findUniqueOrThrow({
      where: { id: "judge-identity" },
    })).claimedByUserId,
  };
}

async function credentialStatus(fixture: Fixture, credentialId: string) {
  return (await fixture.database.activationCredential.findUniqueOrThrow({
    where: { id: credentialId },
  })).status;
}

async function expectClaimError(
  operation: Promise<unknown>,
  code: string
) {
  await assert.rejects(operation, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    return true;
  });
}

test("Judge acceptance creates a verified account, JUDGE-only membership, and a session", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    for (let index = 0; index < 3; index += 1) {
      await fixture.claims.preview({ activationId: issued.activationId, now });
    }
    assert.equal(await credentialStatus(fixture, issued.credential.id), "ACTIVE");

    const accepted = await fixture.claims.acceptJudgeInvitation({
      activationId: issued.activationId,
      presentedSession: null,
      now,
    });
    assert.equal(accepted.kind, "ACTIVATED");
    if (accepted.kind !== "ACTIVATED") return;
    assert.deepEqual(accepted.claim, {
      tournamentId: "tournament-1",
      identityType: "JUDGE",
    });

    const email = await fixture.database.userEmail.findUniqueOrThrow({
      where: { normalizedEmail: "judge-invite@example.test" },
    });
    assert.equal(email.userId, accepted.user.id);
    assert.equal(email.verifiedAt.getTime(), now.getTime());
    const memberships = await fixture.database.tournamentMembership.findMany({
      where: { userId: accepted.user.id },
      include: { roleGrants: true },
    });
    assert.equal(memberships.length, 1);
    assert.equal(memberships[0].tournamentId, "tournament-1");
    assert.deepEqual(memberships[0].roleGrants.map(({ role }) => role), ["JUDGE"]);
    assert.equal(
      (await fixture.database.tournamentIdentity.findUniqueOrThrow({
        where: { id: "judge-identity" },
      })).claimedByUserId,
      accepted.user.id
    );
    assert.equal(await credentialStatus(fixture, issued.credential.id), "CONSUMED");
    const session = await fixture.database.session.findUniqueOrThrow({
      where: { id: accepted.session.session.id },
    });
    assert.equal(session.userId, accepted.user.id);
    assert.equal(await fixture.database.authenticationChallenge.count(), 0);
  }));

test("an existing account must sign in, then reuses the same account and rotates its session", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "existing-judge", "judge-invite@example.test");
    const issued = await fixture.issue("judge-identity");
    assert.deepEqual(
      await fixture.claims.acceptJudgeInvitation({
        activationId: issued.activationId,
        presentedSession: null,
        now,
      }),
      { kind: "SIGN_IN_REQUIRED" }
    );
    assert.equal(await fixture.database.session.count(), 0);
    assert.equal(await credentialStatus(fixture, issued.credential.id), "ACTIVE");

    const signedIn = await fixture.sessions.createForUser({ userId: "existing-judge", now });
    const accepted = await fixture.claims.acceptJudgeInvitation({
      activationId: issued.activationId,
      presentedSession: { id: signedIn.session.id, userId: "existing-judge" },
      now,
    });
    assert.equal(accepted.kind, "ACTIVATED");
    if (accepted.kind !== "ACTIVATED") return;
    assert.equal(accepted.user.id, "existing-judge");
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(await fixture.database.userEmail.count(), 1);
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: signedIn.session.id },
      })).revokeReason,
      "SECURITY_ROTATION"
    );
    assert.equal(
      await fixture.database.session.count({ where: { revokedAt: null } }),
      1
    );
  }));

test("an administrator-capable account must sign in first and nothing is consumed", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "admin-user", "judge-invite@example.test");
    await grantAdmin(fixture, "admin-user");
    const issued = await fixture.issue("judge-identity");
    const before = await acceptanceSnapshot(fixture);
    assert.deepEqual(
      await fixture.claims.acceptJudgeInvitation({
        activationId: issued.activationId,
        presentedSession: null,
        now,
      }),
      { kind: "SIGN_IN_REQUIRED" }
    );
    assert.deepEqual(await acceptanceSnapshot(fixture), before);
    assert.equal(await credentialStatus(fixture, issued.credential.id), "ACTIVE");

    const signedIn = await fixture.sessions.createForUser({ userId: "admin-user", now });
    const accepted = await fixture.claims.acceptJudgeInvitation({
      activationId: issued.activationId,
      presentedSession: { id: signedIn.session.id, userId: "admin-user" },
      now,
    });
    assert.equal(accepted.kind, "ACTIVATED");
    if (accepted.kind !== "ACTIVATED") return;
    assert.equal(accepted.user.id, "admin-user");
    assert.notEqual(accepted.session.session.id, signedIn.session.id);
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: signedIn.session.id },
      })).revokeReason,
      "SECURITY_ROTATION"
    );
    const grants = await fixture.database.tournamentRoleGrant.findMany({
      where: { membership: { userId: "admin-user", tournamentId: "tournament-1" } },
    });
    assert.deepEqual(grants.map(({ role }) => role), ["JUDGE"]);
  }));

test("Judge acceptance never links to a different signed-in account", () =>
  withFixture(async (fixture) => {
    await createUser(fixture, "someone-else", "someone-else@example.test");
    const other = await fixture.sessions.createForUser({ userId: "someone-else", now });
    const issued = await fixture.issue("judge-identity");
    const before = await acceptanceSnapshot(fixture);
    await expectClaimError(
      fixture.claims.acceptJudgeInvitation({
        activationId: issued.activationId,
        presentedSession: { id: other.session.id, userId: "someone-else" },
        now,
      }),
      "ACCOUNT_CONTEXT_CONFLICT"
    );
    assert.deepEqual(await acceptanceSnapshot(fixture), before);
    assert.equal(await credentialStatus(fixture, issued.credential.id), "ACTIVE");

    await createUser(fixture, "invited-owner", "judge-invite@example.test");
    await expectClaimError(
      fixture.claims.acceptJudgeInvitation({
        activationId: issued.activationId,
        presentedSession: { id: other.session.id, userId: "someone-else" },
        now,
      }),
      "ACCOUNT_CONTEXT_CONFLICT"
    );
    assert.equal(await credentialStatus(fixture, issued.credential.id), "ACTIVE");
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: other.session.id },
      })).revokedAt,
      null
    );
  }));

test("replayed, expired, revoked, and claimed invitations are refused with a specific reason", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const first = await fixture.claims.acceptJudgeInvitation({
      activationId: issued.activationId,
      presentedSession: null,
      now,
    });
    assert.equal(first.kind, "ACTIVATED");
    await expectClaimError(
      fixture.claims.acceptJudgeInvitation({
        activationId: issued.activationId,
        presentedSession: null,
        now,
      }),
      "ACTIVATION_INVALID_OR_UNAVAILABLE"
    );
    assert.equal(
      await fixture.claims.unavailableReason({ activationId: issued.activationId, now }),
      "USED"
    );
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(await fixture.database.session.count(), 1);
    assert.equal(
      await fixture.claims.unavailableReason({ activationId: "not-an-activation-id", now }),
      "INVALID"
    );
  }));

test("expired and revoked Judge invitations cannot be accepted", () =>
  withFixture(async (fixture) => {
    const expired = await fixture.issue("judge-identity");
    const later = new Date(expiresAt.getTime() + 1);
    await expectClaimError(
      fixture.claims.acceptJudgeInvitation({
        activationId: expired.activationId,
        presentedSession: null,
        now: later,
      }),
      "ACTIVATION_INVALID_OR_UNAVAILABLE"
    );
    assert.equal(
      await fixture.claims.unavailableReason({ activationId: expired.activationId, now: later }),
      "EXPIRED"
    );
    await fixture.database.activationCredential.update({
      where: { id: expired.credential.id },
      data: {
        status: "REVOKED",
        revokedAt: now,
        revocationReason: "test",
        encryptedCiphertext: null,
        encryptionIv: null,
        authenticationTag: null,
      },
    });
    await expectClaimError(
      fixture.claims.acceptJudgeInvitation({
        activationId: expired.activationId,
        presentedSession: null,
        now,
      }),
      "ACTIVATION_INVALID_OR_UNAVAILABLE"
    );
    assert.equal(
      await fixture.claims.unavailableReason({ activationId: expired.activationId, now }),
      "REVOKED"
    );
    assert.equal(await fixture.database.user.count(), 0);
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
  }));

test("concurrent Judge acceptances create exactly one account and claim", () =>
  withFixture(async (fixture) => {
    const issued = await fixture.issue("judge-identity");
    const outcomes = await Promise.allSettled([
      fixture.claims.acceptJudgeInvitation({
        activationId: issued.activationId,
        presentedSession: null,
        now,
      }),
      fixture.claims.acceptJudgeInvitation({
        activationId: issued.activationId,
        presentedSession: null,
        now,
      }),
    ]);
    assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(await fixture.database.userEmail.count(), 1);
    assert.equal(await fixture.database.tournamentMembership.count(), 1);
    assert.equal(await fixture.database.session.count(), 1);
    assert.equal(await credentialStatus(fixture, issued.credential.id), "CONSUMED");
  }));

test("participant invitations and disabled accounts never use one-click acceptance", () =>
  withFixture(async (fixture) => {
    const participant = await fixture.issue("participant-identity");
    assert.deepEqual(
      await fixture.claims.acceptJudgeInvitation({
        activationId: participant.activationId,
        presentedSession: null,
        now,
      }),
      { kind: "ACCOUNT_STEP_REQUIRED" }
    );
    assert.equal(await credentialStatus(fixture, participant.credential.id), "ACTIVE");
    assert.equal(await fixture.database.user.count(), 0);

    await createUser(fixture, "disabled-user", "judge-invite@example.test");
    await fixture.database.user.update({
      where: { id: "disabled-user" },
      data: { status: "DISABLED", disabledAt: now },
    });
    const judge = await fixture.issue("judge-identity");
    await expectClaimError(
      fixture.claims.acceptJudgeInvitation({
        activationId: judge.activationId,
        presentedSession: null,
        now,
      }),
      "CLAIM_CONFLICT"
    );
    assert.equal(await credentialStatus(fixture, judge.credential.id), "ACTIVE");
    assert.equal(await fixture.database.session.count(), 0);
  }));

test("a forwarded Judge invitation cannot open a session for an existing account's other tournaments", () =>
  withFixture(async (fixture) => {
    // Existing account with Judge access to Tournament A (tournament-2).
    await createUser(fixture, "existing-judge", "judge-invite@example.test");
    await fixture.database.tournamentMembership.create({
      data: {
        userId: "existing-judge",
        tournamentId: "tournament-2",
        role: "JUDGE",
        roleGrants: { create: { role: "JUDGE" } },
      },
    });
    // A Judge invitation for Tournament B (tournament-1) to the same email,
    // presented by a separate actor who holds only the link.
    const issued = await fixture.issue("judge-identity");
    const before = await acceptanceSnapshot(fixture);
    const result = await fixture.claims.acceptJudgeInvitation({
      activationId: issued.activationId,
      presentedSession: null,
      now,
    });
    assert.deepEqual(result, { kind: "SIGN_IN_REQUIRED" });
    assert.deepEqual(await acceptanceSnapshot(fixture), before);
    assert.equal(await fixture.database.session.count(), 0);
    assert.equal(await credentialStatus(fixture, issued.credential.id), "ACTIVE");
    assert.equal(
      await fixture.database.tournamentMembership.count({
        where: { userId: "existing-judge", tournamentId: "tournament-1" },
      }),
      0
    );
  }));
