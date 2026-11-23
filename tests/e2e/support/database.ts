import { PrismaNeon } from "@prisma/adapter-neon";

import { PrismaClient as NativePostgresqlPrismaClient } from "../../../app/generated/prisma-postgresql/client";
import { resolveApplicationModeConfiguration } from "../../../lib/application-mode";
import {
  createApplicationPrismaClient,
  type ApplicationPrismaClient,
} from "../../../lib/database/application-prisma";
import {
  parsePostgresqlConcurrencyTarget,
  verifyPostgresqlConcurrencyTarget,
  type PostgresqlConcurrencyTarget,
} from "../../support/postgresql-concurrency-target";
import {
  POSTGRESQL_APPLICATION_TABLES,
  verifyPostgresqlTestBaseline,
} from "../../support/postgresql-test-baseline";
import {
  createBrowserTestFixtureIds,
  type BrowserTestFixtureIds,
  type BrowserTestState,
} from "./seed";

const CONFIGURATION_ERROR = "Browser database configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export type BrowserTestDatabaseBackend = "sqlite" | "postgresql";

export type BrowserTestDatabaseConfiguration = Readonly<{
  backend: BrowserTestDatabaseBackend;
  applicationEnvironment: Readonly<Record<string, string>>;
  databaseIdentity: string;
  postgresqlTarget?: PostgresqlConcurrencyTarget;
}>;

export const applicationTables = POSTGRESQL_APPLICATION_TABLES;

const betaOrigin = "http://127.0.0.1:3417";
const officialOrigin = "http://127.0.0.1:3418";

function reject(): never {
  throw new Error(CONFIGURATION_ERROR);
}

export function resolveBrowserTestDatabaseConfiguration(
  environment: Environment
): BrowserTestDatabaseConfiguration {
  const selected = environment.TRIALTAB_E2E_DATABASE_BACKEND?.trim();
  if (!selected || selected === "sqlite") {
    const databaseUrl = environment.DATABASE_URL?.trim();
    if (!databaseUrl?.startsWith("file:/") || /dev\.db|\.backup\.db/i.test(databaseUrl)) {
      reject();
    }
    const configuredMode = Boolean(
      environment.TRIALTAB_APPLICATION_MODE ||
        environment.TRIALTAB_DATA_PARTITION ||
        environment.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE ||
        environment.NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN ||
        environment.NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN
    );
    let modeEnvironment: Readonly<Record<string, string>>;
    if (configuredMode) {
      try {
        const mode = resolveApplicationModeConfiguration(environment);
        if (mode.deployed || mode.currentOrigin !== betaOrigin) reject();
        modeEnvironment = {
          TRIALTAB_APPLICATION_MODE: mode.mode,
          TRIALTAB_DATA_PARTITION: mode.dataPartition,
          NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: mode.mode,
          NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: mode.officialOrigin ?? "",
          NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: mode.betaOrigin ?? "",
          NUMT_PUBLIC_APP_ORIGIN: mode.currentOrigin,
        };
      } catch {
        reject();
      }
    } else {
      modeEnvironment = {
        TRIALTAB_APPLICATION_MODE: "beta",
        TRIALTAB_DATA_PARTITION: "beta",
        NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
        NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: officialOrigin,
        NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: betaOrigin,
        NUMT_PUBLIC_APP_ORIGIN: betaOrigin,
      };
    }
    return {
      backend: "sqlite",
      applicationEnvironment: {
        DATABASE_URL: databaseUrl,
        TRIALTAB_DATABASE_BACKEND: "sqlite",
        ...modeEnvironment,
      },
      databaseIdentity: "sqlite-disposable",
    };
  }
  if (selected !== "postgresql") reject();

  const forbiddenDeployment = [
    "VERCEL",
    "VERCEL_ENV",
    "TRIALTAB_DEPLOYMENT_TARGET",
  ].some((name) => environment[name] !== undefined);
  const expectedOrUnset = [
    ["TRIALTAB_APPLICATION_MODE", "beta"],
    ["TRIALTAB_DATA_PARTITION", "beta"],
    ["NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE", "beta"],
    ["NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN", officialOrigin],
    ["NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN", betaOrigin],
    ["NUMT_PUBLIC_APP_ORIGIN", betaOrigin],
  ] as const;
  if (
    forbiddenDeployment ||
    environment.NODE_ENV === "production" ||
    environment.DATABASE_URL?.trim() ||
    environment.TRIALTAB_POSTGRES_DATABASE_URL?.trim() ||
    expectedOrUnset.some(
      ([name, expected]) =>
        environment[name] !== undefined && environment[name] !== expected
    )
  ) {
    reject();
  }

  let target: PostgresqlConcurrencyTarget;
  try {
    target = parsePostgresqlConcurrencyTarget(environment);
  } catch {
    reject();
  }
  if (
    environment.TRIALTAB_E2E_CONFIRM_POSTGRES_WRITES?.trim() !==
    `BROWSER_E2E:${target.databaseName}@${target.branchId}`
  ) {
    reject();
  }
  return {
    backend: "postgresql",
    applicationEnvironment: {
      TRIALTAB_DATABASE_BACKEND: "postgresql",
      TRIALTAB_POSTGRES_DATABASE_URL: target.runtimeUrl,
      TRIALTAB_POSTGRES_EXPECTED_DATABASE: target.databaseName,
      TRIALTAB_POSTGRES_EXPECTED_HOST: target.directHost,
      TRIALTAB_POSTGRES_EXPECTED_ROLE: target.role,
      TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: target.branchId,
      TRIALTAB_APPLICATION_MODE: "beta",
      TRIALTAB_DATA_PARTITION: "beta",
      NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "beta",
      NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: officialOrigin,
      NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: betaOrigin,
      NUMT_PUBLIC_APP_ORIGIN: betaOrigin,
    },
    databaseIdentity: target.databaseName,
    postgresqlTarget: target,
  };
}

