import assert from "node:assert/strict";
import test from "node:test";

import type { ApplicationPrismaClient } from "../lib/database/application-prisma";
import {
  parsePostgresqlConcurrencyTarget,
  verifyPostgresqlConcurrencyTarget,
} from "./support/postgresql-concurrency-target";

const enabled = Boolean(
  process.env.TRIALTAB_CONCURRENCY_DATABASE_URL &&
    process.env.TRIALTAB_CONCURRENCY_DIRECT_URL &&
    process.env.TRIALTAB_CONCURRENCY_CONFIRM_WRITES
);

const appTables = [
  "Tournament",
  "User",
  "Session",
  "UserEmail",
  "AuthenticationChallenge",
  "AdminBootstrapGrant",
  "TournamentMembership",
  "TournamentIdentity",
  "ActivationCredential",
  "InvitationDeliveryAttempt",
  "InvitationDeliveryProviderEvent",
  "Team",
  "Pairing",
  "Ballot",
  "BallotRevision",
  "Score",
  "Judge",
  "JudgeConflict",
  "TeamMember",
  "RoundRoleAssignment",
  "JudgeAssignment",
  "AwardNomination",
  "UserAccount",
] as const;

function completeScores(offset = 0) {
  const scores: Array<{
    side: "P" | "D";
    category: string;
    slot: number | null;
    value: number;
  }> = [
    { side: "P" as const, category: "opening", slot: null, value: 8 + offset },
    { side: "D" as const, category: "opening", slot: null, value: 7 },
    { side: "P" as const, category: "closing", slot: null, value: 9 },
    { side: "D" as const, category: "closing", slot: null, value: 8 },
  ];
  for (let slot = 1; slot <= 2; slot += 1) {
    scores.push(
      { side: "P", category: "direct_exam", slot, value: 8 },
      { side: "P", category: "witness_direct", slot, value: 8 },
      { side: "P", category: "witness_cross", slot, value: 7 },
      { side: "D", category: "cross_exam", slot, value: 7 },
      { side: "D", category: "direct_exam", slot, value: 8 },
      { side: "D", category: "witness_direct", slot, value: 8 },
      { side: "D", category: "witness_cross", slot, value: 7 },
      { side: "P", category: "cross_exam", slot, value: 7 }
    );
  }
  return scores;
}

async function cleanupRuntimeFixture(
  database: ApplicationPrismaClient,
  claimedUserId: string | null
) {
  const userIds = [
    "pg-judge-user",
    "pg-admin-user",
    "pg-signin-user",
    ...(claimedUserId ? [claimedUserId] : []),
  ];
  const ballotIds = (
    await database.ballot.findMany({
      where: { pairingId: "pg-pairing" },
      select: { id: true },
    })
  ).map(({ id }) => id);
  const credentialIds = (
    await database.activationCredential.findMany({
      where: { tournamentIdentityId: "pg-claim-identity" },
      select: { id: true },
    })
  ).map(({ id }) => id);
  const attemptIds = credentialIds.length
    ? (
        await database.invitationDeliveryAttempt.findMany({
          where: { activationCredentialId: { in: credentialIds } },
          select: { id: true },
        })
      ).map(({ id }) => id)
    : [];

  await database.invitationDeliveryProviderEvent.deleteMany({
    where: {
      OR: [
        { providerName: "resend", providerEventId: "pg-runtime-event" },
        ...(attemptIds.length
          ? [{ invitationDeliveryAttemptId: { in: attemptIds } }]
          : []),
      ],
    },
  });
  if (attemptIds.length) {
    await database.invitationDeliveryAttempt.deleteMany({
      where: { id: { in: attemptIds } },
    });
  }
  if (credentialIds.length) {
    await database.activationCredential.deleteMany({
      where: { id: { in: credentialIds } },
    });
  }
  await database.authenticationChallenge.deleteMany({
    where: {
      OR: [
        { userId: { in: userIds } },
        { normalizedEmail: { in: ["signin@example.test", "claim@example.test"] } },
      ],
    },
  });
  await database.session.deleteMany({ where: { userId: { in: userIds } } });
  await database.adminBootstrapGrant.deleteMany({
    where: {
      tournamentId: {
        in: ["pg-runtime-tournament", "pg-bootstrap-tournament"],
      },
    },
  });
  if (ballotIds.length) {
    await database.ballotRevision.deleteMany({
      where: { ballotId: { in: ballotIds } },
    });
    await database.score.deleteMany({ where: { ballotId: { in: ballotIds } } });
    await database.awardNomination.deleteMany({
      where: { ballotId: { in: ballotIds } },
    });
    await database.ballot.deleteMany({ where: { id: { in: ballotIds } } });
  }
  await database.judgeAssignment.deleteMany({ where: { id: "pg-assignment" } });
  await database.tournamentIdentity.deleteMany({
    where: { id: { in: ["pg-judge-identity", "pg-claim-identity"] } },
  });
  await database.tournamentRoleGrant.deleteMany({
    where: { membership: { tournamentId: "pg-runtime-tournament", userId: { in: userIds } } },
  });
  await database.tournamentMembership.deleteMany({
    where: { tournamentId: "pg-runtime-tournament", userId: { in: userIds } },
  });
  await database.userEmail.deleteMany({ where: { userId: { in: userIds } } });
  await database.judge.deleteMany({
    where: { id: { in: ["pg-judge", "pg-claim-judge"] } },
  });
  await database.pairing.deleteMany({ where: { id: "pg-pairing" } });
  await database.team.deleteMany({
    where: { id: { in: ["pg-team-p", "pg-team-d"] } },
  });
  await database.user.deleteMany({ where: { id: { in: userIds } } });
  await database.tournament.deleteMany({
    where: {
      id: { in: ["pg-runtime-tournament", "pg-bootstrap-tournament"] },
    },
  });
}

