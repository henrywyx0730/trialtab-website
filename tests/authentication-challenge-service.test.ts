import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import {
  AUTHENTICATION_OTP_ALPHABET,
  AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS,
  canonicalizeAuthenticationOtp,
  formatAuthenticationOtp,
  parseAuthenticationOtpKeyring,
} from "../lib/identity/authentication-challenge";
import {
  AuthenticationChallengeError,
  createAuthenticationChallengeLifecycleService,
  type AuthenticationChallengeErrorCode,
} from "../lib/identity/authentication-challenge-lifecycle";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const now = new Date("2030-01-02T03:04:05.000Z");
const afterExpiry = new Date(now.getTime() + 10 * 60 * 1000 + 1);

function testKeyring() {
  return parseAuthenticationOtpKeyring({
    activeKeyVersion: "test-v1",
    encodedKeys: `test-v1:${Buffer.alloc(32, 31).toString("base64")}`,
  });
}

async function expectChallengeError(
  promise: Promise<unknown>,
  code: AuthenticationChallengeErrorCode,
  forbiddenValues: string[] = []
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof AuthenticationChallengeError);
    assert.equal(error.code, code);
    const serialized = `${error.message}\n${JSON.stringify(error)}`;
    for (const value of forbiddenValues) {
      assert.ok(!serialized.includes(value));
    }
    assert.doesNotMatch(serialized, /cause|verifier|keyVersion/i);
    return true;
  });
}

function differentOtp(otp: string) {
  const canonical = canonicalizeAuthenticationOtp(otp);
  const replacement =
    AUTHENTICATION_OTP_ALPHABET[0] === canonical[0]
      ? AUTHENTICATION_OTP_ALPHABET[1]
      : AUTHENTICATION_OTP_ALPHABET[0];
  return formatAuthenticationOtp(`${replacement}${canonical.slice(1)}`);
}

type Service = ReturnType<typeof createAuthenticationChallengeLifecycleService>;

type Fixture = {
  prisma: PrismaClient;
  service: Service;
  createPeer(): { prisma: PrismaClient; service: Service };
};

async function seedAuthenticationFixture(prisma: PrismaClient) {
  await prisma.user.createMany({
    data: [
      { id: "user-active", status: "ACTIVE" },
      {
        id: "user-disabled",
        status: "DISABLED",
        disabledAt: new Date("2029-01-01T00:00:00.000Z"),
      },
      { id: "user-second", status: "ACTIVE" },
    ],
  });
  await prisma.userEmail.createMany({
    data: [
      {
        id: "email-active",
        userId: "user-active",
        displayEmail: "Active@Example.com",
        normalizedEmail: "active@example.com",
        verifiedAt: new Date("2029-01-01T00:00:00.000Z"),
        isPrimary: true,
      },
      {
        id: "email-disabled",
        userId: "user-disabled",
        displayEmail: "disabled@example.com",
        normalizedEmail: "disabled@example.com",
        verifiedAt: new Date("2029-01-01T00:00:00.000Z"),
        isPrimary: true,
      },
      {
        id: "email-second",
        userId: "user-second",
        displayEmail: "second@example.com",
        normalizedEmail: "second@example.com",
        verifiedAt: new Date("2029-01-01T00:00:00.000Z"),
        isPrimary: true,
      },
    ],
  });
}

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const testDatabase = createDisposableTestDatabase(
    "numt-auth-challenge-lifecycle-",
    repositoryRoot
  );
  deployCommittedMigrations(repositoryRoot, testDatabase);

  const clients: PrismaClient[] = [];
  const createClient = () => {
    const client = new PrismaClient({
      adapter: new PrismaBetterSqlite3({ url: testDatabase.databaseUrl }),
      transactionOptions: { maxWait: 10_000, timeout: 10_000 },
    });
    clients.push(client);
    return client;
  };
  const createService = (database: PrismaClient) =>
    createAuthenticationChallengeLifecycleService({
      database,
      getKeyring: testKeyring,
    });
  const prisma = createClient();

  try {
    await seedAuthenticationFixture(prisma);
    await run({
      prisma,
      service: createService(prisma),
      createPeer() {
        const peer = createClient();
        return { prisma: peer, service: createService(peer) };
      },
    });
  } finally {
    await Promise.all(clients.map((client) => client.$disconnect()));
    testDatabase.cleanup();
  }
}