export function sanitizeBrowserTestDatabaseState(input: {
  backend: BrowserTestDatabaseBackend;
  databaseIdentity: string;
  branchId?: string;
  dataPartition?: "beta";
  role?: string;
  secretDatabaseUrl?: string;
}) {
  return {
    backend: input.backend,
    databaseIdentity: input.databaseIdentity,
    ...(input.branchId ? { branchId: input.branchId } : {}),
    ...(input.dataPartition ? { dataPartition: input.dataPartition } : {}),
    ...(input.role ? { role: input.role } : {}),
  } as const;
}

export function createBrowserTestDatabaseClient(
  configuration: BrowserTestDatabaseConfiguration
) {
  return createApplicationPrismaClient(configuration.applicationEnvironment);
}

export async function assertBrowserTestDatabaseReady(input: {
  configuration: BrowserTestDatabaseConfiguration;
  database: ApplicationPrismaClient;
}) {
  if (input.configuration.backend === "sqlite") return;
  if (!input.configuration.postgresqlTarget) reject();
  try {
    await verifyPostgresqlTestBaseline({
      database: input.database,
      target: input.configuration.postgresqlTarget,
      requireEmpty: true,
    });
    const direct = new NativePostgresqlPrismaClient({
      adapter: new PrismaNeon({
        connectionString: input.configuration.postgresqlTarget.directUrl,
      }),
    }) as unknown as ApplicationPrismaClient;
    try {
      await verifyPostgresqlTestBaseline({
        database: direct,
        target: input.configuration.postgresqlTarget,
        requireEmpty: true,
      });
    } finally {
      await direct.$disconnect();
    }
  } catch {
    reject();
  }
}

