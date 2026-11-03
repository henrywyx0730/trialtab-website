import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test, type TestContext } from "node:test";

import { PrismaNeon } from "@prisma/adapter-neon";

import { PrismaClient as NativePostgresqlPrismaClient } from "../app/generated/prisma-postgresql/client";
import type { ApplicationPrismaClient } from "../lib/database/application-prisma";
import { createApplicationPrismaClient } from "../lib/database/application-prisma";
import { createAdminJudgeManagementHandlers } from "../lib/authorization/admin-judge-management";
import { createJudgeAssignmentManagementHandlers } from "../lib/authorization/judge-assignment-management";
import { createBallotLifecycleService } from "../lib/ballots/ballot-lifecycle";
import { runSerializableTransactionWithRetry } from "../lib/database/serializable-transaction";
import { parseActivationEncryptionKeyring } from "../lib/identity/activation-credential";
import { createActivationCredentialLifecycleService } from "../lib/identity/activation-credential-lifecycle";
import type {
  InvitationEmailMessage,
  InvitationEmailSender,
} from "../lib/identity/invitation-email";
import { createInvitationDeliveryTrackingService } from "../lib/identity/invitation-delivery-tracking";
import { createInvitationSendingService } from "../lib/identity/invitation-sending";
import {
  assertPostgresqlConcurrencyCatalogCounts,
  assertOwnedFixtureIds,
  connectPostgresqlConcurrencyParticipants,
  createPostgresqlConcurrencyRunScope,
  createTransactionBarrierDatabase,
  createTransactionDiagnostic,
  databaseErrorCode,
  DeterministicBarrier,
  ownedFixtureId,
  POSTGRESQL_CONCURRENCY_CATALOG_QUERY,
  POSTGRESQL_CONCURRENCY_SCENARIOS,
  POSTGRESQL_CONCURRENCY_TIMING,
  recordTransactionHttpOutcome,
  runEvidencePreservingScenario,
  type PostgresqlConcurrencyCatalogCounts,
  type TransactionDiagnostic,
} from "./support/postgresql-concurrency-harness";
import {
  isPostgresqlConcurrencyRunEnabled,
  parsePostgresqlConcurrencyTarget,
  verifyPostgresqlConcurrencyTarget,
  type PostgresqlConcurrencyTarget,
} from "./support/postgresql-concurrency-target";

const enabled = isPostgresqlConcurrencyRunEnabled(process.env);
const now = new Date("2036-01-02T03:04:05.000Z");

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

type Fixture = ReturnType<typeof fixtureIds>;

function fixtureIds(scope: string) {
  const id = (suffix: string) => ownedFixtureId(scope, suffix);
  return {
    scope,
    tournament: id("tournament"),
    adminUser: id("admin-user"),
    adminMembership: id("admin-membership"),
    judgeUsers: [id("judge-user-a"), id("judge-user-b"), id("judge-user-c")],
    judgeEmails: [id("judge-email-a"), id("judge-email-b"), id("judge-email-c")],
    judgeMemberships: [
      id("judge-membership-a"),
      id("judge-membership-b"),
      id("judge-membership-c"),
    ],
    judges: [id("judge-a"), id("judge-b"), id("judge-c")],
    identities: [id("identity-a"), id("identity-b"), id("identity-c")],
    teams: [id("team-a"), id("team-b"), id("team-c"), id("team-d")],
    pairings: [id("pairing-round-1-a"), id("pairing-round-1-b"), id("pairing-round-2")],
    assignments: [id("assignment-a"), id("assignment-b"), id("assignment-c")],
    retryTeams: [id("retry-team-success"), id("retry-team-exhausted"), id("rollback-team")],
  } as const;
}

function scopedIds(fixture: Fixture) {
  return [
    fixture.tournament,
    fixture.adminUser,
    fixture.adminMembership,
    ...fixture.judgeUsers,
    ...fixture.judgeEmails,
    ...fixture.judgeMemberships,
    ...fixture.judges,
    ...fixture.identities,
    ...fixture.teams,
    ...fixture.pairings,
    ...fixture.assignments,
    ...fixture.retryTeams,
  ];
}

function pooledClient(url: string) {
  return createApplicationPrismaClient({
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: url,
  });
}

function raceClient(url: string): ApplicationPrismaClient {
  const adapter = new PrismaNeon({ connectionString: url });
  return new NativePostgresqlPrismaClient({
    adapter,
    transactionOptions: {
      maxWait: POSTGRESQL_CONCURRENCY_TIMING.transactionMaxWaitMs,
      timeout: POSTGRESQL_CONCURRENCY_TIMING.transactionTimeoutMs,
    },
  }) as unknown as ApplicationPrismaClient;
}

function directClient(url: string): ApplicationPrismaClient {
  const adapter = new PrismaNeon({ connectionString: url });
  return new NativePostgresqlPrismaClient({ adapter }) as unknown as ApplicationPrismaClient;
}