test("issuance returns a secret only in memory and enforces purpose semantics", async () => {
  await withFixture(async ({ prisma, service }) => {
    const signIn = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });

    assert.equal(signIn.kind, "ISSUED");
    assert.match(signIn.otp, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.match(signIn.selector, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(signIn.challenge.userId, "user-active");
    assert.equal(signIn.challenge.status, "ACTIVE");
    assert.equal(
      signIn.challenge.expiresAt.getTime() - signIn.challenge.createdAt.getTime(),
      10 * 60 * 1000
    );
    assert.equal("verifier" in signIn.challenge, false);

    const stored = await prisma.authenticationChallenge.findUniqueOrThrow({
      where: { id: signIn.challenge.id },
    });
    const canonicalOtp = canonicalizeAuthenticationOtp(signIn.otp);
    for (const value of Object.values(stored)) {
      if (typeof value === "string") {
        assert.ok(!value.includes(signIn.otp));
        assert.ok(!value.includes(canonicalOtp));
      } else if (value instanceof Uint8Array) {
        const decoded = Buffer.from(value).toString("utf8");
        assert.ok(!decoded.includes(signIn.otp));
        assert.ok(!decoded.includes(canonicalOtp));
      }
    }
    assert.equal(stored.verifier.byteLength, 32);

    const establishment = await service.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "new@example.com",
      now,
    });
    assert.equal(establishment.challenge.userId, null);

    await expectChallengeError(
      service.issue({
        purpose: "SIGN_IN",
        normalizedEmail: "unknown@example.com",
        now,
      }),
      "EMAIL_NOT_VERIFIED",
      ["unknown@example.com"]
    );
    await expectChallengeError(
      service.issue({
        purpose: "SIGN_IN",
        normalizedEmail: "disabled@example.com",
        now,
      }),
      "ACCOUNT_DISABLED"
    );
    await expectChallengeError(
      service.issue({
        purpose: "ACCOUNT_ESTABLISHMENT",
        normalizedEmail: "active@example.com",
        now,
      }),
      "EMAIL_ALREADY_VERIFIED"
    );
    await expectChallengeError(
      service.issue({
        purpose: "ACCOUNT_ESTABLISHMENT",
        normalizedEmail: " New@Example.com ",
        now,
      }),
      "INVALID_NORMALIZED_EMAIL"
    );
  });
});

test("ADMIN_BOOTSTRAP issuance supports unused and active-owner emails but rejects disabled owners", async () => {
  await withFixture(async ({ service }) => {
    const unused = await service.issue({
      purpose: "ADMIN_BOOTSTRAP",
      normalizedEmail: "bootstrap-new@example.com",
      now,
    });
    assert.equal(unused.challenge.userId, null);
    assert.equal(unused.challenge.purpose, "ADMIN_BOOTSTRAP");

    const existing = await service.issue({
      purpose: "ADMIN_BOOTSTRAP",
      normalizedEmail: "active@example.com",
      now,
    });
    assert.equal(existing.challenge.userId, "user-active");

    await expectChallengeError(
      service.issue({
        purpose: "ADMIN_BOOTSTRAP",
        normalizedEmail: "disabled@example.com",
        now,
      }),
      "ACCOUNT_DISABLED"
    );
  });
});