export async function cleanupBrowserTestDatabase(input: {
  configuration: BrowserTestDatabaseConfiguration;
  database: ApplicationPrismaClient;
  state: Readonly<{
    database: BrowserTestState["database"];
    fixtureId: string;
    fixtureIds: BrowserTestFixtureIds;
  }>;
}) {
  const { configuration, database, state } = input;
  const expectedIds = createBrowserTestFixtureIds(state.fixtureId);
  for (const key of Object.keys(expectedIds) as Array<keyof BrowserTestFixtureIds>) {
    if (
      key !== "sessions" &&
      JSON.stringify(state.fixtureIds[key]) !== JSON.stringify(expectedIds[key])
    ) {
      throw new Error("Browser fixture cleanup rejected an unowned cleanup scope.");
    }
  }
  if (
    state.database.backend !== configuration.backend ||
    state.database.databaseIdentity !== configuration.databaseIdentity
  ) {
    throw new Error("Browser fixture cleanup rejected a database mismatch.");
  }
  if (configuration.backend === "postgresql") {
    if (!configuration.postgresqlTarget) reject();
    await verifyPostgresqlConcurrencyTarget(
      database,
      configuration.postgresqlTarget
    );
  }

  const cleanupInTransaction = async (transaction: unknown) => {
    const database = transaction as ApplicationPrismaClient;
    if (configuration.backend === "postgresql") {
      if (!configuration.postgresqlTarget) reject();
      await verifyPostgresqlTestBaseline({
        database,
        target: configuration.postgresqlTarget,
        requireEmpty: false,
      });
    }

  const [tournamentRows, teamRows, pairingRows, judgeRows, fixedUserRows] =
    await Promise.all([
      database.tournament.findMany({
        where: { id: { in: [...state.fixtureIds.tournaments] } },
        select: { id: true },
      }),
      // Teams and pairings created through the UI inside a fixture-owned
      // Tournament are owned by the fixture too.
      database.team.findMany({
        where: {
          OR: [
            { id: { in: [...state.fixtureIds.teams] } },
            { tournamentId: { in: [...state.fixtureIds.tournaments] } },
          ],
        },
        select: { id: true },
      }),
      database.pairing.findMany({
        where: {
          OR: [
            { id: { in: [...state.fixtureIds.pairings] } },
            { tournamentId: { in: [...state.fixtureIds.tournaments] } },
          ],
        },
        select: { id: true },
      }),
      database.judge.findMany({
        where: { id: { in: [...state.fixtureIds.judges] } },
        select: { id: true },
      }),
      database.user.findMany({
        where: { id: { in: [...state.fixtureIds.users] } },
        select: { id: true },
      }),
    ]);
  const ownedPairingIds = pairingRows.map(({ id }) => id);
  const ownedTeamIds = teamRows.map(({ id }) => id);
  const identityOwners = await database.tournamentIdentity.findMany({
    where: { id: { in: [...state.fixtureIds.identities] } },
    select: { id: true, claimedByUserId: true },
  });
  const bootstrapGrants = await database.adminBootstrapGrant.findMany({
    where: { id: { in: [...state.fixtureIds.bootstrapGrants] } },
    select: { id: true, resultingUserId: true, tournamentId: true },
  });
  if (
    bootstrapGrants.some(
      (grant) => !state.fixtureIds.tournaments.includes(grant.tournamentId)
    )
  ) {
    throw new Error("Browser fixture cleanup rejected an unowned bootstrap grant.");
  }
  const ownedUserIds = [
    ...new Set([
      ...fixedUserRows.map(({ id }) => id),
      ...identityOwners.flatMap(({ claimedByUserId }) =>
        claimedByUserId ? [claimedByUserId] : []
      ),
      ...bootstrapGrants.flatMap(({ resultingUserId }) =>
        resultingUserId ? [resultingUserId] : []
      ),
    ]),
  ];

  const emailRows = await database.userEmail.findMany({
    where: {
      OR: [
        { id: { in: [...state.fixtureIds.userEmails] } },
        { userId: { in: ownedUserIds } },
      ],
    },
    select: { id: true, normalizedEmail: true, userId: true },
  });
  if (emailRows.some(({ userId }) => !ownedUserIds.includes(userId))) {
    throw new Error("Browser fixture cleanup rejected an unowned email.");
  }
  const ownedUserEmailIds = emailRows.map(({ id }) => id);
  const normalizedEmails = [
    ...emailRows.map(({ normalizedEmail }) => normalizedEmail),
    `${state.fixtureId}@example.test`,
  ];
  const ids = <T extends { id: string }>(rows: readonly T[]) =>
    [...new Set(rows.map(({ id }) => id))];
  const credentials = await database.activationCredential.findMany({
    where: { tournamentIdentityId: { in: [...state.fixtureIds.identities] } },
    select: { id: true },
  });
  const credentialIds = ids(credentials);
  const deliveryAttempts = credentialIds.length
    ? await database.invitationDeliveryAttempt.findMany({
        where: { activationCredentialId: { in: credentialIds } },
        select: { id: true },
      })
    : [];
  const deliveryAttemptIds = ids(deliveryAttempts);
  const providerEvents = deliveryAttemptIds.length
    ? await database.invitationDeliveryProviderEvent.findMany({
        where: { invitationDeliveryAttemptId: { in: deliveryAttemptIds } },
        select: { id: true },
      })
    : [];
  const providerEventIds = ids(providerEvents);
  const ballots = await database.ballot.findMany({
    where: { pairingId: { in: ownedPairingIds } },
    select: { id: true },
  });
  const ballotIds = ids(ballots);
  const [revisions, scores, nominations] = ballotIds.length
    ? await Promise.all([
        database.ballotRevision.findMany({
          where: { ballotId: { in: ballotIds } },
          select: { id: true },
        }),
        database.score.findMany({
          where: { ballotId: { in: ballotIds } },
          select: { id: true },
        }),
        database.awardNomination.findMany({
          where: { ballotId: { in: ballotIds } },
          select: { id: true },
        }),
      ])
    : [[], [], []];
  const authenticationChallenges = await database.authenticationChallenge.findMany({
    where: {
      OR: [
        { userId: { in: ownedUserIds } },
        ...(normalizedEmails.length > 0
          ? [{ normalizedEmail: { in: normalizedEmails } }]
          : []),
      ],
    },
    select: { id: true },
  });
  const roundRoles = await database.roundRoleAssignment.findMany({
    where: { pairingId: { in: ownedPairingIds } },
    select: { id: true },
  });
  const judgeConflicts = await database.judgeConflict.findMany({
    where: { judgeId: { in: [...state.fixtureIds.judges] } },
    select: { id: true },
  });
  const assignments = await database.judgeAssignment.findMany({
    where: { pairingId: { in: ownedPairingIds } },
    select: { id: true },
  });
  const memberships = await database.tournamentMembership.findMany({
    where: {
      userId: { in: ownedUserIds },
      tournamentId: { in: [...state.fixtureIds.tournaments] },
    },
    select: { id: true },
  });
  const sessions = await database.session.findMany({
    where: { userId: { in: ownedUserIds } },
    select: { id: true },
  });
  const teamMembers = await database.teamMember.findMany({
    where: { teamId: { in: ownedTeamIds } },
    select: { id: true },
  });
  const userAccounts = await database.userAccount.findMany({
    where: { tournamentId: { in: [...state.fixtureIds.tournaments] } },
    select: { id: true },
  });
  const owned = {
    tournaments: ids(tournamentRows),
    users: ownedUserIds,
    sessions: ids(sessions),
    userEmails: ownedUserEmailIds,
    authenticationChallenges: ids(authenticationChallenges),
    bootstrapGrants: ids(bootstrapGrants),
    memberships: ids(memberships),
    identities: ids(identityOwners),
    credentials: credentialIds,
    deliveryAttempts: deliveryAttemptIds,
    providerEvents: providerEventIds,
    teams: ids(teamRows),
    pairings: ids(pairingRows),
    ballots: ballotIds,
    revisions: ids(revisions),
    scores: ids(scores),
    judges: ids(judgeRows),
    judgeConflicts: ids(judgeConflicts),
    teamMembers: ids(teamMembers),
    roundRoles: ids(roundRoles),
    assignments: ids(assignments),
    nominations: ids(nominations),
    userAccounts: ids(userAccounts),
  };

  if (configuration.backend === "postgresql") {
    const actualCounts = await Promise.all([
      database.tournament.count(), database.user.count(), database.session.count(),
      database.userEmail.count(), database.authenticationChallenge.count(),
      database.adminBootstrapGrant.count(), database.tournamentMembership.count(),
      database.tournamentIdentity.count(), database.activationCredential.count(),
      database.invitationDeliveryAttempt.count(),
      database.invitationDeliveryProviderEvent.count(), database.team.count(),
      database.pairing.count(), database.ballot.count(), database.ballotRevision.count(),
      database.score.count(), database.judge.count(), database.judgeConflict.count(),
      database.teamMember.count(), database.roundRoleAssignment.count(),
      database.judgeAssignment.count(), database.awardNomination.count(),
      database.userAccount.count(),
    ]);
    const ownedCounts = Object.values(owned).map((values) => values.length);
    if (JSON.stringify(actualCounts) !== JSON.stringify(ownedCounts)) {
      throw new Error("Browser fixture cleanup found application data outside its ownership graph.");
    }
  }

  async function deleteExact(
    label: string,
    expected: readonly string[],
    operation: () => Promise<{ count: number }>
  ) {
    if (new Set(expected).size !== expected.length) {
      throw new Error(`Browser fixture cleanup found duplicate ${label} IDs.`);
    }
    if (expected.length === 0) return;
    const result = await operation();
    if (result.count !== expected.length) {
      throw new Error(`Browser fixture cleanup found an unexpected ${label} deletion count.`);
    }
  }

  await deleteExact("provider event", owned.providerEvents, () =>
    database.invitationDeliveryProviderEvent.deleteMany({ where: { id: { in: owned.providerEvents } } })
  );
  await deleteExact("delivery attempt", owned.deliveryAttempts, () =>
    database.invitationDeliveryAttempt.deleteMany({ where: { id: { in: owned.deliveryAttempts } } })
  );
  await deleteExact("activation credential", owned.credentials, () =>
    database.activationCredential.deleteMany({ where: { id: { in: owned.credentials } } })
  );
  await deleteExact("authentication challenge", owned.authenticationChallenges, () =>
    database.authenticationChallenge.deleteMany({ where: { id: { in: owned.authenticationChallenges } } })
  );
  await deleteExact("Ballot revision", owned.revisions, () =>
    database.ballotRevision.deleteMany({ where: { id: { in: owned.revisions } } })
  );
  await deleteExact("Score", owned.scores, () =>
    database.score.deleteMany({ where: { id: { in: owned.scores } } })
  );
  await deleteExact("award nomination", owned.nominations, () =>
    database.awardNomination.deleteMany({ where: { id: { in: owned.nominations } } })
  );
  await deleteExact("Ballot", owned.ballots, () =>
    database.ballot.deleteMany({ where: { id: { in: owned.ballots } } })
  );
  await deleteExact("round role", owned.roundRoles, () =>
    database.roundRoleAssignment.deleteMany({ where: { id: { in: owned.roundRoles } } })
  );
  await deleteExact("Judge conflict", owned.judgeConflicts, () =>
    database.judgeConflict.deleteMany({ where: { id: { in: owned.judgeConflicts } } })
  );
  await deleteExact("Judge assignment", owned.assignments, () =>
    database.judgeAssignment.deleteMany({ where: { id: { in: owned.assignments } } })
  );
  await deleteExact("Tournament identity", owned.identities, () =>
    database.tournamentIdentity.deleteMany({ where: { id: { in: owned.identities } } })
  );
  await deleteExact("membership", owned.memberships, () =>
    database.tournamentMembership.deleteMany({ where: { id: { in: owned.memberships } } })
  );
  await deleteExact("Session", owned.sessions, () =>
    database.session.deleteMany({ where: { id: { in: owned.sessions } } })
  );
  await deleteExact("User email", owned.userEmails, () =>
    database.userEmail.deleteMany({ where: { id: { in: owned.userEmails } } })
  );
  await deleteExact("bootstrap grant", owned.bootstrapGrants, () =>
    database.adminBootstrapGrant.deleteMany({ where: { id: { in: owned.bootstrapGrants } } })
  );
  await deleteExact("Team member", owned.teamMembers, () =>
    database.teamMember.deleteMany({ where: { id: { in: owned.teamMembers } } })
  );
  await deleteExact("User account", owned.userAccounts, () =>
    database.userAccount.deleteMany({ where: { id: { in: owned.userAccounts } } })
  );
  await deleteExact("Judge", owned.judges, () =>
    database.judge.deleteMany({ where: { id: { in: owned.judges } } })
  );
  await deleteExact("Pairing", owned.pairings, () =>
    database.pairing.deleteMany({ where: { id: { in: owned.pairings } } })
  );
  await deleteExact("Team", owned.teams, () =>
    database.team.deleteMany({ where: { id: { in: owned.teams } } })
  );
  // Optional password credentials of fixture-owned users (created only by password scenarios).
  // SQLite always carries the table; a PostgreSQL target may still be before 0005 without it.
  if (configuration.backend === "sqlite") {
    await database.userPassword.deleteMany({ where: { userId: { in: [...owned.users] } } });
  }
  await deleteExact("User", owned.users, () =>
    database.user.deleteMany({ where: { id: { in: owned.users } } })
  );
  await deleteExact("Tournament", owned.tournaments, () =>
    database.tournament.deleteMany({ where: { id: { in: owned.tournaments } } })
  );
  };

  await database.$transaction(
    async (transaction) => cleanupInTransaction(transaction),
    configuration.backend === "postgresql"
      ? { isolationLevel: "Serializable" }
      : undefined
  );
  if (configuration.backend === "postgresql" && configuration.postgresqlTarget) {
    await verifyPostgresqlTestBaseline({
      database,
      target: configuration.postgresqlTarget,
      requireEmpty: true,
    });
  }
}

