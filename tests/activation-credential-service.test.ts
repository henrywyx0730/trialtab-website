import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import {
  ACTIVATION_ID_ALPHABET,
  parseActivationEncryptionKeyring,
} from "../lib/identity/activation-credential";
import {
  ActivationCredentialLifecycleError,
  createActivationCredentialLifecycleService,
  type ActivationCredentialLifecycleErrorCode,
} from "../lib/identity/activation-credential-lifecycle";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const now = new Date();
const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);
const later = new Date(now.getTime() + 48 * 60 * 60 * 1000);
const replacementExpiration = new Date(now.getTime() + 72 * 60 * 60 * 1000);

function testKeyring() {
  return parseActivationEncryptionKeyring({
    activeKeyVersion: "test-v1",
    encodedKeys: `test-v1:${Buffer.alloc(32, 11).toString("base64")}`,
  });
}

async function expectLifecycleError(
  promise: Promise<unknown>,
  code: ActivationCredentialLifecycleErrorCode
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ActivationCredentialLifecycleError);
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /N1-[A-Z0-9-]+/);
    assert.doesNotMatch(JSON.stringify(error), /cause|N1-[A-Z0-9-]+/);
    return true;
  });
}

function settledErrorCodes(results: PromiseSettledResult<unknown>[]) {
  return results.map((result) =>
    result.status === "fulfilled"
      ? "fulfilled"
      : result.reason instanceof ActivationCredentialLifecycleError
        ? result.reason.code
        : "unexpected-error"
  );
}

type Fixture = {
  prisma: PrismaClient;
  service: ReturnType<typeof createActivationCredentialLifecycleService>;
  createPeer(): {
    prisma: PrismaClient;
    service: ReturnType<typeof createActivationCredentialLifecycleService>;
  };
};

