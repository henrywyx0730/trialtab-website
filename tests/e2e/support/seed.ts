import { randomBytes } from "node:crypto";

import type { ApplicationPrismaClient } from "../../../lib/database/application-prisma";
import {
  ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS,
  computeAdminBootstrapSelectorVerifier,
  generateAdminBootstrapSelector,
} from "../../../lib/identity/admin-bootstrap";
import {
  createSessionLifecycleService,
} from "../../../lib/identity/session-lifecycle";
import {
  computeSessionTokenVerifier,
  generateSessionToken,
} from "../../../lib/identity/session";
import { parseSessionSecurityConfiguration } from "../../../lib/identity/session-cookie";
import {
  normalizeJudgeAvailabilityRestriction,
  serializeJudgeAvailability,
} from "../../../lib/judges/judge-availability";

export type BrowserTestFixtureIds = Readonly<{
  tournaments: readonly string[];
  teams: readonly string[];
  pairings: readonly string[];
  judges: readonly string[];
  users: readonly string[];
  userEmails: readonly string[];
  memberships: readonly string[];
  identities: readonly string[];
  assignments: readonly string[];
  sessions: readonly string[];
  bootstrapGrants: readonly string[];
}>;

export type BrowserTestState = Readonly<{
  baseURL: string;
  cookieName: string;
  fixtureId: string;
  database: Readonly<{
    backend: "sqlite" | "postgresql";
    databaseIdentity: string;
    branchId?: string;
    dataPartition?: "beta";
    role?: string;
  }>;
  tournament: Readonly<{ id: string; name: string }>;
  pairing: Readonly<{ id: string }>;
  additionalPairing: Readonly<{ id: string }>;
  unassignedPairing: Readonly<{ id: string }>;
  assignments: Readonly<{
    judgeA: string;
    judgeAAdditional: string;
    judgeB: string;
  }>;
  teams: Readonly<{
    prosecution: Readonly<{ id: string; teamNumber: string }>;
    defense: Readonly<{ id: string; teamNumber: string }>;
  }>;
  sixBySix: Readonly<{
    tournament: Readonly<{ id: string; name: string }>;
    pairing: Readonly<{ id: string }>;
    assignmentId: string;
    teams: Readonly<{
      prosecution: Readonly<{ id: string; teamNumber: string }>;
      defense: Readonly<{ id: string; teamNumber: string }>;
    }>;
  }>;
  emptyTournament: Readonly<{ id: string; name: string }>;
  simulation: Readonly<{
    tournament: Readonly<{ id: string; name: string }>;
    judges: ReadonlyArray<Readonly<{ id: string; name: string; token: string }>>;
  }>;
  participants: Readonly<{
    tournament: Readonly<{ id: string; name: string }>;
    pairing: Readonly<{ id: string }>;
    unrelatedPairing: Readonly<{ id: string }>;
    teams: Readonly<{
      prosecution: Readonly<{ id: string; teamNumber: string }>;
      defense: Readonly<{ id: string; teamNumber: string }>;
    }>;
    presidingJudge: Readonly<{ name: string; token: string }>;
    scoringJudge: Readonly<{ name: string; token: string }>;
    adminToken: string;
  }>;
  availability: Readonly<{
    tournament: Readonly<{ id: string; name: string }>;
    restrictedJudgeName: string;
    controlJudgeName: string;
    // A dedicated ADMIN, so the shared ADMIN's tournament list is unchanged.
    adminToken: string;
  }>;
  bootstrap: Readonly<{
    tournament: Readonly<{ id: string; name: string }>;
    grantSelector: string;
    email: string;
  }>;
  foreign: Readonly<{
    tournament: Readonly<{ id: string }>;
    pairing: Readonly<{ id: string }>;
  }>;
  users: Readonly<{
    judgeA: Readonly<{
      id: string;
      name: string;
      token: string;
      signOutToken: string;
    }>;
    judgeB: Readonly<{ id: string; name: string; token: string }>;
    judgeC: Readonly<{ id: string; name: string; token: string }>;
    judgeD: Readonly<{ id: string; name: string; token: string }>;
    admin: Readonly<{
      id: string;
      token: string;
      signOutToken: string;
      ballotSignOutToken: string;
    }>;
  }>;
  invalidSessionToken: string;
  expiredSessionToken: string;
  fixtureIds: BrowserTestFixtureIds;
}>;

// The four-team simulation starts with no teams or pairings. Its Judges are
// separate accounts so other specs' membership and assignment views are
// unchanged.
const SIMULATION_JUDGE_KEYS = ["sim-1", "sim-2", "sim-3", "sim-4"] as const;
export const SIMULATION_JUDGE_NAMES = [
  "Simulation Judge One",
  "Simulation Judge Two",
  "Simulation Judge Three",
  "Simulation Judge Four",
] as const;