test(
  "disposable PostgreSQL runtime preserves critical transactional service contracts",
  { skip: !enabled },
  async () => {
    const target = parsePostgresqlConcurrencyTarget(process.env);
    const { createApplicationPrismaClient } = await import(
      "../lib/database/application-prisma"
    );
    const { createBallotLifecycleService } = await import(
      "../lib/ballots/ballot-lifecycle"
    );
    const { createAuthenticationChallengeLifecycleService } = await import(
      "../lib/identity/authentication-challenge-lifecycle"
    );
    const { parseAuthenticationOtpKeyring } = await import(
      "../lib/identity/authentication-challenge"
    );
    const { createSessionInTransaction } = await import(
      "../lib/identity/session-lifecycle"
    );
    const { createActivationCredentialLifecycleService } = await import(
      "../lib/identity/activation-credential-lifecycle"
    );
    const { parseActivationEncryptionKeyring } = await import(
      "../lib/identity/activation-credential"
    );
    const { createActivationClaimService } = await import(
      "../lib/identity/activation-claim"
    );
    const { revokeSessionInTransaction } = await import(
      "../lib/identity/session-lifecycle"
    );
    const { createAdminBootstrapGrantService } = await import(
      "../lib/identity/admin-bootstrap-lifecycle"
    );
    const { createProtectedTournamentReadHandlers } = await import(
      "../lib/authorization/protected-tournament-reads"
    );
    const { createInvitationDeliveryReconciliationService } = await import(
      "../lib/identity/invitation-delivery-reconciliation"
    );

    const database = createApplicationPrismaClient({
      TRIALTAB_DATABASE_BACKEND: "postgresql",
      TRIALTAB_POSTGRES_DATABASE_URL: target.runtimeUrl,
    });
    let fixtureStarted = false;
    let fixtureCompleted = false;
    let claimedUserId: string | null = null;
    try {
      await verifyPostgresqlConcurrencyTarget(database, target);

      const migrationCount = await database.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM "_prisma_migrations"
        WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
      `;
      assert.equal(migrationCount[0]?.count, BigInt(1));

      for (const table of appTables) {
        const rows = await database.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*)::bigint AS count FROM "${table}"`
        );
        assert.equal(
          rows[0]?.count,
          BigInt(0),
          `authorized database table ${table} must be empty`
        );
      }
      fixtureStarted = true;

      await assert.rejects(
        database.$transaction(async (transaction) => {
          await transaction.user.create({ data: { id: "rollback-user" } });
          throw new Error("ROLLBACK_PROBE");
        }),
        /ROLLBACK_PROBE/u
      );
      assert.equal(await database.user.count({ where: { id: "rollback-user" } }), 0);

      const now = new Date("2035-01-02T03:04:05.000Z");
      await database.tournament.create({
        data: { id: "pg-runtime-tournament", name: "Runtime PoC", rounds: 4, format: "4v4" },
      });
      await database.user.createMany({
        data: [
          { id: "pg-judge-user" },
          { id: "pg-admin-user" },
          { id: "pg-signin-user" },
        ],
      });
      await database.userEmail.create({
        data: {
          id: "pg-signin-email",
          userId: "pg-signin-user",
          displayEmail: "signin@example.test",
          normalizedEmail: "signin@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
      });
      await database.tournamentMembership.createMany({
        data: [
          {
            id: "pg-judge-membership",
            userId: "pg-judge-user",
            tournamentId: "pg-runtime-tournament",
            role: "JUDGE",
          },
          {
            id: "pg-admin-membership",
            userId: "pg-admin-user",
            tournamentId: "pg-runtime-tournament",
            role: "ADMIN",
          },
        ],
      });
      await database.tournamentRoleGrant.createMany({
        data: [
          { membershipId: "pg-judge-membership", role: "JUDGE" },
          { membershipId: "pg-admin-membership", role: "ADMIN" },
        ],
      });
      await database.team.createMany({
        data: [
          { id: "pg-team-p", tournamentId: "pg-runtime-tournament", teamNumber: "101" },
          { id: "pg-team-d", tournamentId: "pg-runtime-tournament", teamNumber: "102" },
        ],
      });
      await database.pairing.create({
        data: {
          id: "pg-pairing",
          tournamentId: "pg-runtime-tournament",
          roundNumber: 1,
          prosecutionId: "pg-team-p",
          defenseId: "pg-team-d",
        },
      });
      await database.judge.create({
        data: {
          id: "pg-judge",
          tournamentId: "pg-runtime-tournament",
          name: "PostgreSQL Judge",
          accessCode: "runtime-poc-only",
        },
      });
      await database.tournamentIdentity.create({
        data: {
          id: "pg-judge-identity",
          tournamentId: "pg-runtime-tournament",
          type: "JUDGE",
          claimedByUserId: "pg-judge-user",
          judgeId: "pg-judge",
          claimedAt: now,
        },
      });
      await database.judgeAssignment.create({
        data: {
          id: "pg-assignment",
          pairingId: "pg-pairing",
          judgeId: "pg-judge",
          position: "SCORING",
          status: "assigned",
        },
      });

      const ballots = createBallotLifecycleService({ database });
      const drafts = await Promise.allSettled([
        ballots.createJudgeDraft({
          userId: "pg-judge-user",
          pairingId: "pg-pairing",
          judgeName: "ignored",
          scores: [],
          awardNominations: [],
        }),
        ballots.createJudgeDraft({
          userId: "pg-judge-user",
          pairingId: "pg-pairing",
          judgeName: "ignored",
          scores: [],
          awardNominations: [],
        }),
      ]);
      assert.equal(drafts.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(drafts.filter((result) => result.status === "rejected").length, 1);
      const draft = drafts.find(
        (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof ballots.createJudgeDraft>>> =>
          result.status === "fulfilled"
      )?.value;
      assert.ok(draft);

      const submitted = await ballots.submitJudgeBallot({
        userId: "pg-judge-user",
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "ignored",
        scores: completeScores(),
        awardNominations: [],
      });
      assert.equal(submitted.ballot.lifecycleStatus, "SUBMITTED");

      const corrections = await Promise.allSettled([
        ballots.correctSubmittedBallotAsAdmin({
          userId: "pg-admin-user",
          ballotId: draft.ballot.id,
          expectedRevisionNumber: 2,
          reason: "PostgreSQL concurrency probe A",
          judgeName: "PostgreSQL Judge",
          scores: completeScores(1),
          awardNominations: [],
        }),
        ballots.correctSubmittedBallotAsAdmin({
          userId: "pg-admin-user",
          ballotId: draft.ballot.id,
          expectedRevisionNumber: 2,
          reason: "PostgreSQL concurrency probe B",
          judgeName: "PostgreSQL Judge",
          scores: completeScores(2),
          awardNominations: [],
        }),
      ]);
      assert.equal(corrections.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(corrections.filter((result) => result.status === "rejected").length, 1);
      assert.equal(await database.ballotRevision.count({ where: { ballotId: draft.ballot.id } }), 3);

      const reads = createProtectedTournamentReadHandlers({
        database,
        authenticateRead: async () => ({
          userId: "pg-admin-user",
          sessionId: "pg-runtime-session",
        }),
      });
      const standingsResponse = await reads.getStandings(
        new Request(
          "https://trialtab.test/api/standings?tournamentId=pg-runtime-tournament"
        )
      );
      assert.equal(standingsResponse.status, 200);
      const standings = (await standingsResponse.json()) as {
        standings: Array<{ teamNumber: string }>;
      };
      assert.deepEqual(
        standings.standings.map(({ teamNumber }) => teamNumber).sort(),
        ["101", "102"]
      );

      await database.tournament.create({
        data: {
          id: "pg-bootstrap-tournament",
          name: "Bootstrap Runtime PoC",
          rounds: 4,
          format: "4v4",
        },
      });
      const bootstrap = createAdminBootstrapGrantService({ database });
      const grant = await bootstrap.create({
        tournamentId: "pg-bootstrap-tournament",
        email: "bootstrap@example.test",
        now,
      });
      assert.equal(grant.grant.status, "ACTIVE");

      const reconciliation = createInvitationDeliveryReconciliationService({
        database,
      });
      const providerEvent = {
        providerName: "resend",
        providerEventId: "pg-runtime-event",
        providerEventType: "email.opened",
        deliveryEffect: "IGNORED" as const,
        now,
      };
      assert.deepEqual(await reconciliation.reconcile(providerEvent), {
        duplicate: false,
        outcome: "IGNORED",
      });
      assert.deepEqual(await reconciliation.reconcile(providerEvent), {
        duplicate: true,
        outcome: "IGNORED",
      });

      const otpKeys = parseAuthenticationOtpKeyring({
        activeKeyVersion: "runtime-v1",
        encodedKeys: `runtime-v1:${Buffer.alloc(32, 72).toString("base64")}`,
      });
      const challenges = createAuthenticationChallengeLifecycleService({
        database,
        getKeyring: () => otpKeys,
      });
      const challenge = await challenges.issue({
        purpose: "SIGN_IN",
        normalizedEmail: "signin@example.test",
        now,
      });
      const consumptions = await Promise.allSettled([
        challenges.consume({
          selector: challenge.selector,
          otp: challenge.otp,
          expectedPurpose: "SIGN_IN",
          now,
          onConsumed: ({ transaction, challenge: verified }) =>
            createSessionInTransaction(transaction, { userId: verified.userId!, now }),
        }),
        challenges.consume({
          selector: challenge.selector,
          otp: challenge.otp,
          expectedPurpose: "SIGN_IN",
          now,
          onConsumed: ({ transaction, challenge: verified }) =>
            createSessionInTransaction(transaction, { userId: verified.userId!, now }),
        }),
      ]);
      assert.equal(consumptions.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(consumptions.filter((result) => result.status === "rejected").length, 1);
      assert.equal(await database.session.count({ where: { userId: "pg-signin-user" } }), 1);

      await database.judge.create({
        data: {
          id: "pg-claim-judge",
          tournamentId: "pg-runtime-tournament",
          name: "Claim Judge",
          accessCode: "claim-poc-only",
        },
      });
      await database.tournamentIdentity.create({
        data: {
          id: "pg-claim-identity",
          tournamentId: "pg-runtime-tournament",
          type: "JUDGE",
          judgeId: "pg-claim-judge",
        },
      });
      const activationKeys = parseActivationEncryptionKeyring({
        activeKeyVersion: "runtime-v1",
        encodedKeys: `runtime-v1:${Buffer.alloc(32, 71).toString("base64")}`,
      });
      const activationCredentials = createActivationCredentialLifecycleService({
        database,
        getKeyring: () => activationKeys,
      });
      const claims = createActivationClaimService({
        database,
        challenges,
        createSessionInTransaction,
        revokeSessionInTransaction,
      });
      const activation = await activationCredentials.createForIdentity({
        tournamentIdentityId: "pg-claim-identity",
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        now,
      });
      const establishment = await challenges.issue({
        purpose: "ACCOUNT_ESTABLISHMENT",
        normalizedEmail: "claim@example.test",
        now,
      });
      const claimed = await claims.completeAccountEstablishment({
        activationId: activation.activationId,
        challengeSelector: establishment.selector,
        otp: establishment.otp,
        presentedSession: null,
        now,
      });
      assert.equal(
        (await database.user.findUniqueOrThrow({ where: { id: claimed.user.id } })).status,
        "ACTIVE"
      );
      assert.equal(
        (await database.activationCredential.findUniqueOrThrow({
          where: { id: activation.credential.id },
        })).status,
        "CONSUMED"
      );
      assert.equal(
        (await database.tournamentIdentity.findUniqueOrThrow({
          where: { id: "pg-claim-identity" },
        })).claimedByUserId,
        claimed.user.id
      );
      claimedUserId = claimed.user.id;
      fixtureCompleted = true;
    } finally {
      if (fixtureStarted && fixtureCompleted) {
        await verifyPostgresqlConcurrencyTarget(database, target);
        await cleanupRuntimeFixture(database, claimedUserId);
      } else if (fixtureStarted) {
        process.stderr.write(
          "Disposable PostgreSQL runtime fixture preserved after failure; no cleanup was attempted.\n"
        );
      }
      await database.$disconnect();
    }
  }
);