export async function verifyBrowserTestDatabase(input: {
  database: ApplicationPrismaClient;
  state: BrowserTestState;
}) {
  const ballots = await input.database.ballot.findMany({
    where: { pairingId: input.state.pairing.id },
    include: {
      revisions: { orderBy: { revisionNumber: "asc" } },
      scores: true,
      awardNominations: true,
    },
  });
  if (ballots.length !== 2) {
    throw new Error("Browser verification expected two independently owned Ballots.");
  }

  const judgeA = ballots.find(
    (ballot) => ballot.judgeAssignmentId === input.state.assignments.judgeA
  );
  const judgeB = ballots.find(
    (ballot) => ballot.judgeAssignmentId === input.state.assignments.judgeB
  );
  if (!judgeA || !judgeB) {
    throw new Error("Browser verification could not prove Ballot ownership.");
  }
  if (
    judgeA.lifecycleStatus !== "SUBMITTED" ||
    !judgeA.submitted ||
    judgeA.prosecutionTotal !== 82 ||
    judgeA.defenseTotal !== 80 ||
    judgeB.lifecycleStatus !== "SUBMITTED" ||
    !judgeB.submitted ||
    judgeB.prosecutionTotal !== 80 ||
    judgeB.defenseTotal !== 80 ||
    judgeB.winnerTeamId !== null
  ) {
    throw new Error("Browser verification found inconsistent final scoring state.");
  }

  const histories = [
    {
      ballot: judgeA,
      actions: [
        "DRAFT_SAVED",
        "SUBMITTED",
        "REOPENED",
        "REOPENED_SAVED",
        "SUBMITTED",
      ],
    },
    { ballot: judgeB, actions: ["DRAFT_SAVED", "SUBMITTED"] },
  ] as const;
  for (const history of histories) {
    if (
      history.ballot.revisions.some(
        (revision, index) =>
          revision.revisionNumber !== index + 1 ||
          revision.action !== history.actions[index]
      ) ||
      history.ballot.revisions.length !== history.actions.length
    ) {
      throw new Error("Browser verification found inconsistent revision history.");
    }
    for (const revision of history.ballot.revisions) {
      const snapshot = JSON.parse(revision.snapshotJson) as {
        ballot?: unknown;
        scores?: unknown[];
        before?: { ballot?: unknown; scores?: unknown[] };
        after?: { ballot?: unknown; scores?: unknown[] };
      };
      const durableSnapshots =
        revision.action === "REOPENED"
          ? [snapshot.before, snapshot.after]
          : [snapshot];
      if (
        durableSnapshots.some(
          (durable) => !durable?.ballot || durable.scores?.length !== 20
        )
      ) {
        throw new Error("Browser verification found an incomplete revision snapshot.");
      }
    }
  }

  const sixBySix = await input.database.ballot.findUnique({
    where: {
      judgeAssignmentId_pairingId: {
        judgeAssignmentId: input.state.sixBySix.assignmentId,
        pairingId: input.state.sixBySix.pairing.id,
      },
    },
    include: {
      scores: true,
      awardNominations: true,
      revisions: { orderBy: { revisionNumber: "asc" } },
    },
  });
  if (
    !sixBySix ||
    sixBySix.lifecycleStatus !== "SUBMITTED" ||
    !sixBySix.submitted ||
    sixBySix.prosecutionTotal !== 112 ||
    sixBySix.defenseTotal !== 112 ||
    sixBySix.winnerTeamId !== null ||
    sixBySix.scores.length !== 28 ||
    sixBySix.awardNominations.length !== 1 ||
    sixBySix.awardNominations[0]?.studentName !== "Six Format Advocate" ||
    sixBySix.revisions.map(({ action }) => action).join(",") !==
      "DRAFT_SAVED,SUBMITTED"
  ) {
    throw new Error("Browser verification found inconsistent 6v6 Ballot state.");
  }
  for (const revision of sixBySix.revisions) {
    const snapshot = JSON.parse(revision.snapshotJson) as {
      ballot?: unknown;
      scores?: unknown[];
    };
    if (!snapshot.ballot || snapshot.scores?.length !== 28) {
      throw new Error("Browser verification found an incomplete 6v6 revision.");
    }
  }
}