export function createBrowserTestFixtureIds(
  fixtureId: string
): BrowserTestFixtureIds {
  if (!/^e2e-[a-z0-9-]+$/u.test(fixtureId)) {
    throw new Error("E2E seed rejected an invalid fixture identifier.");
  }
  const id = (suffix: string) => `${fixtureId}-${suffix}`;
  const simulation = (prefix: string) =>
    SIMULATION_JUDGE_KEYS.map((key) => id(`${prefix}-${key}`));
  return {
    tournaments: [
      id("tournament"),
      id("tournament-6v6"),
      id("tournament-foreign"),
      id("tournament-empty"),
      id("tournament-bootstrap"),
      id("tournament-simulation"),
      id("tournament-availability"),
      id("tournament-participants"),
    ],
    teams: [
      id("team-101"),
      id("team-202"),
      id("team-301"),
      id("team-302"),
      id("team-401"),
      id("team-402"),
      id("team-availability-p"),
      id("team-availability-d"),
      id("team-participants-p"),
      id("team-participants-d"),
    ],
    pairings: [
      id("pairing-assigned"),
      id("pairing-assigned-additional"),
      id("pairing-unassigned"),
      id("pairing-6v6"),
      id("pairing-foreign"),
      id("pairing-availability-r2"),
      id("pairing-availability-r3"),
      id("pairing-participants"),
      id("pairing-participants-unrelated"),
    ],
    judges: [
      id("judge-a"),
      id("judge-b"),
      id("judge-pending"),
      id("judge-legacy"),
      id("judge-a-6v6"),
      id("judge-c-empty"),
      id("judge-revocable"),
      ...simulation("judge"),
      id("judge-availability-restricted"),
      id("judge-availability-control"),
      id("judge-participants-presiding"),
      id("judge-participants-scoring"),
    ],
    users: [
      id("user-judge-a"),
      id("user-judge-b"),
      id("user-judge-c"),
      id("user-judge-revocable"),
      id("user-admin"),
      ...simulation("user-judge"),
      id("user-judge-availability-restricted"),
      id("user-judge-availability-control"),
      id("user-admin-availability"),
      id("user-judge-participants-presiding"),
      id("user-judge-participants-scoring"),
      id("user-admin-participants"),
    ],
    userEmails: [
      id("email-judge-a"),
      id("email-judge-b"),
      id("email-judge-c"),
      id("email-judge-revocable"),
      id("email-admin"),
      ...simulation("email-judge"),
      id("email-judge-availability-restricted"),
      id("email-judge-availability-control"),
      id("email-admin-availability"),
      id("email-judge-participants-presiding"),
      id("email-judge-participants-scoring"),
      id("email-admin-participants"),
    ],
    memberships: [
      id("membership-judge-a"),
      id("membership-judge-b"),
      id("membership-admin"),
      id("membership-judge-a-6v6"),
      id("membership-admin-6v6"),
      id("membership-admin-empty"),
      id("membership-judge-c-empty"),
      id("membership-judge-revocable"),
      id("membership-admin-simulation"),
      ...simulation("membership-judge"),
      id("membership-admin-availability"),
      id("membership-judge-availability-restricted"),
      id("membership-judge-availability-control"),
      id("membership-admin-participants"),
      id("membership-judge-participants-presiding"),
      id("membership-judge-participants-scoring"),
    ],
    identities: [
      id("identity-judge-a"),
      id("identity-judge-b"),
      id("identity-judge-pending"),
      id("identity-judge-a-6v6"),
      id("identity-judge-c-empty"),
      id("identity-judge-revocable"),
      ...simulation("identity-judge"),
      id("identity-judge-availability-restricted"),
      id("identity-judge-availability-control"),
      id("identity-judge-participants-presiding"),
      id("identity-judge-participants-scoring"),
    ],
    assignments: [
      id("assignment-judge-a"),
      id("assignment-judge-a-additional"),
      id("assignment-judge-b"),
      id("assignment-judge-a-6v6"),
      id("assignment-participants-presiding"),
      id("assignment-participants-scoring"),
    ],
    sessions: [],
    bootstrapGrants: [id("bootstrap-grant")],
  };
}