test("replacement invalidates the previous challenge across purposes and preserves other emails", async () => {
  await withFixture(async ({ prisma, service }) => {
    const first = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });
    const second = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now: new Date(now.getTime() + 1),
    });
    const other = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "second@example.com",
      now,
    });

    assert.notEqual(first.selector, second.selector);
    assert.notEqual(first.otp, second.otp);
    assert.deepEqual(
      await prisma.authenticationChallenge.findUniqueOrThrow({
        where: { id: first.challenge.id },
        select: { status: true, invalidationReason: true },
      }),
      { status: "INVALIDATED", invalidationReason: "REPLACED" }
    );
    assert.equal(
      (
        await prisma.authenticationChallenge.findUniqueOrThrow({
          where: { id: other.challenge.id },
          select: { status: true },
        })
      ).status,
      "ACTIVE"
    );
    await expectChallengeError(
      service.consume({
        selector: first.selector,
        otp: first.otp,
        expectedPurpose: "SIGN_IN",
        now,
        onConsumed: async () => undefined,
      }),
      "CHALLENGE_REPLACED"
    );

    const establishment = await service.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "cross-purpose@example.com",
      now,
    });
    await prisma.user.create({ data: { id: "user-cross-purpose" } });
    await prisma.userEmail.create({
      data: {
        id: "email-cross-purpose",
        userId: "user-cross-purpose",
        displayEmail: "cross-purpose@example.com",
        normalizedEmail: "cross-purpose@example.com",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "cross-purpose@example.com",
      now: new Date(now.getTime() + 1),
    });
    assert.equal(
      (
        await prisma.authenticationChallenge.findUniqueOrThrow({
          where: { id: establishment.challenge.id },
          select: { status: true },
        })
      ).status,
      "INVALIDATED"
    );
  });
});

test("correct OTP consumption is single-use and transactionally composable", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });
    let callbackSawConsumedRow = false;

    const consumed = await service.consume({
      selector: issued.selector,
      otp: issued.otp.toLowerCase(),
      expectedPurpose: "SIGN_IN",
      now,
      onConsumed: async ({ transaction, challenge }) => {
        const row = await transaction.authenticationChallenge.findUniqueOrThrow({
          where: { id: challenge.id },
        });
        callbackSawConsumedRow = row.status === "CONSUMED";
        return { acceptedUserId: challenge.userId };
      },
    });

    assert.equal(callbackSawConsumedRow, true);
    assert.equal(consumed.kind, "CONSUMED");
    assert.deepEqual(consumed.result, { acceptedUserId: "user-active" });
    assert.equal(consumed.challenge.status, "CONSUMED");
    assert.ok(consumed.challenge.consumedAt);
    assert.equal("verifier" in consumed.challenge, false);
    await expectChallengeError(
      service.consume({
        selector: issued.selector,
        otp: issued.otp,
        expectedPurpose: "SIGN_IN",
        now,
        onConsumed: async () => undefined,
      }),
      "INVALID_OR_EXPIRED_CHALLENGE"
    );
    assert.equal(
      (
        await prisma.authenticationChallenge.findUniqueOrThrow({
          where: { id: issued.challenge.id },
          select: { failedAttempts: true },
        })
      ).failedAttempts,
      0
    );
  });
});

test("wrong and malformed OTP attempts lock exactly at five while purpose mismatch does not count", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });

    await expectChallengeError(
      service.consume({
        selector: issued.selector,
        otp: issued.otp,
        expectedPurpose: "ACCOUNT_ESTABLISHMENT",
        now,
        onConsumed: async () => undefined,
      }),
      "PURPOSE_MISMATCH"
    );
    assert.equal(
      (
        await prisma.authenticationChallenge.findUniqueOrThrow({
          where: { id: issued.challenge.id },
          select: { failedAttempts: true },
        })
      ).failedAttempts,
      0
    );

    const attempts = [differentOtp(issued.otp), "bad", differentOtp(issued.otp), "2345 6789", differentOtp(issued.otp)];
    for (let index = 0; index < attempts.length; index += 1) {
      await expectChallengeError(
        service.consume({
          selector: issued.selector,
          otp: attempts[index],
          expectedPurpose: "SIGN_IN",
          now,
          onConsumed: async () => undefined,
        }),
        index === 4 ? "TOO_MANY_ATTEMPTS" : "INVALID_OR_EXPIRED_CHALLENGE"
      );
    }

    assert.deepEqual(
      await prisma.authenticationChallenge.findUniqueOrThrow({
        where: { id: issued.challenge.id },
        select: { failedAttempts: true, status: true, invalidationReason: true },
      }),
      {
        failedAttempts: 5,
        status: "INVALIDATED",
        invalidationReason: "MAX_ATTEMPTS",
      }
    );
    await expectChallengeError(
      service.consume({
        selector: issued.selector,
        otp: issued.otp,
        expectedPurpose: "SIGN_IN",
        now,
        onConsumed: async () => undefined,
      }),
      "TOO_MANY_ATTEMPTS"
    );
  });
});