export async function verifyAdminJudgesBrowserTestDatabase(input: {
  database: ApplicationPrismaClient;
  state: BrowserTestState;
}) {
  const assignment = await input.database.judgeAssignment.findFirst({
    where: {
      pairingId: input.state.unassignedPairing.id,
      judge: { name: input.state.users.judgeD.name },
    },
    include: {
      ballot: {
        include: {
          scores: true,
          revisions: { orderBy: { revisionNumber: "asc" } },
        },
      },
      judge: {
        include: {
          tournamentIdentity: { select: { claimedByUserId: true } },
        },
      },
    },
  });
  if (
    !assignment ||
    assignment.position !== "PRESIDING" ||
    assignment.status !== "membership_revoked" ||
    assignment.judge.tournamentIdentity?.claimedByUserId !==
      input.state.users.judgeD.id ||
    assignment.ballot?.lifecycleStatus !== "REOPENED" ||
    assignment.ballot.submitted ||
    assignment.ballot.scores.length !== 20 ||
    assignment.ballot.revisions.map(({ action }) => action).join(",") !==
      "DRAFT_SAVED,SUBMITTED,REOPENED"
  ) {
    throw new Error(
      `Judges browser verification found inconsistent lifecycle state: ${JSON.stringify({
        found: Boolean(assignment),
        position: assignment?.position ?? null,
        status: assignment?.status ?? null,
        ownerMatches:
          assignment?.judge.tournamentIdentity?.claimedByUserId ===
          input.state.users.judgeD.id,
        ballotStatus: assignment?.ballot?.lifecycleStatus ?? null,
        submitted: assignment?.ballot?.submitted ?? null,
        scoreCount: assignment?.ballot?.scores.length ?? null,
        revisions:
          assignment?.ballot?.revisions.map(({ action }) => action) ?? [],
      })}`
    );
  }
  const liveMembership = await input.database.tournamentRoleGrant.count({
    where: {
      role: "JUDGE",
      membership: {
        userId: input.state.users.judgeD.id,
        tournamentId: input.state.tournament.id,
      },
    },
  });
  if (liveMembership !== 0) {
    throw new Error("Judges browser verification found restored access after final revocation.");
  }
}

export async function verifyReadOnlyBrowserTestDatabase(input: {
  database: ApplicationPrismaClient;
  state: BrowserTestState;
}) {
  const [tournaments, teams, pairings, assignments, ballots] = await Promise.all([
    input.database.tournament.count({
      where: { id: { in: [...input.state.fixtureIds.tournaments] } },
    }),
    input.database.team.count({
      where: { id: { in: [...input.state.fixtureIds.teams] } },
    }),
    input.database.pairing.count({
      where: { id: { in: [...input.state.fixtureIds.pairings] } },
    }),
    input.database.judgeAssignment.count({
      where: { id: { in: [...input.state.fixtureIds.assignments] } },
    }),
    input.database.ballot.count({
      where: { pairingId: { in: [...input.state.fixtureIds.pairings] } },
    }),
  ]);

  if (
    tournaments !== input.state.fixtureIds.tournaments.length ||
    teams !== input.state.fixtureIds.teams.length ||
    pairings !== input.state.fixtureIds.pairings.length ||
    assignments !== input.state.fixtureIds.assignments.length ||
    ballots !== 0
  ) {
    throw new Error("Read-only browser verification detected fixture mutation.");
  }
}