export async function seedBrowserTestDatabase(input: {
  database: ApplicationPrismaClient;
  backend: "sqlite" | "postgresql";
  databaseIdentity: string;
  databaseMetadata?: Readonly<{
    branchId: string;
    dataPartition: "beta";
    role: string;
  }>;
  fixtureId: string;
  baseURL: string;
}): Promise<BrowserTestState> {
  if (!/^e2e-[a-z0-9-]+$/u.test(input.fixtureId)) {
    throw new Error("E2E seed rejected an invalid fixture identifier.");
  }

  const { database } = input;
  const fixtureIds = createBrowserTestFixtureIds(input.fixtureId);
  const now = new Date();
  const id = (suffix: string) => `${input.fixtureId}-${suffix}`;
  const tournament = { id: id("tournament"), name: "TrialTab E2E Invitational" };
  const pairing = { id: id("pairing-assigned") };
  const additionalPairing = { id: id("pairing-assigned-additional") };
  const unassignedPairing = { id: id("pairing-unassigned") };
  const prosecution = { id: id("team-101"), teamNumber: "101" };
  const defense = { id: id("team-202"), teamNumber: "202" };
  const judgeA = { id: id("user-judge-a"), name: "Presiding Judge" };
  const judgeB = { id: id("user-judge-b"), name: "Scoring Judge" };
  const judgeC = { id: id("user-judge-c"), name: "Unassigned Judge" };
  const judgeD = { id: id("user-judge-revocable"), name: "Revocable Judge" };
  const admin = { id: id("user-admin") };
  const sixTournament = {
    id: id("tournament-6v6"),
    name: "TrialTab E2E 6v6 Invitational",
  };
  const emptyTournament = {
    id: id("tournament-empty"),
    name: "TrialTab E2E Empty Invitational",
  };
  const bootstrapTournament = {
    id: id("tournament-bootstrap"),
    name: "TrialTab E2E Bootstrap Invitational",
  };
  const bootstrapEmail = "bootstrap-admin@example.test";
  const bootstrapGrantSelector = generateAdminBootstrapSelector();
  const sixPairing = { id: id("pairing-6v6") };
  const sixProsecution = { id: id("team-301"), teamNumber: "301" };
  const sixDefense = { id: id("team-302"), teamNumber: "302" };
  const foreignTournament = { id: id("tournament-foreign") };
  const foreignPairing = { id: id("pairing-foreign") };
  const foreignProsecution = { id: id("team-401"), teamNumber: "401" };
  const foreignDefense = { id: id("team-402"), teamNumber: "402" };
  const judgeAId = id("judge-a");
  const judgeBId = id("judge-b");
  const pendingJudgeId = id("judge-pending");
  const legacyJudgeId = id("judge-legacy");
  const judgeAAssignmentId = id("assignment-judge-a");
  const judgeAAdditionalAssignmentId = id("assignment-judge-a-additional");
  const judgeBAssignmentId = id("assignment-judge-b");
  const sixJudgeId = id("judge-a-6v6");
  const sixAssignmentId = id("assignment-judge-a-6v6");
  const emptyJudgeId = id("judge-c-empty");
  const revocableJudgeId = id("judge-revocable");
  const emailIds = [
    id("email-judge-a"),
    id("email-judge-b"),
    id("email-judge-c"),
    id("email-judge-revocable"),
    id("email-admin"),
  ];
  const membershipIds = [
    id("membership-judge-a"),
    id("membership-judge-b"),
    id("membership-admin"),
    id("membership-judge-a-6v6"),
    id("membership-admin-6v6"),
    id("membership-admin-empty"),
    id("membership-judge-c-empty"),
    id("membership-judge-revocable"),
  ];
  const identityIds = [
    id("identity-judge-a"),
    id("identity-judge-b"),
    id("identity-judge-pending"),
    id("identity-judge-a-6v6"),
    id("identity-judge-c-empty"),
    id("identity-judge-revocable"),
  ];

    await database.tournament.createMany({
      data: [{
        id: tournament.id,
        name: tournament.name,
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      }, {
        id: sixTournament.id,
        name: sixTournament.name,
        rounds: 4,
        format: "6v6",
        rankingFormulaVersion: "opponent_adjusted_v2",
      }, {
        id: foreignTournament.id,
        name: "TrialTab E2E Foreign Tournament",
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "legacy_v1",
      }, {
        id: emptyTournament.id,
        name: emptyTournament.name,
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      }, {
        id: bootstrapTournament.id,
        name: bootstrapTournament.name,
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      }],
    });
    await database.adminBootstrapGrant.create({
      data: {
        id: id("bootstrap-grant"),
        tournamentId: bootstrapTournament.id,
        normalizedEmail: bootstrapEmail,
        selectorVerifier: new Uint8Array(
          computeAdminBootstrapSelectorVerifier(bootstrapGrantSelector)
        ),
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS),
      },
    });
    await database.team.createMany({
      data: [
        {
          id: prosecution.id,
          tournamentId: tournament.id,
          teamNumber: prosecution.teamNumber,
          name: "Prosecution Academy",
        },
        {
          id: defense.id,
          tournamentId: tournament.id,
          teamNumber: defense.teamNumber,
          name: "Defense Institute",
        },
        {
          id: sixProsecution.id,
          tournamentId: sixTournament.id,
          teamNumber: sixProsecution.teamNumber,
          name: "Six Prosecution Academy",
        },
        {
          id: sixDefense.id,
          tournamentId: sixTournament.id,
          teamNumber: sixDefense.teamNumber,
          name: "Six Defense Institute",
        },
        {
          id: foreignProsecution.id,
          tournamentId: foreignTournament.id,
          teamNumber: foreignProsecution.teamNumber,
        },
        {
          id: foreignDefense.id,
          tournamentId: foreignTournament.id,
          teamNumber: foreignDefense.teamNumber,
        },
      ],
    });
    await database.pairing.createMany({
      data: [
        {
          id: pairing.id,
          tournamentId: tournament.id,
          roundNumber: 1,
          room: "Courtroom 1",
          prosecutionId: prosecution.id,
          defenseId: defense.id,
        },
        {
          id: unassignedPairing.id,
          tournamentId: tournament.id,
          roundNumber: 2,
          room: "Courtroom 2",
          prosecutionId: defense.id,
          defenseId: prosecution.id,
        },
        {
          id: additionalPairing.id,
          tournamentId: tournament.id,
          roundNumber: 4,
          room: "Courtroom 4",
          prosecutionId: prosecution.id,
          defenseId: defense.id,
        },
        {
          id: sixPairing.id,
          tournamentId: sixTournament.id,
          roundNumber: 1,
          room: "Courtroom 6",
          prosecutionId: sixProsecution.id,
          defenseId: sixDefense.id,
        },
        {
          id: foreignPairing.id,
          tournamentId: foreignTournament.id,
          roundNumber: 1,
          room: "Foreign Courtroom",
          prosecutionId: foreignProsecution.id,
          defenseId: foreignDefense.id,
        },
      ],
    });
    await database.judge.createMany({
      data: [
        {
          id: judgeAId,
          tournamentId: tournament.id,
          name: judgeA.name,
          accessCode: id("legacy-judge-a"),
        },
        {
          id: judgeBId,
          tournamentId: tournament.id,
          name: judgeB.name,
          accessCode: id("legacy-judge-b"),
        },
        {
          id: pendingJudgeId,
          tournamentId: tournament.id,
          name: "Pending Judge",
          accessCode: id("legacy-judge-pending"),
        },
        {
          id: legacyJudgeId,
          tournamentId: tournament.id,
          name: "Legacy Judge",
          email: "legacy-contact@example.test",
          accessCode: id("legacy-judge-only"),
        },
        {
          id: sixJudgeId,
          tournamentId: sixTournament.id,
          name: judgeA.name,
          accessCode: id("legacy-judge-a-6v6"),
        },
        {
          id: emptyJudgeId,
          tournamentId: emptyTournament.id,
          name: judgeC.name,
          accessCode: id("legacy-judge-c-empty"),
        },
        {
          id: revocableJudgeId,
          tournamentId: tournament.id,
          name: judgeD.name,
          accessCode: id("legacy-judge-revocable"),
        },
      ],
    });
    await database.user.createMany({
      data: [
        { id: judgeA.id },
        { id: judgeB.id },
        { id: judgeC.id },
        { id: judgeD.id },
        { id: admin.id },
      ],
    });
    await database.userEmail.createMany({
      data: [
        {
          id: emailIds[0],
          userId: judgeA.id,
          displayEmail: "judge-a@example.test",
          normalizedEmail: "judge-a@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
        {
          id: emailIds[1],
          userId: judgeB.id,
          displayEmail: "judge-b@example.test",
          normalizedEmail: "judge-b@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
        {
          id: emailIds[2],
          userId: judgeC.id,
          displayEmail: "judge-c@example.test",
          normalizedEmail: "judge-c@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
        {
          id: emailIds[3],
          userId: judgeD.id,
          displayEmail: "judge-revocable@example.test",
          normalizedEmail: "judge-revocable@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
        {
          id: emailIds[4],
          userId: admin.id,
          displayEmail: "admin@example.test",
          normalizedEmail: "admin@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
      ],
    });
    await database.tournamentMembership.createMany({
      data: [
        {
          id: membershipIds[0],
          userId: judgeA.id,
          tournamentId: tournament.id,
          role: "JUDGE",
        },
        {
          id: membershipIds[1],
          userId: judgeB.id,
          tournamentId: tournament.id,
          role: "JUDGE",
        },
        {
          id: membershipIds[2],
          userId: admin.id,
          tournamentId: tournament.id,
          role: "ADMIN",
        },
        {
          id: membershipIds[3],
          userId: judgeA.id,
          tournamentId: sixTournament.id,
          role: "JUDGE",
        },
        {
          id: membershipIds[4],
          userId: admin.id,
          tournamentId: sixTournament.id,
          role: "ADMIN",
        },
        {
          id: membershipIds[5],
          userId: admin.id,
          tournamentId: emptyTournament.id,
          role: "ADMIN",
        },
        {
          id: membershipIds[6],
          userId: judgeC.id,
          tournamentId: emptyTournament.id,
          role: "JUDGE",
        },
        {
          id: membershipIds[7],
          userId: judgeD.id,
          tournamentId: tournament.id,
          role: "JUDGE",
        },
      ],
    });
    await database.tournamentRoleGrant.createMany({
      data: [
        { membershipId: membershipIds[0], role: "JUDGE" },
        { membershipId: membershipIds[1], role: "JUDGE" },
        { membershipId: membershipIds[2], role: "ADMIN" },
        { membershipId: membershipIds[3], role: "JUDGE" },
        { membershipId: membershipIds[4], role: "ADMIN" },
        { membershipId: membershipIds[5], role: "ADMIN" },
        { membershipId: membershipIds[6], role: "JUDGE" },
        { membershipId: membershipIds[7], role: "JUDGE" },
      ],
    });
    await database.tournamentIdentity.createMany({
      data: [
        {
          id: identityIds[0],
          tournamentId: tournament.id,
          type: "JUDGE",
          claimedByUserId: judgeA.id,
          judgeId: judgeAId,
          claimedAt: now,
        },
        {
          id: identityIds[1],
          tournamentId: tournament.id,
          type: "JUDGE",
          claimedByUserId: judgeB.id,
          judgeId: judgeBId,
          claimedAt: now,
        },
        {
          id: identityIds[2],
          tournamentId: tournament.id,
          type: "JUDGE",
          judgeId: pendingJudgeId,
          contactEmail: "pending-judge@example.test",
        },
        {
          id: identityIds[3],
          tournamentId: sixTournament.id,
          type: "JUDGE",
          claimedByUserId: judgeA.id,
          judgeId: sixJudgeId,
          claimedAt: now,
        },
        {
          id: identityIds[4],
          tournamentId: emptyTournament.id,
          type: "JUDGE",
          claimedByUserId: judgeC.id,
          judgeId: emptyJudgeId,
          claimedAt: now,
        },
        {
          id: identityIds[5],
          tournamentId: tournament.id,
          type: "JUDGE",
          claimedByUserId: judgeD.id,
          judgeId: revocableJudgeId,
          claimedAt: now,
        },
      ],
    });
    await database.judgeAssignment.createMany({
      data: [
        {
          id: judgeAAssignmentId,
          pairingId: pairing.id,
          judgeId: judgeAId,
          position: "PRESIDING",
          status: "assigned",
        },
        {
          id: judgeBAssignmentId,
          pairingId: pairing.id,
          judgeId: judgeBId,
          position: "SCORING",
          status: "assigned",
        },
        {
          id: judgeAAdditionalAssignmentId,
          pairingId: additionalPairing.id,
          judgeId: judgeAId,
          position: "PRESIDING",
          status: "assigned",
        },
        {
          id: sixAssignmentId,
          pairingId: sixPairing.id,
          judgeId: sixJudgeId,
          position: "PRESIDING",
          status: "assigned",
        },
      ],
    });
    const teamMemberId = id("team-member-prosecution");
    await database.teamMember.create({
      data: {
        id: teamMemberId,
        teamId: prosecution.id,
        name: "Browser Test Student",
        preferredRole: "Attorney",
      },
    });
    await database.roundRoleAssignment.create({
      data: {
        id: id("round-role-opening"),
        pairingId: pairing.id,
        teamId: prosecution.id,
        memberId: teamMemberId,
        side: "P",
        role: "opening",
      },
    });

    const simulationTournament = {
      id: id("tournament-simulation"),
      name: "TrialTab E2E Four-Team Simulation",
    };
    const simulationJudges = SIMULATION_JUDGE_KEYS.map((key, index) => ({
      key,
      userId: id(`user-judge-${key}`),
      judgeId: id(`judge-${key}`),
      name: SIMULATION_JUDGE_NAMES[index],
    }));
    await database.tournament.create({
      data: {
        id: simulationTournament.id,
        name: simulationTournament.name,
        rounds: 1,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      },
    });
    await database.judge.createMany({
      data: simulationJudges.map((judge) => ({
        id: judge.judgeId,
        tournamentId: simulationTournament.id,
        name: judge.name,
        accessCode: id(`legacy-judge-${judge.key}`),
      })),
    });
    await database.user.createMany({
      data: simulationJudges.map((judge) => ({ id: judge.userId })),
    });
    await database.userEmail.createMany({
      data: simulationJudges.map((judge) => ({
        id: id(`email-judge-${judge.key}`),
        userId: judge.userId,
        displayEmail: `judge-${judge.key}@example.test`,
        normalizedEmail: `judge-${judge.key}@example.test`,
        verifiedAt: now,
        isPrimary: true,
      })),
    });
    const simulationMemberships = [
      {
        id: id("membership-admin-simulation"),
        userId: admin.id,
        role: "ADMIN" as const,
      },
      ...simulationJudges.map((judge) => ({
        id: id(`membership-judge-${judge.key}`),
        userId: judge.userId,
        role: "JUDGE" as const,
      })),
    ];
    await database.tournamentMembership.createMany({
      data: simulationMemberships.map((membership) => ({
        ...membership,
        tournamentId: simulationTournament.id,
      })),
    });
    await database.tournamentRoleGrant.createMany({
      data: simulationMemberships.map((membership) => ({
        membershipId: membership.id,
        role: membership.role,
      })),
    });
    await database.tournamentIdentity.createMany({
      data: simulationJudges.map((judge) => ({
        id: id(`identity-judge-${judge.key}`),
        tournamentId: simulationTournament.id,
        type: "JUDGE" as const,
        claimedByUserId: judge.userId,
        judgeId: judge.judgeId,
        claimedAt: now,
      })),
    });

    // Judge availability: a separate Tournament so other specs' rounds,
    // Judges and assignments are unchanged. One Judge is Presiding-only for
    // Rounds 2 and 4 (stored the same way the operator tool stores it); the
    // control Judge is unrestricted.
    const availabilityTournament = {
      id: id("tournament-availability"),
      name: "TrialTab E2E Judge Availability",
    };
    const restrictedAvailability = normalizeJudgeAvailabilityRestriction({
      rounds: [2, 4],
      positions: ["PRESIDING"],
      championship: false,
    });
    if (!restrictedAvailability) throw new Error("E2E seed availability is invalid.");
    const availabilityJudges = [
      {
        key: "availability-restricted",
        name: "Micky Yang",
        preferences: serializeJudgeAvailability(restrictedAvailability),
      },
      { key: "availability-control", name: "Availability Control Judge", preferences: null },
    ].map((judge) => ({
      ...judge,
      judgeId: id(`judge-${judge.key}`),
      userId: id(`user-judge-${judge.key}`),
    }));
    await database.tournament.create({
      data: {
        id: availabilityTournament.id,
        name: availabilityTournament.name,
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      },
    });
    await database.team.createMany({
      data: [
        { id: id("team-availability-p"), tournamentId: availabilityTournament.id, teamNumber: "501" },
        { id: id("team-availability-d"), tournamentId: availabilityTournament.id, teamNumber: "502" },
      ],
    });
    await database.pairing.createMany({
      data: [2, 3].map((roundNumber) => ({
        id: id(`pairing-availability-r${roundNumber}`),
        tournamentId: availabilityTournament.id,
        roundNumber,
        room: `Availability Courtroom ${roundNumber}`,
        prosecutionId: id("team-availability-p"),
        defenseId: id("team-availability-d"),
      })),
    });
    await database.judge.createMany({
      data: availabilityJudges.map((judge) => ({
        id: judge.judgeId,
        tournamentId: availabilityTournament.id,
        name: judge.name,
        accessCode: id(`legacy-judge-${judge.key}`),
        preferences: judge.preferences,
      })),
    });
    const availabilityAdminId = id("user-admin-availability");
    await database.user.createMany({
      data: [
        ...availabilityJudges.map((judge) => ({ id: judge.userId })),
        { id: availabilityAdminId },
      ],
    });
    await database.userEmail.createMany({
      data: [
        ...availabilityJudges.map((judge) => ({
          id: id(`email-judge-${judge.key}`),
          userId: judge.userId,
          displayEmail: `judge-${judge.key}@example.test`,
          normalizedEmail: `judge-${judge.key}@example.test`,
          verifiedAt: now,
          isPrimary: true,
        })),
        {
          id: id("email-admin-availability"),
          userId: availabilityAdminId,
          displayEmail: "admin-availability@example.test",
          normalizedEmail: "admin-availability@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
      ],
    });
    const availabilityMemberships = [
      { id: id("membership-admin-availability"), userId: availabilityAdminId, role: "ADMIN" as const },
      ...availabilityJudges.map((judge) => ({
        id: id(`membership-judge-${judge.key}`),
        userId: judge.userId,
        role: "JUDGE" as const,
      })),
    ];
    await database.tournamentMembership.createMany({
      data: availabilityMemberships.map((membership) => ({
        ...membership,
        tournamentId: availabilityTournament.id,
      })),
    });
    await database.tournamentRoleGrant.createMany({
      data: availabilityMemberships.map((membership) => ({
        membershipId: membership.id,
        role: membership.role,
      })),
    });
    await database.tournamentIdentity.createMany({
      data: availabilityJudges.map((judge) => ({
        id: id(`identity-judge-${judge.key}`),
        tournamentId: availabilityTournament.id,
        type: "JUDGE" as const,
        claimedByUserId: judge.userId,
        judgeId: judge.judgeId,
        claimedAt: now,
      })),
    });

    // Judge participant selection: a separate Tournament whose two Judges
    // share one Round 1 pairing with an empty Round roster and imported
    // members, so selections never affect other specs' Ballots or rosters.
    const participantsTournament = {
      id: id("tournament-participants"),
      name: "TrialTab E2E Participant Selection",
    };
    const participantsTeams = {
      prosecution: { id: id("team-participants-p"), teamNumber: "601" },
      defense: { id: id("team-participants-d"), teamNumber: "602" },
    };
    const participantsJudges = [
      { key: "participants-presiding", name: "Participant Presiding Judge", position: "PRESIDING" as const },
      { key: "participants-scoring", name: "Participant Scoring Judge", position: "SCORING" as const },
    ].map((judge) => ({
      ...judge,
      judgeId: id(`judge-${judge.key}`),
      userId: id(`user-judge-${judge.key}`),
    }));
    const participantsAdminId = id("user-admin-participants");
    await database.tournament.create({
      data: {
        id: participantsTournament.id,
        name: participantsTournament.name,
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      },
    });
    await database.team.createMany({
      data: [
        { ...participantsTeams.prosecution, tournamentId: participantsTournament.id, name: "Participant Prosecution" },
        { ...participantsTeams.defense, tournamentId: participantsTournament.id, name: "Participant Defense" },
      ],
    });
    await database.teamMember.createMany({
      data: [
        { id: id("member-participants-avery"), teamId: participantsTeams.prosecution.id, name: "Avery Advocate", preferredRole: "Attorney" },
        { id: id("member-participants-blake"), teamId: participantsTeams.prosecution.id, name: "Blake Witness", preferredRole: "Witness" },
        { id: id("member-participants-dana"), teamId: participantsTeams.defense.id, name: "Dana Defender", preferredRole: "Attorney" },
        { id: id("member-participants-emery"), teamId: participantsTeams.defense.id, name: "Emery Expert", preferredRole: "Witness" },
      ],
    });
    await database.pairing.createMany({
      data: [
        {
          id: id("pairing-participants"),
          tournamentId: participantsTournament.id,
          roundNumber: 1,
          room: "Participant Courtroom",
          prosecutionId: participantsTeams.prosecution.id,
          defenseId: participantsTeams.defense.id,
        },
        {
          id: id("pairing-participants-unrelated"),
          tournamentId: participantsTournament.id,
          roundNumber: 2,
          room: "Unrelated Courtroom",
          prosecutionId: participantsTeams.defense.id,
          defenseId: participantsTeams.prosecution.id,
        },
      ],
    });
    await database.judge.createMany({
      data: participantsJudges.map((judge) => ({
        id: judge.judgeId,
        tournamentId: participantsTournament.id,
        name: judge.name,
        accessCode: id(`legacy-judge-${judge.key}`),
      })),
    });
    await database.user.createMany({
      data: [
        ...participantsJudges.map((judge) => ({ id: judge.userId })),
        { id: participantsAdminId },
      ],
    });
    await database.userEmail.createMany({
      data: [
        ...participantsJudges.map((judge) => ({
          id: id(`email-judge-${judge.key}`),
          userId: judge.userId,
          displayEmail: `judge-${judge.key}@example.test`,
          normalizedEmail: `judge-${judge.key}@example.test`,
          verifiedAt: now,
          isPrimary: true,
        })),
        {
          id: id("email-admin-participants"),
          userId: participantsAdminId,
          displayEmail: "admin-participants@example.test",
          normalizedEmail: "admin-participants@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
      ],
    });
    const participantsMemberships = [
      { id: id("membership-admin-participants"), userId: participantsAdminId, role: "ADMIN" as const },
      ...participantsJudges.map((judge) => ({
        id: id(`membership-judge-${judge.key}`),
        userId: judge.userId,
        role: "JUDGE" as const,
      })),
    ];
    await database.tournamentMembership.createMany({
      data: participantsMemberships.map((membership) => ({
        ...membership,
        tournamentId: participantsTournament.id,
      })),
    });
    await database.tournamentRoleGrant.createMany({
      data: participantsMemberships.map((membership) => ({
        membershipId: membership.id,
        role: membership.role,
      })),
    });
    await database.tournamentIdentity.createMany({
      data: participantsJudges.map((judge) => ({
        id: id(`identity-judge-${judge.key}`),
        tournamentId: participantsTournament.id,
        type: "JUDGE" as const,
        claimedByUserId: judge.userId,
        judgeId: judge.judgeId,
        claimedAt: now,
      })),
    });
    await database.judgeAssignment.createMany({
      data: participantsJudges.map((judge) => ({
        id: id(`assignment-${judge.key}`),
        pairingId: id("pairing-participants"),
        judgeId: judge.judgeId,
        position: judge.position,
        status: "assigned",
      })),
    });

    const sessions = createSessionLifecycleService({ database });
    const availabilityAdminSession = await sessions.createForUser({
      userId: availabilityAdminId,
      now,
    });
    const [participantsPresidingSession, participantsScoringSession, participantsAdminSession] =
      await Promise.all([
        sessions.createForUser({ userId: participantsJudges[0].userId, now }),
        sessions.createForUser({ userId: participantsJudges[1].userId, now }),
        sessions.createForUser({ userId: participantsAdminId, now }),
      ]);
    const simulationSessions = await Promise.all(
      simulationJudges.map((judge) =>
        sessions.createForUser({ userId: judge.userId, now })
      )
    );
    const [
      judgeASession,
      judgeASignOutSession,
      judgeBSession,
      judgeCSession,
      judgeDSession,
      adminSession,
      adminSignOutSession,
      adminBallotSignOutSession,
    ] = await Promise.all([
      sessions.createForUser({ userId: judgeA.id, now }),
      sessions.createForUser({ userId: judgeA.id, now }),
      sessions.createForUser({ userId: judgeB.id, now }),
      sessions.createForUser({ userId: judgeC.id, now }),
      sessions.createForUser({ userId: judgeD.id, now }),
      sessions.createForUser({ userId: admin.id, now }),
      sessions.createForUser({ userId: admin.id, now }),
      sessions.createForUser({ userId: admin.id, now }),
    ]);

    const expiredSessionToken = generateSessionToken();
    const expiredCreatedAt = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    await database.session.create({
      data: {
        id: id("session-expired"),
        userId: judgeA.id,
        tokenVerifier: new Uint8Array(
          computeSessionTokenVerifier(expiredSessionToken)
        ),
        createdAt: expiredCreatedAt,
        lastSeenAt: expiredCreatedAt,
        idleExpiresAt: new Date(now.getTime() - 60 * 60 * 1000),
        absoluteExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      },
    });

    return {
      baseURL: input.baseURL,
      cookieName: parseSessionSecurityConfiguration({
        applicationOrigin: input.baseURL,
        environment: "development",
      }).cookieName,
      fixtureId: input.fixtureId,
      database: {
        backend: input.backend,
        databaseIdentity: input.databaseIdentity,
        ...input.databaseMetadata,
      },
      tournament,
      pairing,
      additionalPairing,
      unassignedPairing,
      assignments: {
        judgeA: judgeAAssignmentId,
        judgeAAdditional: judgeAAdditionalAssignmentId,
        judgeB: judgeBAssignmentId,
      },
      teams: { prosecution, defense },
      sixBySix: {
        tournament: sixTournament,
        pairing: sixPairing,
        assignmentId: sixAssignmentId,
        teams: { prosecution: sixProsecution, defense: sixDefense },
      },
      emptyTournament,
      simulation: {
        tournament: simulationTournament,
        judges: simulationJudges.map((judge, index) => ({
          id: judge.userId,
          name: judge.name,
          token: simulationSessions[index].token,
        })),
      },
      participants: {
        tournament: participantsTournament,
        pairing: { id: id("pairing-participants") },
        unrelatedPairing: { id: id("pairing-participants-unrelated") },
        teams: participantsTeams,
        presidingJudge: { name: participantsJudges[0].name, token: participantsPresidingSession.token },
        scoringJudge: { name: participantsJudges[1].name, token: participantsScoringSession.token },
        adminToken: participantsAdminSession.token,
      },
      availability: {
        tournament: availabilityTournament,
        restrictedJudgeName: availabilityJudges[0].name,
        controlJudgeName: availabilityJudges[1].name,
        adminToken: availabilityAdminSession.token,
      },
      bootstrap: {
        tournament: bootstrapTournament,
        grantSelector: bootstrapGrantSelector,
        email: bootstrapEmail,
      },
      foreign: {
        tournament: foreignTournament,
        pairing: foreignPairing,
      },
      users: {
        judgeA: {
          ...judgeA,
          token: judgeASession.token,
          signOutToken: judgeASignOutSession.token,
        },
        judgeB: { ...judgeB, token: judgeBSession.token },
        judgeC: { ...judgeC, token: judgeCSession.token },
        judgeD: { ...judgeD, token: judgeDSession.token },
        admin: {
          ...admin,
          token: adminSession.token,
          signOutToken: adminSignOutSession.token,
          ballotSignOutToken: adminBallotSignOutSession.token,
        },
      },
      invalidSessionToken: randomBytes(32).toString("base64url"),
      expiredSessionToken,
      fixtureIds: {
        ...fixtureIds,
        sessions: [
          judgeASession.session.id,
          judgeASignOutSession.session.id,
          judgeBSession.session.id,
          judgeCSession.session.id,
          judgeDSession.session.id,
          adminSession.session.id,
          adminSignOutSession.session.id,
          adminBallotSignOutSession.session.id,
          ...simulationSessions.map(({ session }) => session.id),
          availabilityAdminSession.session.id,
          participantsPresidingSession.session.id,
          participantsScoringSession.session.id,
          participantsAdminSession.session.id,
          id("session-expired"),
        ],
      },
    };
}