async function seedIdentityFixture(prisma: PrismaClient) {
  await prisma.tournament.createMany({
    data: [
      {
        id: "tournament-a",
        name: "Tournament A",
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "legacy_v1",
      },
      {
        id: "tournament-b",
        name: "Tournament B",
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "legacy_v1",
      },
    ],
  });
  await prisma.team.createMany({
    data: [
      { id: "team-a", tournamentId: "tournament-a", teamNumber: "1" },
      { id: "team-b", tournamentId: "tournament-b", teamNumber: "2" },
    ],
  });
  await prisma.teamMember.createMany({
    data: [
      { id: "member-valid", teamId: "team-a", name: "Valid Member" },
      { id: "member-claimed", teamId: "team-a", name: "Claimed Member" },
      { id: "member-concurrent", teamId: "team-a", name: "Concurrent Member" },
      { id: "member-regenerate", teamId: "team-a", name: "Regenerate Member" },
      { id: "member-consumed", teamId: "team-a", name: "Consumed Member" },
      { id: "member-cross", teamId: "team-b", name: "Cross Member" },
    ],
  });
  await prisma.judge.createMany({
    data: [
      {
        id: "judge-valid",
        tournamentId: "tournament-a",
        name: "Valid Judge",
        accessCode: "valid-code",
      },
      {
        id: "judge-cross",
        tournamentId: "tournament-b",
        name: "Cross Judge",
        accessCode: "cross-code",
      },
    ],
  });
  await prisma.tournamentIdentity.createMany({
    data: [
      {
        id: "participant-valid",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-valid",
      },
      {
        id: "participant-claimed",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-claimed",
      },
      {
        id: "participant-concurrent",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-concurrent",
      },
      {
        id: "participant-regenerate",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-regenerate",
      },
      {
        id: "participant-consumed",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-consumed",
      },
      {
        id: "participant-cross",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        teamMemberId: "member-cross",
      },
      {
        id: "judge-identity-valid",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-valid",
      },
      {
        id: "judge-identity-cross",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-cross",
      },
    ],
  });
  await prisma.user.create({ data: { id: "claimed-user" } });
  await prisma.tournamentIdentity.update({
    where: { id: "participant-claimed" },
    data: {
      claimedByUserId: "claimed-user",
      claimedAt: now,
    },
  });
}

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const testDatabase = createDisposableTestDatabase(
    "numt-activation-lifecycle-",
    repositoryRoot
  );
  deployCommittedMigrations(repositoryRoot, testDatabase);

  const clients: PrismaClient[] = [];
  const createClient = () => {
    const prisma = new PrismaClient({
      adapter: new PrismaBetterSqlite3({ url: testDatabase.databaseUrl }),
      transactionOptions: { maxWait: 10_000, timeout: 10_000 },
    });
    clients.push(prisma);
    return prisma;
  };
  const createService = (prisma: PrismaClient) =>
    createActivationCredentialLifecycleService({
      database: prisma,
      getKeyring: testKeyring,
    });
  const prisma = createClient();

  try {
    await seedIdentityFixture(prisma);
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

test("initial creation returns one raw token without persisting plaintext", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.createForIdentity({
      tournamentIdentityId: "participant-valid",
      expiresAt: future,
      now,
    });
    const body = issued.activationId.slice(3).replaceAll("-", "");
    const pattern = new RegExp(
      `^N1-(?:[${ACTIVATION_ID_ALPHABET}]{4}-){6}[${ACTIVATION_ID_ALPHABET}]{4}$`
    );

    assert.equal(issued.kind, "CREATED");
    assert.match(issued.activationId, pattern);
    assert.equal(issued.credential.status, "ACTIVE");
    assert.equal(issued.credential.tournamentIdentityId, "participant-valid");

    const row = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });
    for (const value of Object.values(row)) {
      if (typeof value === "string") {
        assert.ok(!value.includes(issued.activationId));
        assert.ok(!value.includes(body));
      } else if (value instanceof Uint8Array) {
        const decoded = Buffer.from(value).toString("utf8");
        assert.ok(!decoded.includes(issued.activationId));
        assert.ok(!decoded.includes(body));
      }
    }

    await expectLifecycleError(
      service.createForIdentity({
        tournamentIdentityId: "participant-valid",
        expiresAt: future,
        now,
      }),
      "ACTIVE_CREDENTIAL_ALREADY_EXISTS"
    );
    await expectLifecycleError(
      service.createForIdentity({
        tournamentIdentityId: "participant-claimed",
        expiresAt: future,
        now,
      }),
      "IDENTITY_ALREADY_CLAIMED"
    );
    await expectLifecycleError(
      service.createForIdentity({
        tournamentIdentityId: "participant-concurrent",
        expiresAt: now,
        now,
      }),
      "INVALID_EXPIRATION"
    );
  });
});

test("first issuance validates Judge and TeamMember tournament consistency", async () => {
  await withFixture(async ({ service }) => {
    const judgeIssued = await service.createForIdentity({
      tournamentIdentityId: "judge-identity-valid",
      expiresAt: future,
      now,
    });
    assert.equal(judgeIssued.kind, "CREATED");

    await expectLifecycleError(
      service.createForIdentity({
        tournamentIdentityId: "judge-identity-cross",
        expiresAt: future,
        now,
      }),
      "INVALID_TOURNAMENT_IDENTITY"
    );
    await expectLifecycleError(
      service.createForIdentity({
        tournamentIdentityId: "participant-cross",
        expiresAt: future,
        now,
      }),
      "INVALID_TOURNAMENT_IDENTITY"
    );
  });
});

