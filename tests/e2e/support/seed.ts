import { randomBytes } from "node:crypto";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../../../app/generated/prisma/client";
import {
  createSessionLifecycleService,
} from "../../../lib/identity/session-lifecycle";
import {
  computeSessionTokenVerifier,
  generateSessionToken,
} from "../../../lib/identity/session";
import { parseSessionSecurityConfiguration } from "../../../lib/identity/session-cookie";

export type BrowserTestState = Readonly<{
  baseURL: string;
  cookieName: string;
  databaseUrl: string;
  tournament: Readonly<{ id: string; name: string }>;
  pairing: Readonly<{ id: string }>;
  unassignedPairing: Readonly<{ id: string }>;
  teams: Readonly<{
    prosecution: Readonly<{ id: string; teamNumber: string }>;
    defense: Readonly<{ id: string; teamNumber: string }>;
  }>;
  users: Readonly<{
    judgeA: Readonly<{ id: string; name: string; token: string }>;
    judgeB: Readonly<{ id: string; name: string; token: string }>;
    admin: Readonly<{ id: string; token: string }>;
  }>;
  invalidSessionToken: string;
  expiredSessionToken: string;
}>;

export async function seedBrowserTestDatabase(input: {
  databaseUrl: string;
  baseURL: string;
}): Promise<BrowserTestState> {
  if (!input.databaseUrl.startsWith("file:/") || input.databaseUrl.includes("dev.db")) {
    throw new Error("E2E seed rejected a non-disposable database URL.");
  }

  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: input.databaseUrl }),
  });
  const now = new Date();
  const tournament = { id: "e2e-tournament", name: "TrialTab E2E Invitational" };
  const pairing = { id: "e2e-pairing-assigned" };
  const unassignedPairing = { id: "e2e-pairing-unassigned" };
  const prosecution = { id: "e2e-team-101", teamNumber: "101" };
  const defense = { id: "e2e-team-202", teamNumber: "202" };
  const judgeA = { id: "e2e-user-judge-a", name: "Presiding Judge" };
  const judgeB = { id: "e2e-user-judge-b", name: "Scoring Judge" };
  const admin = { id: "e2e-user-admin" };

  try {
    await database.tournament.create({
      data: {
        id: tournament.id,
        name: tournament.name,
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "legacy_v1",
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
      ],
    });
    await database.judge.createMany({
      data: [
        {
          id: "e2e-judge-a",
          tournamentId: tournament.id,
          name: judgeA.name,
          accessCode: "e2e-legacy-judge-a",
        },
        {
          id: "e2e-judge-b",
          tournamentId: tournament.id,
          name: judgeB.name,
          accessCode: "e2e-legacy-judge-b",
        },
      ],
    });
    await database.user.createMany({
      data: [{ id: judgeA.id }, { id: judgeB.id }, { id: admin.id }],
    });
    await database.userEmail.createMany({
      data: [
        {
          id: "e2e-email-judge-a",
          userId: judgeA.id,
          displayEmail: "judge-a@example.test",
          normalizedEmail: "judge-a@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
        {
          id: "e2e-email-judge-b",
          userId: judgeB.id,
          displayEmail: "judge-b@example.test",
          normalizedEmail: "judge-b@example.test",
          verifiedAt: now,
          isPrimary: true,
        },
        {
          id: "e2e-email-admin",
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
          id: "e2e-membership-judge-a",
          userId: judgeA.id,
          tournamentId: tournament.id,
          role: "JUDGE",
        },
        {
          id: "e2e-membership-judge-b",
          userId: judgeB.id,
          tournamentId: tournament.id,
          role: "JUDGE",
        },
        {
          id: "e2e-membership-admin",
          userId: admin.id,
          tournamentId: tournament.id,
          role: "ADMIN",
        },
      ],
    });
    await database.tournamentIdentity.createMany({
      data: [
        {
          id: "e2e-identity-judge-a",
          tournamentId: tournament.id,
          type: "JUDGE",
          claimedByUserId: judgeA.id,
          judgeId: "e2e-judge-a",
          claimedAt: now,
        },
        {
          id: "e2e-identity-judge-b",
          tournamentId: tournament.id,
          type: "JUDGE",
          claimedByUserId: judgeB.id,
          judgeId: "e2e-judge-b",
          claimedAt: now,
        },
      ],
    });
    await database.judgeAssignment.createMany({
      data: [
        {
          id: "e2e-assignment-judge-a",
          pairingId: pairing.id,
          judgeId: "e2e-judge-a",
          position: "PRESIDING",
          status: "assigned",
        },
        {
          id: "e2e-assignment-judge-b",
          pairingId: pairing.id,
          judgeId: "e2e-judge-b",
          position: "SCORING",
          status: "assigned",
        },
      ],
    });

    const sessions = createSessionLifecycleService({ database });
    const [judgeASession, judgeBSession, adminSession] = await Promise.all([
      sessions.createForUser({ userId: judgeA.id, now }),
      sessions.createForUser({ userId: judgeB.id, now }),
      sessions.createForUser({ userId: admin.id, now }),
    ]);

    const expiredSessionToken = generateSessionToken();
    const expiredCreatedAt = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    await database.session.create({
      data: {
        id: "e2e-session-expired",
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
      databaseUrl: input.databaseUrl,
      tournament,
      pairing,
      unassignedPairing,
      teams: { prosecution, defense },
      users: {
        judgeA: { ...judgeA, token: judgeASession.token },
        judgeB: { ...judgeB, token: judgeBSession.token },
        admin: { ...admin, token: adminSession.token },
      },
      invalidSessionToken: randomBytes(32).toString("base64url"),
      expiredSessionToken,
    };
  } finally {
    await database.$disconnect();
  }
}