test("expiry and disabled-user checks cannot establish authentication authority", async () => {
  await withFixture(async ({ prisma, service }) => {
    const expired = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });
    await expectChallengeError(
      service.consume({
        selector: expired.selector,
        otp: expired.otp,
        expectedPurpose: "SIGN_IN",
        now: afterExpiry,
        onConsumed: async () => undefined,
      }),
      "INVALID_OR_EXPIRED_CHALLENGE"
    );
    assert.equal(
      (
        await prisma.authenticationChallenge.findUniqueOrThrow({
          where: { id: expired.challenge.id },
          select: { status: true },
        })
      ).status,
      "EXPIRED"
    );

    const issued = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "second@example.com",
      now,
    });
    await prisma.user.update({
      where: { id: "user-second" },
      data: { status: "DISABLED", disabledAt: now },
    });
    await expectChallengeError(
      service.consume({
        selector: issued.selector,
        otp: issued.otp,
        expectedPurpose: "SIGN_IN",
        now,
        onConsumed: async () => undefined,
      }),
      "ACCOUNT_DISABLED"
    );
    assert.deepEqual(
      await prisma.authenticationChallenge.findUniqueOrThrow({
        where: { id: issued.challenge.id },
        select: { status: true, failedAttempts: true },
      }),
      { status: "ACTIVE", failedAttempts: 0 }
    );
  });
});

test("a failed downstream transaction rolls challenge consumption back", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.issue({
      purpose: "ACCOUNT_ESTABLISHMENT",
      normalizedEmail: "rollback@example.com",
      now,
    });

    await expectChallengeError(
      service.consume({
        selector: issued.selector,
        otp: issued.otp,
        expectedPurpose: "ACCOUNT_ESTABLISHMENT",
        now,
        onConsumed: async () => {
          throw new Error("downstream transaction failed");
        },
      }),
      "DATA_INTEGRITY_ERROR"
    );
    assert.equal(
      (
        await prisma.authenticationChallenge.findUniqueOrThrow({
          where: { id: issued.challenge.id },
          select: { status: true },
        })
      ).status,
      "ACTIVE"
    );

    const retry = await service.consume({
      selector: issued.selector,
      otp: issued.otp,
      expectedPurpose: "ACCOUNT_ESTABLISHMENT",
      now,
      onConsumed: async () => "completed",
    });
    assert.equal(retry.result, "completed");
  });
});

test("stored key versions survive rotation and unknown versions fail closed", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });
    const rotatedService = createAuthenticationChallengeLifecycleService({
      database: prisma,
      getKeyring: () =>
        parseAuthenticationOtpKeyring({
          activeKeyVersion: "test-v2",
          encodedKeys: [
            `test-v1:${Buffer.alloc(32, 31).toString("base64")}`,
            `test-v2:${Buffer.alloc(32, 32).toString("base64")}`,
          ].join(","),
        }),
    });
    const consumed = await rotatedService.consume({
      selector: issued.selector,
      otp: issued.otp,
      expectedPurpose: "SIGN_IN",
      now,
      onConsumed: async () => "historical-key",
    });
    assert.equal(consumed.result, "historical-key");

    const unknownVersion = await rotatedService.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "second@example.com",
      now,
    });
    await prisma.authenticationChallenge.update({
      where: { id: unknownVersion.challenge.id },
      data: { verifierKeyVersion: "retired-key" },
    });
    await expectChallengeError(
      rotatedService.consume({
        selector: unknownVersion.selector,
        otp: unknownVersion.otp,
        expectedPurpose: "SIGN_IN",
        now,
        onConsumed: async () => "must-not-run",
      }),
      "CONFIGURATION_ERROR",
      [unknownVersion.otp]
    );
    const unchanged = await prisma.authenticationChallenge.findUniqueOrThrow({
      where: { id: unknownVersion.challenge.id },
    });
    assert.equal(unchanged.status, "ACTIVE");
    assert.equal(unchanged.failedAttempts, 0);
  });
});