function request(body: unknown) {
  return new Request("https://trialtab.invalid/api/concurrency", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function responseBody(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

function completeScores(offset = 0) {
  const scores: Array<{
    side: "P" | "D";
    category: string;
    slot: number | null;
    value: number;
    comment: string;
  }> = [
    { side: "P", category: "opening", slot: null, value: 8 + offset, comment: "P opening" },
    { side: "D", category: "opening", slot: null, value: 7, comment: "D opening" },
    { side: "P", category: "closing", slot: null, value: 9, comment: "P closing" },
    { side: "D", category: "closing", slot: null, value: 8, comment: "D closing" },
  ];
  for (let slot = 1; slot <= 2; slot += 1) {
    scores.push(
      { side: "P", category: "direct_exam", slot, value: 8, comment: `P direct ${slot}` },
      { side: "P", category: "witness_direct", slot, value: 8, comment: `P witness direct ${slot}` },
      { side: "P", category: "witness_cross", slot, value: 7, comment: `P witness cross ${slot}` },
      { side: "D", category: "cross_exam", slot, value: 7, comment: `D cross ${slot}` },
      { side: "D", category: "direct_exam", slot, value: 8, comment: `D direct ${slot}` },
      { side: "D", category: "witness_direct", slot, value: 8, comment: `D witness direct ${slot}` },
      { side: "D", category: "witness_cross", slot, value: 7, comment: `D witness cross ${slot}` },
      { side: "P", category: "cross_exam", slot, value: 7, comment: `P cross ${slot}` }
    );
  }
  return scores;
}

function ballotContent(offset = 0) {
  return {
    judgeName: "Ignored authenticated Judge name",
    scores: completeScores(offset),
    awardNominations: [
      { studentName: "P Attorney", category: "attorney" as const, side: "P" as const, rank: 1 },
      { studentName: "D Witness", category: "witness" as const, side: "D" as const, rank: 1 },
    ],
    generalComments: "Run-scoped concurrency fixture",
  };
}

class FakeInvitationSender implements InvitationEmailSender {
  readonly messages: InvitationEmailMessage[] = [];

  async sendInvitation(message: InvitationEmailMessage) {
    this.messages.push(structuredClone(message));
    return {
      kind: "ACCEPTED" as const,
      providerName: "concurrency-fixture",
      providerMessageId: `accepted-${this.messages.length}`,
    };
  }
}

function assignmentHandlers(database: ApplicationPrismaClient, fixture: Fixture) {
  return createJudgeAssignmentManagementHandlers({
    database,
    authenticateRead: async () => ({ userId: fixture.adminUser, sessionId: `${fixture.scope}-session` }),
    authenticateMutation: async () => ({ userId: fixture.adminUser, sessionId: `${fixture.scope}-session` }),
    now: () => now,
  });
}

function judgeManagementHandlers(database: ApplicationPrismaClient, fixture: Fixture) {
  const getKeyring = () =>
    parseActivationEncryptionKeyring({
      activeKeyVersion: "concurrency-v1",
      encodedKeys: `concurrency-v1:${Buffer.alloc(32, 73).toString("base64")}`,
    });
  const credentials = createActivationCredentialLifecycleService({ database, getKeyring });
  const deliveryTracking = createInvitationDeliveryTrackingService({ database });
  const invitations = createInvitationSendingService({
    database,
    activationCredentials: credentials,
    deliveryTracking,
    emailSender: new FakeInvitationSender(),
    applicationOrigin: "https://trialtab.invalid",
  });
  return createAdminJudgeManagementHandlers({
    database,
    authenticateRead: async () => ({ userId: fixture.adminUser, sessionId: `${fixture.scope}-session` }),
    authenticateMutation: async () => ({ userId: fixture.adminUser, sessionId: `${fixture.scope}-session` }),
    getInvitations: () => invitations,
    credentials,
    now: () => now,
  });
}

function diagnostics(testContext: TestContext, values: readonly TransactionDiagnostic[]) {
  testContext.diagnostic(
    JSON.stringify(
      values.map(({
        label,
        attempts,
        isolationLevels,
        errorCodes,
        errorFamilies,
        events,
      }) => ({
        label,
        attempts,
        isolationLevels,
        errorCodes,
        errorFamilies,
        events,
      }))
    )
  );
}

async function assertApplicationTablesEmpty(database: ApplicationPrismaClient) {
  for (const table of appTables) {
    const rows = await database.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*)::bigint AS count FROM "${table}"`
    );
    assert.equal(rows[0]?.count, BigInt(0), `authorized table ${table} must be empty`);
  }
}

async function verifyBaseline(database: ApplicationPrismaClient, target: PostgresqlConcurrencyTarget) {
  await verifyPostgresqlConcurrencyTarget(database, target);
  const migrations = await database.$queryRaw<
    Array<{
      migration_name: string;
      checksum: string;
      finished_at: Date | null;
      rolled_back_at: Date | null;
    }>
  >`
    SELECT "migration_name", "checksum", "finished_at", "rolled_back_at"
    FROM "_prisma_migrations"
    ORDER BY "started_at" ASC
  `;
  const migrationsDirectory = join(
    process.cwd(),
    "prisma",
    "postgresql",
    "migrations"
  );
  const migrationDirectories = readdirSync(migrationsDirectory, {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort();
  assert.deepEqual(migrationDirectories, ["0001_complete_foundation"]);
  const migrationSql = readFileSync(
    join(migrationsDirectory, "0001_complete_foundation", "migration.sql")
  );
  const expectedChecksum = createHash("sha256")
    .update(migrationSql)
    .digest("hex");
  assert.equal(migrations.length, 1);
  assert.equal(migrations[0]?.migration_name, "0001_complete_foundation");
  assert.equal(migrations[0]?.checksum, expectedChecksum);
  assert.ok(migrations[0]?.finished_at);
  assert.equal(migrations[0]?.rolled_back_at, null);

  const tables = await database.$queryRaw<Array<{ table_name: string }>>`
    SELECT "tablename"::text AS "table_name"
    FROM "pg_catalog"."pg_tables"
    WHERE "schemaname" = 'public'
    ORDER BY "tablename" ASC
  `;
  assert.deepEqual(
    tables.map(({ table_name }) => table_name),
    [...appTables, "_prisma_migrations"].sort()
  );
  const catalog = await database.$queryRawUnsafe<
    PostgresqlConcurrencyCatalogCounts[]
  >(POSTGRESQL_CONCURRENCY_CATALOG_QUERY);
  assertPostgresqlConcurrencyCatalogCounts(catalog[0]);
}

async function seedFixture(database: ApplicationPrismaClient, fixture: Fixture) {
  assertOwnedFixtureIds(fixture.scope, scopedIds(fixture));
  await database.tournament.create({
    data: {
      id: fixture.tournament,
      name: `Concurrency ${fixture.scope}`,
      rounds: 4,
      format: "4v4",
      rankingFormulaVersion: "opponent_adjusted_v2",
    },
  });
  await database.user.createMany({
    data: [fixture.adminUser, ...fixture.judgeUsers].map((id) => ({ id })),
  });
  await database.userEmail.createMany({
    data: fixture.judgeUsers.map((userId, index) => ({
      id: fixture.judgeEmails[index],
      userId,
      displayEmail: `${fixture.scope}-judge-${index}@example.test`,
      normalizedEmail: `${fixture.scope}-judge-${index}@example.test`,
      verifiedAt: now,
      isPrimary: true,
    })),
  });
  await database.tournamentMembership.createMany({
    data: [
      {
        id: fixture.adminMembership,
        userId: fixture.adminUser,
        tournamentId: fixture.tournament,
        role: "ADMIN",
      },
      ...fixture.judgeUsers.map((userId, index) => ({
        id: fixture.judgeMemberships[index],
        userId,
        tournamentId: fixture.tournament,
        role: "JUDGE" as const,
      })),
    ],
  });
  await database.team.createMany({
    data: fixture.teams.map((id, index) => ({
      id,
      tournamentId: fixture.tournament,
      teamNumber: `${index + 1}`,
    })),
  });
  await database.pairing.createMany({
    data: [
      {
        id: fixture.pairings[0],
        tournamentId: fixture.tournament,
        roundNumber: 1,
        room: "R1-A",
        prosecutionId: fixture.teams[0],
        defenseId: fixture.teams[1],
      },
      {
        id: fixture.pairings[1],
        tournamentId: fixture.tournament,
        roundNumber: 1,
        room: "R1-B",
        prosecutionId: fixture.teams[2],
        defenseId: fixture.teams[3],
      },
      {
        id: fixture.pairings[2],
        tournamentId: fixture.tournament,
        roundNumber: 2,
        room: "R2-A",
        prosecutionId: fixture.teams[0],
        defenseId: fixture.teams[2],
      },
    ],
  });
  await database.judge.createMany({
    data: fixture.judges.map((id, index) => ({
      id,
      tournamentId: fixture.tournament,
      name: `Concurrency Judge ${index + 1}`,
      accessCode: `${fixture.scope}-access-${index}`,
    })),
  });
  await database.tournamentIdentity.createMany({
    data: fixture.identities.map((id, index) => ({
      id,
      tournamentId: fixture.tournament,
      type: "JUDGE" as const,
      claimedByUserId: fixture.judgeUsers[index],
      judgeId: fixture.judges[index],
      claimedAt: now,
    })),
  });
}

async function cleanupFixture(
  database: ApplicationPrismaClient,
  target: PostgresqlConcurrencyTarget,
  fixture: Fixture
) {
  await verifyPostgresqlConcurrencyTarget(database, target);
  assertOwnedFixtureIds(fixture.scope, scopedIds(fixture));

  const pairingIds = (
    await database.pairing.findMany({
      where: { tournamentId: fixture.tournament },
      select: { id: true },
    })
  ).map(({ id }) => id);
  assert.deepEqual(new Set(pairingIds), new Set(fixture.pairings));
  const ballotIds = (
    await database.ballot.findMany({
      where: { pairingId: { in: pairingIds } },
      select: { id: true },
    })
  ).map(({ id }) => id);
  const identityIds = (
    await database.tournamentIdentity.findMany({
      where: { tournamentId: fixture.tournament },
      select: { id: true },
    })
  ).map(({ id }) => id);
  const credentialIds = identityIds.length
    ? (
        await database.activationCredential.findMany({
          where: { tournamentIdentityId: { in: identityIds } },
          select: { id: true },
        })
      ).map(({ id }) => id)
    : [];
  const attemptIds = credentialIds.length
    ? (
        await database.invitationDeliveryAttempt.findMany({
          where: { activationCredentialId: { in: credentialIds } },
          select: { id: true },
        })
      ).map(({ id }) => id)
    : [];
  const assignmentIds = (
    await database.judgeAssignment.findMany({
      where: { pairingId: { in: pairingIds } },
      select: { id: true },
    })
  ).map(({ id }) => id);
  const membershipIds = (
    await database.tournamentMembership.findMany({
      where: { tournamentId: fixture.tournament },
      select: { id: true },
    })
  ).map(({ id }) => id);
  const judgeIds = (
    await database.judge.findMany({
      where: { tournamentId: fixture.tournament },
      select: { id: true },
    })
  ).map(({ id }) => id);
  const teamIds = (
    await database.team.findMany({
      where: { tournamentId: fixture.tournament },
      select: { id: true },
    })
  ).map(({ id }) => id);

  if (attemptIds.length) {
    await database.invitationDeliveryProviderEvent.deleteMany({
      where: { invitationDeliveryAttemptId: { in: attemptIds } },
    });
    await database.invitationDeliveryAttempt.deleteMany({ where: { id: { in: attemptIds } } });
  }
  if (credentialIds.length) {
    await database.activationCredential.deleteMany({ where: { id: { in: credentialIds } } });
  }
  if (ballotIds.length) {
    await database.ballotRevision.deleteMany({ where: { ballotId: { in: ballotIds } } });
    await database.score.deleteMany({ where: { ballotId: { in: ballotIds } } });
    await database.awardNomination.deleteMany({ where: { ballotId: { in: ballotIds } } });
    await database.ballot.deleteMany({ where: { id: { in: ballotIds } } });
  }
  if (assignmentIds.length) {
    await database.judgeAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
  }
  if (identityIds.length) {
    await database.tournamentIdentity.deleteMany({ where: { id: { in: identityIds } } });
  }
  if (membershipIds.length) {
    await database.tournamentMembership.deleteMany({ where: { id: { in: membershipIds } } });
  }
  await database.userEmail.deleteMany({ where: { id: { in: [...fixture.judgeEmails] } } });
  if (judgeIds.length) await database.judge.deleteMany({ where: { id: { in: judgeIds } } });
  await database.pairing.deleteMany({ where: { id: { in: pairingIds } } });
  if (teamIds.length) await database.team.deleteMany({ where: { id: { in: teamIds } } });
  await database.user.deleteMany({ where: { id: { in: [fixture.adminUser, ...fixture.judgeUsers] } } });
  await database.tournament.delete({ where: { id: fixture.tournament } });

  assert.equal(await database.tournament.count({ where: { id: fixture.tournament } }), 0);
  await assertApplicationTablesEmpty(database);
}

async function seedAssignment(
  database: ApplicationPrismaClient,
  fixture: Fixture,
  options: {
    index?: number;
    judgeIndex?: number;
    pairingIndex?: number;
    position?: "PRESIDING" | "SCORING";
    status?: string;
  } = {}
) {
  const index = options.index ?? 0;
  return database.judgeAssignment.create({
    data: {
      id: fixture.assignments[index],
      judgeId: fixture.judges[options.judgeIndex ?? index],
      pairingId: fixture.pairings[options.pairingIndex ?? 0],
      position: options.position ?? "PRESIDING",
      status: options.status ?? "assigned",
    },
  });
}

async function raceDatabases(
  target: PostgresqlConcurrencyTarget,
  labels: readonly [string, string],
  options: Readonly<{
    synchronized: boolean;
    synchronizationPoint?: Parameters<typeof createTransactionBarrierDatabase>[0]["synchronizationPoint"];
  }>
) {
  const clients = [raceClient(target.runtimeUrl), raceClient(target.runtimeUrl)] as const;
  await connectPostgresqlConcurrencyParticipants(clients);
  const barrier = new DeterministicBarrier(
    options.synchronized ? 2 : 1,
    POSTGRESQL_CONCURRENCY_TIMING.barrierTimeoutMs
  );
  const raceDiagnostics = labels.map((label) => createTransactionDiagnostic(label));
  const databases = clients.map((database, index) =>
    createTransactionBarrierDatabase({
      database,
      barrier,
      label: labels[index],
      diagnostic: raceDiagnostics[index],
      ...(options.synchronizationPoint
        ? { synchronizationPoint: options.synchronizationPoint }
        : {}),
    })
  ) as [ApplicationPrismaClient, ApplicationPrismaClient];
  return {
    databases,
    diagnostics: raceDiagnostics,
    async disconnect() {
      barrier.cancel();
      await Promise.allSettled(clients.map((client) => client.$disconnect()));
    },
  };
}

function adminMutation(fixture: Fixture, action: "REVOKE_ACCESS" | "RESTORE_ACCESS", judgeIndex = 0) {
  return request({
    action,
    tournamentId: fixture.tournament,
    judgeId: fixture.judges[judgeIndex],
  });
}

async function assertBallotGraph(
  database: ApplicationPrismaClient,
  assignmentId: string,
  expected: { lifecycle: "DRAFT" | "SUBMITTED" | "REOPENED"; submitted: boolean; revisions: number }
) {
  const ballot = await database.ballot.findFirst({
    where: { judgeAssignmentId: assignmentId },
    include: { scores: true, awardNominations: true, revisions: { orderBy: { revisionNumber: "asc" } } },
  });
  assert.ok(ballot);
  assert.equal(ballot.lifecycleStatus, expected.lifecycle);
  assert.equal(ballot.submitted, expected.submitted);
  assert.equal(ballot.scores.length, 20);
  assert.equal(ballot.scores.filter(({ comment }) => Boolean(comment)).length, 20);
  assert.equal(ballot.awardNominations.length, 2);
  assert.equal(ballot.revisions.length, expected.revisions);
  assert.deepEqual(
    ballot.revisions.map(({ revisionNumber }) => revisionNumber),
    Array.from({ length: expected.revisions }, (_, index) => index + 1)
  );
  return ballot;
}

describe("authorized disposable PostgreSQL concurrency races", { skip: !enabled, concurrency: false }, () => {
  let target: PostgresqlConcurrencyTarget;
  let pooled: ApplicationPrismaClient;
  let direct: ApplicationPrismaClient;
  let preservedEvidenceScope: string | null = null;

  before(async () => {
    target = parsePostgresqlConcurrencyTarget(process.env);
    pooled = pooledClient(target.runtimeUrl);
    direct = directClient(target.directUrl);
    await verifyBaseline(pooled, target);
    await verifyBaseline(direct, target);
    await assertApplicationTablesEmpty(pooled);
  });

  after(async () => {
    await Promise.allSettled([pooled?.$disconnect(), direct?.$disconnect()]);
  });

  test("direct connection probe verifies the authorized target", async () => {
    await verifyBaseline(direct, target);
  });

  test("pooled connection probe verifies the authorized target", async () => {
    await verifyBaseline(pooled, target);
  });

  async function runScenario(
    testContext: TestContext,
    number: number,
    execute: (fixture: Fixture, synchronized: boolean) => Promise<void>
  ) {
    if (preservedEvidenceScope) {
      testContext.skip(`failure evidence retained for ${preservedEvidenceScope}`);
      return;
    }
    const contract = POSTGRESQL_CONCURRENCY_SCENARIOS.find(
      (scenario) => scenario.number === number
    );
    assert.ok(contract, `concurrency contract ${number} is missing`);
    testContext.diagnostic(
      JSON.stringify({
        number: contract.number,
        slug: contract.slug,
        synchronizationPoint: contract.synchronizationPoint,
        permittedOutcomes: contract.permittedOutcomes,
        forbiddenStates: contract.forbiddenStates,
        finalInvariants: contract.finalInvariants,
        retryExpectation: contract.retryExpectation,
        cleanupOwnership: contract.cleanupOwnership,
      })
    );
    for (const synchronized of [true, false]) {
      const mode = synchronized ? "barrier" : "uncoordinated";
      testContext.diagnostic(JSON.stringify({ number, mode }));
      const scope = createPostgresqlConcurrencyRunScope(
        `${contract.slug}-${mode}`
      );
      const fixture = fixtureIds(scope);
      await runEvidencePreservingScenario({
        scope,
        execute: async () => {
          await verifyBaseline(pooled, target);
          await assertApplicationTablesEmpty(pooled);
          await seedFixture(pooled, fixture);
          await execute(fixture, synchronized);
        },
        cleanup: () => cleanupFixture(pooled, target, fixture),
        onPreserved(value) {
          preservedEvidenceScope = value;
        },
      });
    }
  }

  test("race 1: competing Judges for one pairing position", { timeout: 60_000 }, async (t) =>
    runScenario(t, 1, async (fixture, synchronized) => {
      const race = await raceDatabases(target, ["position-a", "position-b"], {
        synchronized,
      });
      try {
        const handlers = race.databases.map((database) => assignmentHandlers(database, fixture));
        const responses = await Promise.all([
          handlers[0].createAssignment(
            request({ judgeId: fixture.judges[0], pairingId: fixture.pairings[0], position: "PRESIDING" })
          ),
          handlers[1].createAssignment(
            request({ judgeId: fixture.judges[1], pairingId: fixture.pairings[0], position: "PRESIDING" })
          ),
        ]);
        const responseOutcomes = await Promise.all(
          responses.map(async (response) => ({
            status: response.status,
            error:
              response.status >= 400
                ? ((await response.clone().json()) as { error?: unknown }).error
                : null,
          }))
        );
        responseOutcomes.forEach((outcome, index) => {
          recordTransactionHttpOutcome(race.diagnostics[index], outcome);
        });
        t.diagnostic(JSON.stringify({ responseOutcomes }));
        diagnostics(t, race.diagnostics);
        assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
        assert.equal(
          await pooled.judgeAssignment.count({
            where: { pairingId: fixture.pairings[0], position: "PRESIDING" },
          }),
          1
        );
        const rejected = responses.find(({ status }) => status === 409);
        assert.deepEqual(await responseBody(rejected!), { error: "ASSIGNMENT_CONFLICT" });
      } finally {
        await race.disconnect();
      }
    }));

  test("race 2: one Judge competing for two same-round pairings", { timeout: 60_000 }, async (t) =>
    runScenario(t, 2, async (fixture, synchronized) => {
      const race = await raceDatabases(target, ["round-a", "round-b"], {
        synchronized,
      });
      try {
        const handlers = race.databases.map((database) => assignmentHandlers(database, fixture));
        const responses = await Promise.all([
          handlers[0].createAssignment(
            request({ judgeId: fixture.judges[0], pairingId: fixture.pairings[0], position: "PRESIDING" })
          ),
          handlers[1].createAssignment(
            request({ judgeId: fixture.judges[0], pairingId: fixture.pairings[1], position: "SCORING" })
          ),
        ]);
        assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
        assert.equal(
          await pooled.judgeAssignment.count({
            where: {
              judgeId: fixture.judges[0],
              pairing: { tournamentId: fixture.tournament, roundNumber: 1 },
            },
          }),
          1
        );
        diagnostics(t, race.diagnostics);
      } finally {
        await race.disconnect();
      }
    }));

  test("race 3: assignment removal versus first Draft creation", { timeout: 60_000 }, async (t) =>
    runScenario(t, 3, async (fixture, synchronized) => {
      await seedAssignment(pooled, fixture);
      const race = await raceDatabases(target, ["remove", "draft"], {
        synchronized,
      });
      try {
        const removal = assignmentHandlers(race.databases[0], fixture).deleteAssignment(
          request({ assignmentId: fixture.assignments[0] })
        );
        const draft = createBallotLifecycleService({ database: race.databases[1] }).createJudgeDraft({
          userId: fixture.judgeUsers[0],
          pairingId: fixture.pairings[0],
          ...ballotContent(),
        });
        await Promise.allSettled([removal, draft]);
        const assignment = await pooled.judgeAssignment.findUnique({
          where: { id: fixture.assignments[0] },
          select: { id: true },
        });
        const ballots = await pooled.ballot.findMany({
          where: { pairingId: fixture.pairings[0] },
          select: { judgeAssignmentId: true },
        });
        if (assignment) {
          assert.deepEqual(ballots.map(({ judgeAssignmentId }) => judgeAssignmentId), [assignment.id]);
          await assertBallotGraph(pooled, assignment.id, {
            lifecycle: "DRAFT",
            submitted: false,
            revisions: 1,
          });
        } else {
          assert.equal(ballots.length, 0);
        }
        diagnostics(t, race.diagnostics);
      } finally {
        await race.disconnect();
      }
    }));

  test("race 4: reactivation versus position creation", { timeout: 60_000 }, async (t) =>
    runScenario(t, 4, async (fixture, synchronized) => {
      await seedAssignment(pooled, fixture, { status: "membership_revoked" });
      const race = await raceDatabases(target, ["reactivate", "create"], {
        synchronized,
      });
      try {
        const first = assignmentHandlers(race.databases[0], fixture).reactivateAssignment(
          request({ assignmentId: fixture.assignments[0] })
        );
        const second = assignmentHandlers(race.databases[1], fixture).createAssignment(
          request({ judgeId: fixture.judges[1], pairingId: fixture.pairings[0], position: "PRESIDING" })
        );
        const responses = await Promise.all([first, second]);
        const statuses = responses.map(({ status }) => status);
        assert.equal(statuses.filter((status) => status === 409).length, 1);
        assert.equal(statuses.filter((status) => status === 200 || status === 201).length, 1);
        const authoritative = await pooled.judgeAssignment.findMany({
          where: {
            pairingId: fixture.pairings[0],
            position: "PRESIDING",
            status: { in: ["assigned", "submitted"] },
          },
        });
        assert.equal(authoritative.length, 1);
        diagnostics(t, race.diagnostics);
      } finally {
        await race.disconnect();
      }
    }));

  test("race 5: reactivation versus access revocation", { timeout: 60_000 }, async (t) =>
    runScenario(t, 5, async (fixture, synchronized) => {
      await seedAssignment(pooled, fixture, { status: "membership_revoked" });
      const race = await raceDatabases(target, ["reactivate", "revoke"], {
        synchronized,
      });
      try {
        const responses = await Promise.all([
          assignmentHandlers(race.databases[0], fixture).reactivateAssignment(
            request({ assignmentId: fixture.assignments[0] })
          ),
          judgeManagementHandlers(race.databases[1], fixture).mutateJudge(
            adminMutation(fixture, "REVOKE_ACCESS")
          ),
        ]);
        assert.ok(responses.every(({ status }) => [200, 409].includes(status)));
        const membership = await pooled.tournamentMembership.findUnique({
          where: { userId_tournamentId: { userId: fixture.judgeUsers[0], tournamentId: fixture.tournament } },
        });
        const assignment = await pooled.judgeAssignment.findUniqueOrThrow({
          where: { id: fixture.assignments[0] },
        });
        if (!membership) assert.equal(assignment.status, "membership_revoked");
        diagnostics(t, race.diagnostics);
      } finally {
        await race.disconnect();
      }
    }));

  test("race 6: concurrent revoke/restore and competing restores", { timeout: 90_000 }, async (t) =>
    runScenario(t, 6, async (fixture, synchronized) => {
      await seedAssignment(pooled, fixture);
      const firstRace = await raceDatabases(target, ["revoke", "restore"], {
        synchronized,
        synchronizationPoint: {
          kind: "delegate-operation",
          delegate: "judge",
          operation: "findUnique",
          phase: "after",
        },
      });
      try {
        const firstResponses = await Promise.all([
          judgeManagementHandlers(firstRace.databases[0], fixture).mutateJudge(
            adminMutation(fixture, "REVOKE_ACCESS")
          ),
          judgeManagementHandlers(firstRace.databases[1], fixture).mutateJudge(
            adminMutation(fixture, "RESTORE_ACCESS")
          ),
        ]);
        assert.deepEqual(firstResponses.map(({ status }) => status).sort(), [200, 409]);
        assert.equal(
          await pooled.tournamentMembership.count({
            where: { userId: fixture.judgeUsers[0], tournamentId: fixture.tournament },
          }),
          0
        );
      } finally {
        diagnostics(t, firstRace.diagnostics);
        await firstRace.disconnect();
      }

      const restoreRace = await raceDatabases(target, ["restore-a", "restore-b"], {
        synchronized,
      });
      try {
        const responses = await Promise.all([
          judgeManagementHandlers(restoreRace.databases[0], fixture).mutateJudge(
            adminMutation(fixture, "RESTORE_ACCESS")
          ),
          judgeManagementHandlers(restoreRace.databases[1], fixture).mutateJudge(
            adminMutation(fixture, "RESTORE_ACCESS")
          ),
        ]);
        assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
        assert.equal(
          await pooled.tournamentMembership.count({
            where: { userId: fixture.judgeUsers[0], tournamentId: fixture.tournament, role: "JUDGE" },
          }),
          1
        );
        assert.equal(
          (await pooled.judgeAssignment.findUniqueOrThrow({ where: { id: fixture.assignments[0] } })).status,
          "membership_revoked"
        );
        diagnostics(t, restoreRace.diagnostics);
      } finally {
        await restoreRace.disconnect();
      }
    }));

  test("race 7: same-email and different-email invitation races", { timeout: 90_000 }, async (t) =>
    runScenario(t, 7, async (fixture, synchronized) => {
      const sameEmail = `${fixture.scope}-same@example.test`;
      const sameRace = await raceDatabases(target, ["same-email-a", "same-email-b"], {
        synchronized,
      });
      try {
        const handlers = sameRace.databases.map((database) => judgeManagementHandlers(database, fixture));
        const responses = await Promise.all([
          handlers[0].inviteJudge(
            request({ tournamentId: fixture.tournament, name: "Same Email A", email: sameEmail })
          ),
          handlers[1].inviteJudge(
            request({ tournamentId: fixture.tournament, name: "Same Email B", email: sameEmail.toUpperCase() })
          ),
        ]);
        diagnostics(t, sameRace.diagnostics);
        assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
        const matching = await pooled.tournamentIdentity.findMany({
          where: { tournamentId: fixture.tournament, contactEmail: { not: null } },
          include: { activationCredentials: { where: { status: "ACTIVE" } } },
        });
        const sameAuthorities = matching.filter(
          ({ contactEmail }) => contactEmail?.toLowerCase() === sameEmail
        );
        assert.equal(sameAuthorities.length, 1);
        assert.equal(sameAuthorities[0]?.activationCredentials.length, 1);
      } finally {
        await sameRace.disconnect();
      }

      const differentRace = await raceDatabases(target, ["different-email-a", "different-email-b"], {
        synchronized,
      });
      try {
        const handlers = differentRace.databases.map((database) => judgeManagementHandlers(database, fixture));
        const responses = await Promise.all([
          handlers[0].inviteJudge(
            request({
              tournamentId: fixture.tournament,
              name: "Different Email A",
              email: `${fixture.scope}-diff-a@example.test`,
            })
          ),
          handlers[1].inviteJudge(
            request({
              tournamentId: fixture.tournament,
              name: "Different Email B",
              email: `${fixture.scope}-diff-b@example.test`,
            })
          ),
        ]);
        diagnostics(t, differentRace.diagnostics);
        const differentEmailOutcomes = await Promise.all(
          responses.map(async (response) => {
            const status = response.status;
            const body =
              status >= 400
                ? ((await response.clone().json()) as { error?: unknown })
                : null;
            return {
              status,
              error: typeof body?.error === "string" ? body.error : null,
            };
          })
        );
        t.diagnostic(JSON.stringify({ differentEmailOutcomes }));
        assert.ok(responses.every(({ status }) => status === 201 || status === 409));
        const rejectedCount = responses.filter(({ status }) => status === 409).length;
        if (rejectedCount > 0) {
          assert.ok(
            differentRace.diagnostics.some(({ errorCodes }) =>
              errorCodes.some((code) => code === "P2034" || code === "40001")
            ),
            "different-email rejection must have a real serialization code"
          );
        }
        const committed = responses.filter(({ status }) => status === 201).length;
        const differentAuthorities = await pooled.tournamentIdentity.count({
          where: {
            tournamentId: fixture.tournament,
            contactEmail: {
              in: [
                `${fixture.scope}-diff-a@example.test`,
                `${fixture.scope}-diff-b@example.test`,
              ],
            },
          },
        });
        assert.equal(differentAuthorities, committed);
      } finally {
        await differentRace.disconnect();
      }
    }));

  test("race 8: reopen versus access revocation", { timeout: 90_000 }, async (t) =>
    runScenario(t, 8, async (fixture, synchronized) => {
      await seedAssignment(pooled, fixture);
      const setupLifecycle = createBallotLifecycleService({ database: pooled });
      const draft = await setupLifecycle.createJudgeDraft({
        userId: fixture.judgeUsers[0],
        pairingId: fixture.pairings[0],
        ...ballotContent(),
      });
      await setupLifecycle.submitJudgeBallot({
        userId: fixture.judgeUsers[0],
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        ...ballotContent(),
      });

      const race = await raceDatabases(target, ["reopen", "revoke"], {
        synchronized,
      });
      try {
        const outcomes = await Promise.allSettled([
          createBallotLifecycleService({ database: race.databases[0] }).reopenSubmittedBallotAsAdmin({
            userId: fixture.adminUser,
            ballotId: draft.ballot.id,
            expectedRevisionNumber: 2,
            reason: "Concurrency race verification",
          }),
          judgeManagementHandlers(race.databases[1], fixture).mutateJudge(
            adminMutation(fixture, "REVOKE_ACCESS")
          ),
        ]);
        const revoke = outcomes[1];
        assert.equal(revoke.status, "fulfilled");
        if (revoke.status === "fulfilled") assert.equal(revoke.value.status, 200);
        assert.equal(
          await pooled.tournamentMembership.count({
            where: { userId: fixture.judgeUsers[0], tournamentId: fixture.tournament },
          }),
          0
        );
        const ballot = await pooled.ballot.findUniqueOrThrow({ where: { id: draft.ballot.id } });
        const assignment = await pooled.judgeAssignment.findUniqueOrThrow({
          where: { id: fixture.assignments[0] },
        });
        if (ballot.lifecycleStatus === "REOPENED") {
          assert.equal(ballot.submitted, false);
          assert.equal(assignment.status, "membership_revoked");
          await assertBallotGraph(pooled, fixture.assignments[0], {
            lifecycle: "REOPENED",
            submitted: false,
            revisions: 3,
          });
        } else {
          assert.equal(ballot.lifecycleStatus, "SUBMITTED");
          assert.equal(ballot.submitted, true);
          assert.equal(assignment.status, "submitted");
          await assertBallotGraph(pooled, fixture.assignments[0], {
            lifecycle: "SUBMITTED",
            submitted: true,
            revisions: 2,
          });
        }
      } finally {
        diagnostics(t, race.diagnostics);
        await race.disconnect();
      }
    }));

  test("race 9: submit versus access revocation", { timeout: 90_000 }, async (t) =>
    runScenario(t, 9, async (fixture, synchronized) => {
      await seedAssignment(pooled, fixture);
      const setupLifecycle = createBallotLifecycleService({ database: pooled });
      const draft = await setupLifecycle.createJudgeDraft({
        userId: fixture.judgeUsers[0],
        pairingId: fixture.pairings[0],
        ...ballotContent(),
      });
      const race = await raceDatabases(target, ["submit", "revoke"], {
        synchronized,
      });
      try {
        const outcomes = await Promise.allSettled([
          createBallotLifecycleService({ database: race.databases[0] }).submitJudgeBallot({
            userId: fixture.judgeUsers[0],
            ballotId: draft.ballot.id,
            expectedRevisionNumber: 1,
            ...ballotContent(1),
          }),
          judgeManagementHandlers(race.databases[1], fixture).mutateJudge(
            adminMutation(fixture, "REVOKE_ACCESS")
          ),
        ]);
        const revoke = outcomes[1];
        assert.equal(revoke.status, "fulfilled");
        if (revoke.status === "fulfilled") assert.equal(revoke.value.status, 200);
        assert.equal(
          await pooled.tournamentMembership.count({
            where: { userId: fixture.judgeUsers[0], tournamentId: fixture.tournament },
          }),
          0
        );
        const ballot = await pooled.ballot.findUniqueOrThrow({ where: { id: draft.ballot.id } });
        if (ballot.lifecycleStatus === "SUBMITTED") {
          await assertBallotGraph(pooled, fixture.assignments[0], {
            lifecycle: "SUBMITTED",
            submitted: true,
            revisions: 2,
          });
        } else {
          assert.equal(ballot.lifecycleStatus, "DRAFT");
          await assertBallotGraph(pooled, fixture.assignments[0], {
            lifecycle: "DRAFT",
            submitted: false,
            revisions: 1,
          });
          assert.equal(
            (await pooled.judgeAssignment.findUniqueOrThrow({ where: { id: fixture.assignments[0] } })).status,
            "membership_revoked"
          );
        }
      } finally {
        diagnostics(t, race.diagnostics);
        await race.disconnect();
      }
    }));

  test("race 10: unrelated operations, real retries, and rollback", { timeout: 120_000 }, async (t) =>
    runScenario(t, 10, async (fixture, synchronized) => {
      const race = await raceDatabases(target, ["assignment", "invitation"], {
        synchronized,
      });
      try {
        const responses = await Promise.all([
          assignmentHandlers(race.databases[0], fixture).createAssignment(
            request({ judgeId: fixture.judges[0], pairingId: fixture.pairings[0], position: "PRESIDING" })
          ),
          judgeManagementHandlers(race.databases[1], fixture).inviteJudge(
            request({
              tournamentId: fixture.tournament,
              name: "Independent Invitation",
              email: `${fixture.scope}-ind@example.test`,
            })
          ),
        ]);
        assert.deepEqual(responses.map(({ status }) => status), [201, 201]);
        assert.equal(
          await pooled.judgeAssignment.count({ where: { pairingId: fixture.pairings[0] } }),
          1
        );
        assert.equal(
          await pooled.tournamentIdentity.count({
            where: {
              tournamentId: fixture.tournament,
              contactEmail: `${fixture.scope}-ind@example.test`,
            },
          }),
          1
        );
        diagnostics(t, race.diagnostics);
      } finally {
        await race.disconnect();
      }

      const conflictWriter = pooledClient(target.runtimeUrl);
      const retryClient = pooledClient(target.runtimeUrl);
      try {
        let successfulAttempts = 0;
        const successfulDiagnostic = createTransactionDiagnostic("real-retry-success");
        const successfulDatabase = createTransactionBarrierDatabase({
          database: retryClient,
          barrier: new DeterministicBarrier(1, 15_000),
          label: "real-retry-success",
          diagnostic: successfulDiagnostic,
        });
        await runSerializableTransactionWithRetry(successfulDatabase, async (transaction) => {
          successfulAttempts += 1;
          await transaction.tournament.findUniqueOrThrow({
            where: { id: fixture.tournament },
            select: { name: true },
          });
          if (successfulAttempts === 1) {
            await conflictWriter.$transaction(
              async (writer) => {
                await writer.tournament.update({
                  where: { id: fixture.tournament },
                  data: { name: `conflict-${fixture.scope}` },
                });
              },
              { isolationLevel: "Serializable" }
            );
          }
          await transaction.team.create({
            data: {
              id: fixture.retryTeams[0],
              tournamentId: fixture.tournament,
              teamNumber: "retry-success",
            },
          });
          return transaction.tournament.update({
            where: { id: fixture.tournament },
            data: { name: `retry-success-${fixture.scope}` },
          });
        });
        assert.equal(successfulAttempts, 2);
        assert.equal(successfulDiagnostic.attempts, 2);
        assert.ok(
          successfulDiagnostic.errorCodes.some((code) => code === "P2034" || code === "40001")
        );
        assert.equal(await pooled.team.count({ where: { id: fixture.retryTeams[0] } }), 1);

        let exhaustedAttempts = 0;
        const exhaustedDiagnostic = createTransactionDiagnostic("real-retry-exhausted");
        const exhaustedDatabase = createTransactionBarrierDatabase({
          database: retryClient,
          barrier: new DeterministicBarrier(1, 15_000),
          label: "real-retry-exhausted",
          diagnostic: exhaustedDiagnostic,
        });
        await assert.rejects(
          runSerializableTransactionWithRetry(exhaustedDatabase, async (transaction) => {
            exhaustedAttempts += 1;
            await transaction.tournament.findUniqueOrThrow({
              where: { id: fixture.tournament },
              select: { name: true },
            });
            await conflictWriter.$transaction(
              async (writer) => {
                await writer.tournament.update({
                  where: { id: fixture.tournament },
                  data: { name: `exhaust-conflict-${exhaustedAttempts}-${fixture.scope}` },
                });
              },
              { isolationLevel: "Serializable" }
            );
            await transaction.team.create({
              data: {
                id: fixture.retryTeams[1],
                tournamentId: fixture.tournament,
                teamNumber: "retry-exhausted",
              },
            });
            return transaction.tournament.update({
              where: { id: fixture.tournament },
              data: { name: `must-rollback-${fixture.scope}` },
            });
          }),
          (error: unknown) => ["P2034", "40001"].includes(databaseErrorCode(error) ?? "")
        );
        assert.equal(exhaustedAttempts, 3);
        assert.equal(exhaustedDiagnostic.attempts, 3);
        assert.equal(await pooled.team.count({ where: { id: fixture.retryTeams[1] } }), 0);

        await assert.rejects(
          retryClient.$transaction(async (transaction) => {
            await transaction.team.create({
              data: {
                id: fixture.retryTeams[2],
                tournamentId: fixture.tournament,
                teamNumber: "rollback-probe",
              },
            });
            throw new Error("CONTROLLED_ROLLBACK_PROBE");
          }),
          /CONTROLLED_ROLLBACK_PROBE/u
        );
        assert.equal(await pooled.team.count({ where: { id: fixture.retryTeams[2] } }), 0);
        diagnostics(t, [successfulDiagnostic, exhaustedDiagnostic]);
      } finally {
        await Promise.allSettled([conflictWriter.$disconnect(), retryClient.$disconnect()]);
      }
    }));
});
