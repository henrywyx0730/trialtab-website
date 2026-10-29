import { parseNeonPocEnvironment } from "../../../experiments/neon-postgres/src/environment";
import {
  createApplicationPrismaClient,
  type ApplicationPrismaClient,
} from "../../../lib/database/application-prisma";
import type { BrowserTestFixtureIds, BrowserTestState } from "./seed";

const CONFIGURATION_ERROR = "Browser database configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export type BrowserTestDatabaseBackend = "sqlite" | "postgresql";

export type BrowserTestDatabaseConfiguration = Readonly<{
  backend: BrowserTestDatabaseBackend;
  applicationEnvironment: Readonly<Record<string, string>>;
  databaseIdentity: string;
}>;

export const applicationTables = [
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
    return {
      backend: "sqlite",
      applicationEnvironment: {
        DATABASE_URL: databaseUrl,
        TRIALTAB_DATABASE_BACKEND: "sqlite",
      },
      databaseIdentity: "sqlite-disposable",
    };
  }
  if (selected !== "postgresql") reject();

  let neon: ReturnType<typeof parseNeonPocEnvironment>;
  try {
    neon = parseNeonPocEnvironment(environment);
  } catch {
    reject();
  }
  if (environment.TRIALTAB_E2E_CONFIRM_REMOTE_WRITES !== neon.databaseName) {
    reject();
  }
  return {
    backend: "postgresql",
    applicationEnvironment: {
      TRIALTAB_DATABASE_BACKEND: "postgresql",
      TRIALTAB_POSTGRES_DATABASE_URL: neon.runtimeUrl,
    },
    databaseIdentity: neon.databaseName,
  };
}

export function sanitizeBrowserTestDatabaseState(input: {
  backend: BrowserTestDatabaseBackend;
  databaseIdentity: string;
  secretDatabaseUrl?: string;
}) {
  return {
    backend: input.backend,
    databaseIdentity: input.databaseIdentity,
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

  const current = await input.database.$queryRaw<
    Array<{ database_name: string }>
  >`SELECT current_database()::text AS database_name`;
  if (current[0]?.database_name !== input.configuration.databaseIdentity) {
    reject();
  }

  const migrations = await input.database.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(*)::bigint AS count
    FROM "_prisma_migrations"
    WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL
  `;
  if (migrations[0]?.count !== BigInt(1)) reject();

  for (const table of applicationTables) {
    const rows = await input.database.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*)::bigint AS count FROM "${table}"`
    );
    if (rows[0]?.count !== BigInt(0)) reject();
  }
}

export async function cleanupBrowserTestDatabase(input: {
  database: ApplicationPrismaClient;
  state: Readonly<{
    database: BrowserTestState["database"];
    fixtureIds: BrowserTestFixtureIds;
  }>;
}) {
  const { database, state } = input;
  const ballots = await database.ballot.findMany({
    where: { pairingId: { in: [...state.fixtureIds.pairings] } },
    select: { id: true },
  });
  const ballotIds = ballots.map(({ id }) => id);

  if (ballotIds.length > 0) {
    await database.ballotRevision.deleteMany({
      where: { ballotId: { in: ballotIds } },
    });
    await database.score.deleteMany({ where: { ballotId: { in: ballotIds } } });
    await database.awardNomination.deleteMany({
      where: { ballotId: { in: ballotIds } },
    });
    await database.ballot.deleteMany({ where: { id: { in: ballotIds } } });
  }

  await database.roundRoleAssignment.deleteMany({
    where: { pairingId: { in: [...state.fixtureIds.pairings] } },
  });
  await database.judgeConflict.deleteMany({
    where: { judgeId: { in: [...state.fixtureIds.judges] } },
  });
  await database.judgeAssignment.deleteMany({
    where: { pairingId: { in: [...state.fixtureIds.pairings] } },
  });
  await database.tournamentIdentity.deleteMany({
    where: { id: { in: [...state.fixtureIds.identities] } },
  });
  await database.tournamentMembership.deleteMany({
    where: {
      userId: { in: [...state.fixtureIds.users] },
      tournamentId: { in: [...state.fixtureIds.tournaments] },
    },
  });
  await database.session.deleteMany({
    where: { userId: { in: [...state.fixtureIds.users] } },
  });
  await database.userEmail.deleteMany({
    where: { id: { in: [...state.fixtureIds.userEmails] } },
  });
  await database.teamMember.deleteMany({
    where: { teamId: { in: [...state.fixtureIds.teams] } },
  });
  await database.userAccount.deleteMany({
    where: { tournamentId: { in: [...state.fixtureIds.tournaments] } },
  });
  await database.judge.deleteMany({
    where: { id: { in: [...state.fixtureIds.judges] } },
  });
  await database.pairing.deleteMany({
    where: { id: { in: [...state.fixtureIds.pairings] } },
  });
  await database.team.deleteMany({
    where: { id: { in: [...state.fixtureIds.teams] } },
  });
  await database.user.deleteMany({
    where: { id: { in: [...state.fixtureIds.users] } },
  });
  await database.tournament.deleteMany({
    where: { id: { in: [...state.fixtureIds.tournaments] } },
  });

  if (state.database.backend === "postgresql") {
    for (const table of applicationTables) {
      const rows = await database.$queryRawUnsafe<Array<{ count: bigint }>>(
        `SELECT COUNT(*)::bigint AS count FROM "${table}"`
      );
      if (rows[0]?.count !== BigInt(0)) {
        throw new Error("Browser fixture cleanup left residual records.");
      }
    }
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