test("concurrent issuance and consumption preserve one active and one successful consume", async () => {
  await withFixture(async ({ prisma, service, createPeer }) => {
    const peer = createPeer();
    const issueResults = await Promise.allSettled([
      service.issue({
        purpose: "SIGN_IN",
        normalizedEmail: "active@example.com",
        now,
      }),
      peer.service.issue({
        purpose: "SIGN_IN",
        normalizedEmail: "active@example.com",
        now: new Date(now.getTime() + 1),
      }),
    ]);

    assert.ok(issueResults.some((result) => result.status === "fulfilled"));
    const active = await prisma.authenticationChallenge.findMany({
      where: { normalizedEmail: "active@example.com", status: "ACTIVE" },
    });
    assert.equal(active.length, 1);

    const winningIssue = issueResults.find(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<Service["issue"]>>> =>
        result.status === "fulfilled" && result.value.challenge.id === active[0].id
    );
    assert.ok(winningIssue);

    const consumeResults = await Promise.allSettled([
      service.consume({
        selector: winningIssue.value.selector,
        otp: winningIssue.value.otp,
        expectedPurpose: "SIGN_IN",
        now,
        onConsumed: async () => "first",
      }),
      peer.service.consume({
        selector: winningIssue.value.selector,
        otp: winningIssue.value.otp,
        expectedPurpose: "SIGN_IN",
        now,
        onConsumed: async () => "second",
      }),
    ]);

    assert.equal(
      consumeResults.filter((result) => result.status === "fulfilled").length,
      1
    );
    assert.equal(
      (
        await prisma.authenticationChallenge.findUniqueOrThrow({
          where: { id: active[0].id },
          select: { status: true },
        })
      ).status,
      "CONSUMED"
    );
  });
});

test("concurrent wrong attempts never exceed the failure cap", async () => {
  await withFixture(async ({ prisma, service, createPeer }) => {
    const peer = createPeer();
    const issued = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });
    const wrong = differentOtp(issued.otp);
    await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        (index % 2 === 0 ? service : peer.service).consume({
          selector: issued.selector,
          otp: wrong,
          expectedPurpose: "SIGN_IN",
          now,
          onConsumed: async () => undefined,
        })
      )
    );

    const afterRace = await prisma.authenticationChallenge.findUniqueOrThrow({
      where: { id: issued.challenge.id },
    });
    assert.equal(
      afterRace.failedAttempts,
      AUTHENTICATION_OTP_MAX_FAILED_ATTEMPTS
    );
    assert.equal(afterRace.status, "INVALIDATED");
    assert.equal(afterRace.invalidationReason, "MAX_ATTEMPTS");
  });
});

test("replacement and consumption races preserve terminal history", async () => {
  await withFixture(async ({ prisma, service, createPeer }) => {
    const peer = createPeer();
    const replacement = await service.issue({
      purpose: "SIGN_IN",
      normalizedEmail: "active@example.com",
      now,
    });
    const raceResults = await Promise.allSettled([
      service.consume({
        selector: replacement.selector,
        otp: replacement.otp,
        expectedPurpose: "SIGN_IN",
        now: new Date(now.getTime() + 1),
        onConsumed: async () => "consumed",
      }),
      peer.service.issue({
        purpose: "SIGN_IN",
        normalizedEmail: "active@example.com",
        now: new Date(now.getTime() + 2),
      }),
    ]);
    assert.ok(raceResults.some((result) => result.status === "fulfilled"));
    assert.ok(
      (
        await prisma.authenticationChallenge.count({
          where: { normalizedEmail: "active@example.com", status: "ACTIVE" },
        })
      ) <= 1
    );
    const racedOld = await prisma.authenticationChallenge.findUniqueOrThrow({
      where: { id: replacement.challenge.id },
    });
    assert.ok(["CONSUMED", "INVALIDATED"].includes(racedOld.status));
  });
});
