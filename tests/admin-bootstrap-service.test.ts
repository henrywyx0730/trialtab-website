import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import {
  AdminBootstrapError,
  createAdminBootstrapCompletionService,
  createAdminBootstrapGrantService,
  type AdminBootstrapErrorCode,
} from "../lib/identity/admin-bootstrap-lifecycle";
import {
  computeAdminBootstrapSelectorVerifier,
  ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS,
} from "../lib/identity/admin-bootstrap";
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

const now = new Date("2030-01-02T03:04:05.000Z");
const afterGrantExpiry = new Date(
  now.getTime() + ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS + 1
);
const otpKeys = parseAuthenticationOtpKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 51).toString("base64")}`,
});

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function createFixture() {
  const temporary = createDisposableTestDatabase("numt-admin-bootstrap-service-");
  deployCommittedMigrations(process.cwd(), temporary);
  const clients: PrismaClient[] = [];
  const createClient = () => {
    const client = new PrismaClient({
      adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
      transactionOptions: { maxWait: 10_000, timeout: 10_000 },
    });
    clients.push(client);
    return client;
  };
  const database = createClient();
  await database.tournament.createMany({
    data: [
      { id: "tournament-1", name: "Tournament 1", rounds: 4, format: "4v4" },
      { id: "tournament-2", name: "Tournament 2", rounds: 4, format: "4v4" },
      { id: "tournament-3", name: "Tournament 3", rounds: 4, format: "4v4" },
    ],
  });
  await database.team.create({
    data: { id: "team-1", tournamentId: "tournament-1", teamNumber: "1" },
  });
  await database.teamMember.create({
    data: { id: "member-1", teamId: "team-1", name: "Member One" },
  });

  const createServices = (
    client: PrismaClient,
    sessionCreator = createSessionInTransaction
  ) => {
    const challenges = createAuthenticationChallengeLifecycleService({
      database: client,
      getKeyring: () => otpKeys,
    });
    return {
      database: client,
      grants: createAdminBootstrapGrantService({ database: client }),
      challenges,
      completion: createAdminBootstrapCompletionService({
        database: client,
        challenges,
        createSessionInTransaction: sessionCreator,
        revokeSessionInTransaction,
      }),
      sessions: createSessionLifecycleService({ database: client }),
    };
  };

  return {
    temporary,
    ...createServices(database),
    createPeer() {
      return createServices(createClient());
    },
    createWithSessionFailure() {
      return createServices(database, async () => {
        throw new Error("controlled session insertion failure");
      });
    },
    async cleanup() {
      await Promise.all(clients.map((client) => client.$disconnect()));
      temporary.cleanup();
    },
  };
}

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const fixture = await createFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function expectBootstrapError(
  promise: Promise<unknown>,
  code: AdminBootstrapErrorCode,
  forbidden: string[] = []
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof AdminBootstrapError);
    assert.equal(error.code, code);
    const serialized = `${error.message}\n${JSON.stringify(error)}`;
    for (const value of forbidden) assert.ok(!serialized.includes(value));
    assert.doesNotMatch(serialized, /verifier|otp|session token|cause/i);
    return true;
  });
}

async function issueBootstrapProof(
  fixture: Fixture,
  input: { tournamentId?: string; email?: string; now?: Date } = {}
) {
  const created = await fixture.grants.create({
    tournamentId: input.tournamentId ?? "tournament-1",
    email: input.email ?? "New.Admin@Example.test",
    now: input.now ?? now,
  });
  const challenge = await fixture.challenges.issue({
    purpose: "ADMIN_BOOTSTRAP",
    normalizedEmail: created.grant.normalizedEmail,
    now: input.now ?? now,
  });
  return { created, challenge };
}

test("grant creation stores only a verifier, expires stale grants, and refuses active/admin tournaments", () =>
  withFixture(async ({ database, grants }) => {
    const created = await grants.create({
      tournamentId: "tournament-1",
      email: " First.Admin@Example.test ",
      now,
    });
    assert.equal(created.grant.normalizedEmail, "first.admin@example.test");
    assert.equal(
      created.grant.expiresAt.getTime() - created.grant.createdAt.getTime(),
      ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS
    );
    const stored = await database.adminBootstrapGrant.findUniqueOrThrow({
      where: { id: created.grant.id },
    });
    assert.deepEqual(
      Buffer.from(stored.selectorVerifier),
      computeAdminBootstrapSelectorVerifier(created.selector)
    );
    assert.ok(
      !Object.values(stored).some(
        (value) => typeof value === "string" && value.includes(created.selector)
      )
    );

    await expectBootstrapError(
      grants.create({
        tournamentId: "tournament-1",
        email: "other@example.test",
        now,
      }),
      "ACTIVE_BOOTSTRAP_GRANT_EXISTS",
      [created.selector]
    );

    const replacement = await grants.create({
      tournamentId: "tournament-1",
      email: "other@example.test",
      now: afterGrantExpiry,
    });
    assert.notEqual(replacement.selector, created.selector);
    assert.equal(
      (
        await database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: created.grant.id },
        })
      ).status,
      "EXPIRED"
    );

    await database.user.create({ data: { id: "existing-admin" } });
    await database.tournamentMembership.create({
      data: {
        id: "admin-membership",
        userId: "existing-admin",
        tournamentId: "tournament-2",
        role: "ADMIN",
        roleGrants: { create: { role: "ADMIN" } },
      },
    });
    await expectBootstrapError(
      grants.create({
        tournamentId: "tournament-2",
        email: "admin@example.test",
        now,
      }),
      "BOOTSTRAP_UNAVAILABLE"
    );
    await expectBootstrapError(
      grants.create({
        tournamentId: "missing",
        email: "admin@example.test",
        now,
      }),
      "TOURNAMENT_NOT_FOUND"
    );
  }));

test("grant resolution is generic and makes expired or admin-owned tournaments unusable", () =>
  withFixture(async ({ database, grants }) => {
    const created = await grants.create({
      tournamentId: "tournament-1",
      email: "admin@example.test",
      now,
    });
    assert.equal(
      (await grants.resolveForChallenge({ selector: created.selector, now })).kind,
      "ELIGIBLE"
    );
    for (const selector of ["invalid", Buffer.alloc(32, 99).toString("base64url")]) {
      assert.deepEqual(
        await grants.resolveForChallenge({ selector, now }),
        { kind: "UNAVAILABLE" }
      );
    }
    assert.deepEqual(
      await grants.resolveForChallenge({
        selector: created.selector,
        now: afterGrantExpiry,
      }),
      { kind: "UNAVAILABLE" }
    );
    assert.equal(
      (
        await database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: created.grant.id },
        })
      ).status,
      "EXPIRED"
    );
  }));

test("grant creation commits stale expiry even when an existing ADMIN permanently blocks replacement", () =>
  withFixture(async ({ database, grants }) => {
    const stale = await grants.create({
      tournamentId: "tournament-1",
      email: "stale@example.test",
      now,
    });
    await database.user.create({ data: { id: "existing-admin" } });
    await database.tournamentMembership.create({
      data: {
        id: "existing-admin-membership",
        userId: "existing-admin",
        tournamentId: "tournament-1",
        role: "ADMIN",
        roleGrants: { create: { role: "ADMIN" } },
      },
    });

    await expectBootstrapError(
      grants.create({
        tournamentId: "tournament-1",
        email: "replacement@example.test",
        now: afterGrantExpiry,
      }),
      "BOOTSTRAP_UNAVAILABLE"
    );
    assert.equal(
      (
        await database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: stale.grant.id },
        })
      ).status,
      "EXPIRED"
    );
    assert.equal(await database.adminBootstrapGrant.count(), 1);
  }));

test("completion atomically creates a new active User, verified primary email, ADMIN membership, consumed proof, and fresh Session", () =>
  withFixture(async (fixture) => {
    const { created, challenge } = await issueBootstrapProof(fixture);
    const result = await fixture.completion.complete({
      grantSelector: created.selector,
      challengeSelector: challenge.selector,
      otp: challenge.otp,
      now,
      presentedSession: null,
    });

    assert.equal(result.user.id, result.session.session.userId);
    assert.equal(
      (await fixture.database.user.findUniqueOrThrow({ where: result.user })).status,
      "ACTIVE"
    );
    assert.deepEqual(
      await fixture.database.userEmail.findUniqueOrThrow({
        where: { normalizedEmail: "new.admin@example.test" },
        select: {
          userId: true,
          normalizedEmail: true,
          displayEmail: true,
          isPrimary: true,
          verifiedAt: true,
        },
      }),
      {
        userId: result.user.id,
        normalizedEmail: "new.admin@example.test",
        displayEmail: "new.admin@example.test",
        isPrimary: true,
        verifiedAt: now,
      }
    );
    assert.deepEqual(
      await fixture.database.tournamentMembership.findFirstOrThrow({
        where: { tournamentId: "tournament-1" },
        select: { userId: true, role: true },
      }),
      { userId: result.user.id, role: "ADMIN" }
    );
    assert.equal(await fixture.database.tournamentIdentity.count(), 0);
    assert.deepEqual(
      await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
        where: { id: created.grant.id },
        select: { status: true, consumedAt: true, resultingUserId: true },
      }),
      { status: "CONSUMED", consumedAt: now, resultingUserId: result.user.id }
    );
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: challenge.challenge.id },
        })
      ).status,
      "CONSUMED"
    );
    assert.equal(await fixture.database.activationCredential.count(), 0);
    assert.ok(result.session.token);
    assert.ok(
      !JSON.stringify(
        await fixture.database.session.findUniqueOrThrow({
          where: { id: result.session.session.id },
        })
      ).includes(result.session.token)
    );
    await expectBootstrapError(
      fixture.grants.create({
        tournamentId: "tournament-1",
        email: "another@example.test",
        now: new Date(now.getTime() + 1),
      }),
      "BOOTSTRAP_UNAVAILABLE"
    );
    await expectBootstrapError(
      fixture.completion.complete({
        grantSelector: created.selector,
        challengeSelector: challenge.selector,
        otp: challenge.otp,
        now,
        presentedSession: null,
      }),
      "INVALID_OR_EXPIRED_BOOTSTRAP"
    );
  }));

test("consumed bootstrap history permanently prevents grant recreation", () =>
  withFixture(async (fixture) => {
    const proof = await issueBootstrapProof(fixture);
    await fixture.completion.complete({
      grantSelector: proof.created.selector,
      challengeSelector: proof.challenge.selector,
      otp: proof.challenge.otp,
      now,
      presentedSession: null,
    });
    await fixture.database.tournamentMembership.delete({
      where: {
        userId_tournamentId: {
          userId: (
            await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
              where: { id: proof.created.grant.id },
              select: { resultingUserId: true },
            })
          ).resultingUserId!,
          tournamentId: "tournament-1",
        },
      },
    });

    await expectBootstrapError(
      fixture.grants.create({
        tournamentId: "tournament-1",
        email: "replacement@example.test",
        now: new Date(now.getTime() + 1_000),
      }),
      "BOOTSTRAP_UNAVAILABLE"
    );
    assert.equal(await fixture.database.adminBootstrapGrant.count(), 1);
    assert.equal(
      (
        await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: proof.created.grant.id },
        })
      ).status,
      "CONSUMED"
    );
  }));

test("completion reuses the current active email owner and rotates only the same user's presented Session", () =>
  withFixture(async (fixture) => {
    await fixture.database.user.create({ data: { id: "existing-user" } });
    await fixture.database.userEmail.create({
      data: {
        id: "existing-email",
        userId: "existing-user",
        displayEmail: "Existing.Admin@Example.test",
        normalizedEmail: "existing.admin@example.test",
        verifiedAt: now,
        isPrimary: false,
      },
    });
    const existingSession = await fixture.sessions.createForUser({
      userId: "existing-user",
      now,
    });
    const { created, challenge } = await issueBootstrapProof(fixture, {
      email: "existing.admin@example.test",
    });
    const result = await fixture.completion.complete({
      grantSelector: created.selector,
      challengeSelector: challenge.selector,
      otp: challenge.otp,
      now,
      presentedSession: {
        id: existingSession.session.id,
        userId: "existing-user",
      },
    });

    assert.equal(result.user.id, "existing-user");
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(await fixture.database.userEmail.count(), 1);
    assert.equal(
      (
        await fixture.database.userEmail.findUniqueOrThrow({
          where: { id: "existing-email" },
        })
      ).isPrimary,
      false
    );
    assert.equal(
      (
        await fixture.database.session.findUniqueOrThrow({
          where: { id: existingSession.session.id },
        })
      ).revokeReason,
      "SECURITY_ROTATION"
    );
  }));

test("disabled owners, membership/identity conflicts, different sessions, and late ADMIN creation fail without consuming proof", () =>
  withFixture(async (fixture) => {
    const cases = [
      { tournamentId: "tournament-1", userId: "disabled", kind: "DISABLED" },
      { tournamentId: "tournament-2", userId: "judge-member", kind: "JUDGE" },
      {
        tournamentId: "tournament-3",
        userId: "participant-member",
        kind: "PARTICIPANT",
      },
    ] as const;
    for (const item of cases) {
      await fixture.database.user.create({
        data: { id: item.userId },
      });
      await fixture.database.userEmail.create({
        data: {
          id: `${item.userId}-email`,
          userId: item.userId,
          displayEmail: `${item.userId}@example.test`,
          normalizedEmail: `${item.userId}@example.test`,
          verifiedAt: now,
          isPrimary: true,
        },
      });
      if (item.kind === "JUDGE" || item.kind === "PARTICIPANT") {
        await fixture.database.tournamentMembership.create({
          data: {
            id: `${item.userId}-membership`,
            userId: item.userId,
            tournamentId: item.tournamentId,
            role: item.kind,
            roleGrants: { create: { role: item.kind } },
          },
        });
      }
      const proof = await issueBootstrapProof(fixture, {
        tournamentId: item.tournamentId,
        email: `${item.userId}@example.test`,
      });
      if (item.kind === "DISABLED") {
        await fixture.database.user.update({
          where: { id: item.userId },
          data: { status: "DISABLED", disabledAt: now },
        });
      }
      await expectBootstrapError(
        fixture.completion.complete({
          grantSelector: proof.created.selector,
          challengeSelector: proof.challenge.selector,
          otp: proof.challenge.otp,
          now,
          presentedSession: null,
        }),
        "INVALID_OR_EXPIRED_BOOTSTRAP"
      );
      assert.equal(
        (
          await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
            where: { id: proof.created.grant.id },
          })
        ).status,
        "ACTIVE"
      );
      assert.equal(
        (
          await fixture.database.authenticationChallenge.findUniqueOrThrow({
            where: { id: proof.challenge.challenge.id },
          })
        ).status,
        "ACTIVE"
      );
    }
  }));

test("claimed operational identity and different authenticated account fail closed", () =>
  withFixture(async (fixture) => {
    await fixture.database.user.createMany({
      data: [{ id: "target" }, { id: "other" }],
    });
    await fixture.database.userEmail.create({
      data: {
        id: "target-email",
        userId: "target",
        displayEmail: "target@example.test",
        normalizedEmail: "target@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    await fixture.database.tournamentIdentity.create({
      data: {
        id: "claimed-identity",
        tournamentId: "tournament-1",
        type: "PARTICIPANT",
        teamMemberId: "member-1",
        claimedByUserId: "target",
        claimedAt: now,
      },
    });
    const proof = await issueBootstrapProof(fixture, {
      email: "target@example.test",
    });
    await expectBootstrapError(
      fixture.completion.complete({
        grantSelector: proof.created.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now,
        presentedSession: null,
      }),
      "INVALID_OR_EXPIRED_BOOTSTRAP"
    );

    await fixture.database.tournamentIdentity.delete({
      where: { id: "claimed-identity" },
    });
    const otherSession = await fixture.sessions.createForUser({
      userId: "other",
      now,
    });
    await expectBootstrapError(
      fixture.completion.complete({
        grantSelector: proof.created.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now,
        presentedSession: {
          id: otherSession.session.id,
          userId: "other",
        },
      }),
      "ACCOUNT_CONTEXT_CONFLICT"
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
  }));

test("completion transaction rejects a presented Session whose row belongs to another User", () =>
  withFixture(async (fixture) => {
    await fixture.database.user.createMany({
      data: [{ id: "target" }, { id: "other" }],
    });
    await fixture.database.userEmail.create({
      data: {
        id: "target-email",
        userId: "target",
        displayEmail: "target@example.test",
        normalizedEmail: "target@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    const otherSession = await fixture.sessions.createForUser({
      userId: "other",
      now,
    });
    const proof = await issueBootstrapProof(fixture, {
      email: "target@example.test",
    });
    await expectBootstrapError(
      fixture.completion.complete({
        grantSelector: proof.created.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now,
        presentedSession: {
          id: otherSession.session.id,
          userId: "target",
        },
      }),
      "ACCOUNT_CONTEXT_CONFLICT"
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.challenge.id },
        })
      ).status,
      "ACTIVE"
    );
  }));

test("mismatched proof, late ADMIN, and downstream failure roll back challenge and grant", () =>
  withFixture(async (fixture) => {
    const proof = await issueBootstrapProof(fixture);
    const other = await fixture.grants.create({
      tournamentId: "tournament-2",
      email: "other-admin@example.test",
      now,
    });
    await expectBootstrapError(
      fixture.completion.complete({
        grantSelector: other.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now,
        presentedSession: null,
      }),
      "INVALID_OR_EXPIRED_BOOTSTRAP"
    );
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.challenge.id },
        })
      ).status,
      "ACTIVE"
    );

    const failing = fixture.createWithSessionFailure();
    await expectBootstrapError(
      failing.completion.complete({
        grantSelector: proof.created.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now,
        presentedSession: null,
      }),
      "STORE_FAILED"
    );
    assert.equal(await fixture.database.user.count(), 0);
    assert.equal(await fixture.database.userEmail.count(), 0);
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(await fixture.database.session.count(), 0);
    assert.equal(
      (
        await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: proof.created.grant.id },
        })
      ).status,
      "ACTIVE"
    );
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.challenge.id },
        })
      ).status,
      "ACTIVE"
    );

    await fixture.database.user.create({ data: { id: "late-admin" } });
    await fixture.database.tournamentMembership.create({
      data: {
        id: "late-admin-membership",
        userId: "late-admin",
        tournamentId: "tournament-1",
        role: "ADMIN",
        roleGrants: { create: { role: "ADMIN" } },
      },
    });
    await expectBootstrapError(
      fixture.completion.complete({
        grantSelector: proof.created.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now,
        presentedSession: null,
      }),
      "INVALID_OR_EXPIRED_BOOTSTRAP"
    );
    assert.equal(await fixture.database.session.count(), 0);
  }));

test("two concurrent completions produce exactly one ADMIN and one Session", () =>
  withFixture(async (fixture) => {
    const peer = fixture.createPeer();
    const proof = await issueBootstrapProof(fixture);
    const input = {
      grantSelector: proof.created.selector,
      challengeSelector: proof.challenge.selector,
      otp: proof.challenge.otp,
      now,
      presentedSession: null,
    };
    const results = await Promise.allSettled([
      fixture.completion.complete(input),
      peer.completion.complete(input),
    ]);

    assert.equal(
      results.filter((result) => result.status === "fulfilled").length,
      1
    );
    assert.equal(
      await fixture.database.tournamentMembership.count({
        where: { tournamentId: "tournament-1", role: "ADMIN" },
      }),
      1
    );
    assert.equal(await fixture.database.session.count(), 1);
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(await fixture.database.userEmail.count(), 1);
  }));

test("two concurrent grant creations leave exactly one ACTIVE grant", () =>
  withFixture(async (fixture) => {
    const peer = fixture.createPeer();
    const results = await Promise.allSettled([
      fixture.grants.create({
        tournamentId: "tournament-1",
        email: "first@example.test",
        now,
      }),
      peer.grants.create({
        tournamentId: "tournament-1",
        email: "second@example.test",
        now,
      }),
    ]);
    assert.equal(
      results.filter((result) => result.status === "fulfilled").length,
      1
    );
    assert.equal(
      await fixture.database.adminBootstrapGrant.count({
        where: { tournamentId: "tournament-1", status: "ACTIVE" },
      }),
      1
    );
  }));

test("completion re-resolves email ownership that changes after challenge issuance", () =>
  withFixture(async (fixture) => {
    const proof = await issueBootstrapProof(fixture);
    await fixture.database.user.create({ data: { id: "race-owner" } });
    await fixture.database.userEmail.create({
      data: {
        id: "race-email",
        userId: "race-owner",
        displayEmail: "New.Admin@Example.test",
        normalizedEmail: "new.admin@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });

    const result = await fixture.completion.complete({
      grantSelector: proof.created.selector,
      challengeSelector: proof.challenge.selector,
      otp: proof.challenge.otp,
      now,
      presentedSession: null,
    });
    assert.equal(result.user.id, "race-owner");
    assert.equal(await fixture.database.user.count(), 1);
    assert.equal(await fixture.database.userEmail.count(), 1);
  }));

test("expired grants cannot complete and do not consume a still-live challenge", () =>
  withFixture(async (fixture) => {
    const proof = await issueBootstrapProof(fixture);
    const grantExpiry = new Date(now.getTime() + 60_000);
    await fixture.database.adminBootstrapGrant.update({
      where: { id: proof.created.grant.id },
      data: { expiresAt: grantExpiry },
    });
    await expectBootstrapError(
      fixture.completion.complete({
        grantSelector: proof.created.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now: new Date(grantExpiry.getTime() + 1),
        presentedSession: null,
      }),
      "INVALID_OR_EXPIRED_BOOTSTRAP"
    );
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.challenge.id },
        })
      ).status,
      "ACTIVE"
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(await fixture.database.session.count(), 0);
  }));

test("failures at every completion write stage roll back all bootstrap authority", async () => {
  const failures = [
    {
      name: "user",
      sql: `CREATE TRIGGER fail_bootstrap BEFORE INSERT ON "User"
            BEGIN SELECT RAISE(ABORT, 'controlled user failure'); END`,
    },
    {
      name: "email",
      sql: `CREATE TRIGGER fail_bootstrap BEFORE INSERT ON "UserEmail"
            BEGIN SELECT RAISE(ABORT, 'controlled email failure'); END`,
    },
    {
      name: "membership",
      sql: `CREATE TRIGGER fail_bootstrap BEFORE INSERT ON "TournamentMembership"
            BEGIN SELECT RAISE(ABORT, 'controlled membership failure'); END`,
    },
    {
      name: "grant",
      sql: `CREATE TRIGGER fail_bootstrap BEFORE UPDATE OF status ON "AdminBootstrapGrant"
            WHEN NEW.status = 'CONSUMED'
            BEGIN SELECT RAISE(ABORT, 'controlled grant failure'); END`,
    },
    {
      name: "session",
      sql: `CREATE TRIGGER fail_bootstrap BEFORE INSERT ON "Session"
            BEGIN SELECT RAISE(ABORT, 'controlled session failure'); END`,
    },
  ];

  for (const failure of failures) {
    await withFixture(async (fixture) => {
      const proof = await issueBootstrapProof(fixture);
      const raw = fixture.temporary.openDatabase();
      raw.exec(failure.sql);
      await expectBootstrapError(
        fixture.completion.complete({
          grantSelector: proof.created.selector,
          challengeSelector: proof.challenge.selector,
          otp: proof.challenge.otp,
          now,
          presentedSession: null,
        }),
        "STORE_FAILED"
      );
      assert.equal(await fixture.database.user.count(), 0, failure.name);
      assert.equal(await fixture.database.userEmail.count(), 0, failure.name);
      assert.equal(
        await fixture.database.tournamentMembership.count(),
        0,
        failure.name
      );
      assert.equal(await fixture.database.session.count(), 0, failure.name);
      assert.equal(
        (
          await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
            where: { id: proof.created.grant.id },
          })
        ).status,
        "ACTIVE",
        failure.name
      );
      assert.equal(
        (
          await fixture.database.authenticationChallenge.findUniqueOrThrow({
            where: { id: proof.challenge.challenge.id },
          })
        ).status,
        "ACTIVE",
        failure.name
      );
      raw.exec("DROP TRIGGER fail_bootstrap");
      const retry = await fixture.completion.complete({
        grantSelector: proof.created.selector,
        challengeSelector: proof.challenge.selector,
        otp: proof.challenge.otp,
        now,
        presentedSession: null,
      });
      assert.ok(retry.user.id);
    });
  }
});