test("current resolution and exact resend are explicit, stable, and fail closed", async () => {
  await withFixture(async ({ prisma, service }) => {
    assert.deepEqual(
      await service.resolveCurrent({
        tournamentIdentityId: "participant-valid",
        now,
      }),
      { kind: "NO_ACTIVE_CREDENTIAL" }
    );
    assert.deepEqual(
      await service.resolveCurrent({
        tournamentIdentityId: "missing-identity",
        now,
      }),
      { kind: "IDENTITY_NOT_FOUND" }
    );
    assert.deepEqual(
      await service.resolveCurrent({
        tournamentIdentityId: "participant-claimed",
        now,
      }),
      { kind: "IDENTITY_ALREADY_CLAIMED" }
    );

    const issued = await service.createForIdentity({
      tournamentIdentityId: "participant-valid",
      expiresAt: future,
      now,
    });
    assert.equal(
      (await service.resolveCurrent({
        tournamentIdentityId: "participant-valid",
        now,
      })).kind,
      "ACTIVE"
    );

    const before = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });
    const first = await service.recoverForResend({
      tournamentIdentityId: "participant-valid",
      now,
    });
    const second = await service.recoverForResend({
      tournamentIdentityId: "participant-valid",
      now,
    });
    assert.ok(first.activationId === issued.activationId);
    assert.ok(second.activationId === issued.activationId);
    assert.deepEqual(
      await prisma.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      }),
      before
    );
    assert.equal(
      (await service.resolveCurrent({
        tournamentIdentityId: "participant-valid",
        now: later,
      })).kind,
      "EXPIRED"
    );
    await expectLifecycleError(
      service.recoverForResend({
        tournamentIdentityId: "participant-valid",
        now: later,
      }),
      "CREDENTIAL_EXPIRED"
    );

    const tampered = Uint8Array.from(before.encryptedCiphertext!);
    tampered[0] ^= 1;
    await prisma.activationCredential.update({
      where: { id: issued.credential.id },
      data: { encryptedCiphertext: tampered },
    });
    await expectLifecycleError(
      service.recoverForResend({
        tournamentIdentityId: "participant-valid",
        now,
      }),
      "CREDENTIAL_RECOVERY_FAILED"
    );
    assert.equal(
      (await prisma.activationCredential.findUniqueOrThrow({
        where: { id: issued.credential.id },
      })).status,
      "ACTIVE"
    );
  });
});

test("claimed identities and verifier mismatch cannot resend", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.createForIdentity({
      tournamentIdentityId: "participant-valid",
      expiresAt: future,
      now,
    });
    await prisma.user.create({ data: { id: "later-user" } });
    await prisma.tournamentIdentity.update({
      where: { id: "participant-valid" },
      data: { claimedByUserId: "later-user", claimedAt: now },
    });
    await expectLifecycleError(
      service.recoverForResend({
        tournamentIdentityId: "participant-valid",
        now,
      }),
      "IDENTITY_ALREADY_CLAIMED"
    );

    const judgeIssued = await service.createForIdentity({
      tournamentIdentityId: "judge-identity-valid",
      expiresAt: future,
      now,
    });
    await prisma.activationCredential.update({
      where: { id: judgeIssued.credential.id },
      data: { verifier: Uint8Array.from(Buffer.alloc(32, 19)) },
    });
    await expectLifecycleError(
      service.recoverForResend({
        tournamentIdentityId: "judge-identity-valid",
        now,
      }),
      "CREDENTIAL_RECOVERY_FAILED"
    );
    assert.equal(issued.credential.status, "ACTIVE");
  });
});

test("expiry is conditional, atomic, and erases recoverable material", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.createForIdentity({
      tournamentIdentityId: "participant-valid",
      expiresAt: future,
      now,
    });
    const before = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });

    await expectLifecycleError(
      service.expire({ credentialId: issued.credential.id, now }),
      "CREDENTIAL_NOT_EXPIRED"
    );
    const expired = await service.expire({
      credentialId: issued.credential.id,
      now: later,
    });
    assert.equal(expired.status, "EXPIRED");

    const row = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });
    assert.equal(row.encryptedCiphertext, null);
    assert.equal(row.encryptionIv, null);
    assert.equal(row.authenticationTag, null);
    assert.ok(row.expiredAt);
    assert.deepEqual(row.verifier, before.verifier);
    await expectLifecycleError(
      service.expire({ credentialId: issued.credential.id, now: later }),
      "CREDENTIAL_TERMINAL"
    );
    await expectLifecycleError(
      service.recoverForResend({
        tournamentIdentityId: "participant-valid",
        now: later,
      }),
      "CREDENTIAL_TERMINAL"
    );
  });
});

test("revocation requires a reason and cannot revive or repeat a terminal row", async () => {
  await withFixture(async ({ prisma, service }) => {
    const issued = await service.createForIdentity({
      tournamentIdentityId: "participant-valid",
      expiresAt: future,
      now,
    });
    const before = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });

    await expectLifecycleError(
      service.revoke({ credentialId: issued.credential.id, reason: "  ", now }),
      "INVALID_REVOCATION_REASON"
    );
    const revoked = await service.revoke({
      credentialId: issued.credential.id,
      reason: "  Replaced by administrator  ",
      now,
    });
    assert.equal(revoked.status, "REVOKED");

    const row = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });
    assert.equal(row.revocationReason, "Replaced by administrator");
    assert.equal(row.encryptedCiphertext, null);
    assert.equal(row.encryptionIv, null);
    assert.equal(row.authenticationTag, null);
    assert.deepEqual(row.verifier, before.verifier);
    await expectLifecycleError(
      service.revoke({
        credentialId: issued.credential.id,
        reason: "Second revoke",
        now,
      }),
      "CREDENTIAL_TERMINAL"
    );
    await expectLifecycleError(
      service.recoverForResend({
        tournamentIdentityId: "participant-valid",
        now,
      }),
      "CREDENTIAL_TERMINAL"
    );
  });
});

test("regeneration replaces revoked or expired credentials but reuses valid ACTIVE", async () => {
  await withFixture(async ({ prisma, service }) => {
    const original = await service.createForIdentity({
      tournamentIdentityId: "participant-regenerate",
      expiresAt: future,
      now,
    });
    const reuse = await service.regenerateForIdentity({
      tournamentIdentityId: "participant-regenerate",
      expiresAt: later,
      now,
    });
    assert.equal(reuse.kind, "REUSE_ACTIVE_CREDENTIAL");
    assert.equal(reuse.credential.id, original.credential.id);
    assert.ok(!("activationId" in reuse));
    const reuseWithoutKeyring = await createActivationCredentialLifecycleService({
      database: prisma,
      getKeyring() {
        throw new Error("keyring should not be loaded for ACTIVE reuse");
      },
    }).regenerateForIdentity({
      tournamentIdentityId: "participant-regenerate",
      expiresAt: later,
      now,
    });
    assert.equal(reuseWithoutKeyring.kind, "REUSE_ACTIVE_CREDENTIAL");

    await service.revoke({
      credentialId: original.credential.id,
      reason: "Explicit replacement",
      now,
    });
    const replacement = await service.regenerateForIdentity({
      tournamentIdentityId: "participant-regenerate",
      expiresAt: later,
      now,
    });
    assert.equal(replacement.kind, "CREATED");
    if (replacement.kind !== "CREATED") assert.fail("replacement was not created");
    assert.ok(replacement.activationId !== original.activationId);
    assert.equal(
      await prisma.activationCredential.count({
        where: {
          tournamentIdentityId: "participant-regenerate",
          status: "ACTIVE",
        },
      }),
      1
    );
    assert.equal(
      (await prisma.activationCredential.findUniqueOrThrow({
        where: { id: original.credential.id },
      })).status,
      "REVOKED"
    );

    const expiring = await service.createForIdentity({
      tournamentIdentityId: "participant-concurrent",
      expiresAt: future,
      now,
    });
    const afterExpiry = await service.regenerateForIdentity({
      tournamentIdentityId: "participant-concurrent",
      expiresAt: replacementExpiration,
      now: later,
    });
    assert.equal(afterExpiry.kind, "CREATED");
    assert.equal(
      (await prisma.activationCredential.findUniqueOrThrow({
        where: { id: expiring.credential.id },
      })).status,
      "EXPIRED"
    );
  });
});

test("regeneration supports no history but blocks CONSUMED and claimed identities", async () => {
  await withFixture(async ({ prisma, service }) => {
    const created = await service.regenerateForIdentity({
      tournamentIdentityId: "participant-valid",
      expiresAt: future,
      now,
    });
    assert.equal(created.kind, "CREATED");

    const consumed = await service.createForIdentity({
      tournamentIdentityId: "participant-consumed",
      expiresAt: future,
      now,
    });
    await prisma.activationCredential.update({
      where: { id: consumed.credential.id },
      data: {
        status: "CONSUMED",
        consumedAt: now,
        encryptedCiphertext: null,
        encryptionIv: null,
        authenticationTag: null,
      },
    });
    await expectLifecycleError(
      service.regenerateForIdentity({
        tournamentIdentityId: "participant-consumed",
        expiresAt: later,
        now,
      }),
      "CREDENTIAL_TERMINAL"
    );
    await expectLifecycleError(
      service.regenerateForIdentity({
        tournamentIdentityId: "participant-claimed",
        expiresAt: future,
        now,
      }),
      "IDENTITY_ALREADY_CLAIMED"
    );
  });
});

test("competing creation and regeneration persist at most one ACTIVE credential", async () => {
  await withFixture(async ({ prisma, service, createPeer }) => {
    const peer = createPeer();
    const createResults = await Promise.allSettled([
      service.createForIdentity({
        tournamentIdentityId: "participant-concurrent",
        expiresAt: future,
        now,
      }),
      peer.service.createForIdentity({
        tournamentIdentityId: "participant-concurrent",
        expiresAt: future,
        now,
      }),
    ]);
    assert.equal(
      createResults.filter((result) => result.status === "fulfilled").length,
      1,
      settledErrorCodes(createResults).join(", ")
    );
    assert.equal(
      await prisma.activationCredential.count({
        where: {
          tournamentIdentityId: "participant-concurrent",
          status: "ACTIVE",
        },
      }),
      1
    );

    const expiring = await service.createForIdentity({
      tournamentIdentityId: "participant-regenerate",
      expiresAt: future,
      now,
    });
    const regenerateResults = await Promise.allSettled([
      service.regenerateForIdentity({
        tournamentIdentityId: "participant-regenerate",
        expiresAt: replacementExpiration,
        now: later,
      }),
      peer.service.regenerateForIdentity({
        tournamentIdentityId: "participant-regenerate",
        expiresAt: replacementExpiration,
        now: later,
      }),
    ]);
    assert.ok(regenerateResults.some((result) => result.status === "fulfilled"));
    assert.equal(
      await prisma.activationCredential.count({
        where: {
          tournamentIdentityId: "participant-regenerate",
          status: "ACTIVE",
        },
      }),
      1
    );
    assert.equal(
      (await prisma.activationCredential.findUniqueOrThrow({
        where: { id: expiring.credential.id },
      })).status,
      "EXPIRED"
    );
  });
});

test("competing revoke operations perform exactly one terminal transition", async () => {
  await withFixture(async ({ prisma, service, createPeer }) => {
    const peer = createPeer();
    const issued = await service.createForIdentity({
      tournamentIdentityId: "participant-valid",
      expiresAt: future,
      now,
    });
    const results = await Promise.allSettled([
      service.revoke({
        credentialId: issued.credential.id,
        reason: "First revoke",
        now,
      }),
      peer.service.revoke({
        credentialId: issued.credential.id,
        reason: "Second revoke",
        now,
      }),
    ]);

    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const row = await prisma.activationCredential.findUniqueOrThrow({
      where: { id: issued.credential.id },
    });
    assert.equal(row.status, "REVOKED");
    assert.equal(row.encryptedCiphertext, null);
  });
});

test("the lifecycle service remains internal and server-facaded", () => {
  const facade = readFileSync(
    join(
      repositoryRoot,
      "lib",
      "identity",
      "activation-credential-service.server.ts"
    ),
    "utf8"
  );
  const lifecycle = readFileSync(
    join(
      repositoryRoot,
      "lib",
      "identity",
      "activation-credential-lifecycle.ts"
    ),
    "utf8"
  );
  const applicationSources = readdirSync(join(repositoryRoot, "app"), {
    recursive: true,
  })
    .filter((path): path is string => typeof path === "string" && /\.(?:ts|tsx)$/.test(path))
    .map((path) => readFileSync(join(repositoryRoot, "app", path), "utf8"))
    .join("\n");

  assert.match(facade, /import\s+["']server-only["']/);
  assert.doesNotMatch(applicationSources, /activation-credential-(?:service|lifecycle)/);
  assert.doesNotMatch(
    `${facade}\n${lifecycle}`,
    /console\.|email|InvitationDeliveryAttempt|NEXT_PUBLIC/i
  );
});
