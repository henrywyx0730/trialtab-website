import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const origin = "https://numt.example";
const now = new Date("2030-01-02T03:04:05.000Z");
const configuration = parseSessionSecurityConfiguration({
  applicationOrigin: origin,
  environment: "test",
});
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 93).toString("base64")}`,
});

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-judge-pairing-reads-");
  deployCommittedMigrations(process.cwd(), temporary);
  const { PrismaClient } = await import("../app/generated/prisma/client");
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
      { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({
    data: [
      { id: "judge-user-a" },
      { id: "judge-user-a2" },
      { id: "admin-a" },
      { id: "participant-a" },
      { id: "missing-membership" },
      { id: "missing-identity" },
      { id: "corrupt-identity" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      {
        id: "membership-judge-a",
        userId: "judge-user-a",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "membership-judge-a-b",
        userId: "judge-user-a",
        tournamentId: "tournament-b",
        role: "PARTICIPANT",
      },
      {
        id: "membership-judge-a2",
        userId: "judge-user-a2",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "membership-admin-a",
        userId: "admin-a",
        tournamentId: "tournament-a",
        role: "ADMIN",
      },
      {
        id: "membership-participant-a",
        userId: "participant-a",
        tournamentId: "tournament-a",
        role: "PARTICIPANT",
      },
      {
        id: "membership-missing-identity",
        userId: "missing-identity",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "membership-corrupt-identity",
        userId: "corrupt-identity",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101", name: "Alpha" },
      { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102", name: "Beta" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201", name: "Gamma" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202", name: "Delta" },
    ],
  });
  await database.teamMember.createMany({
    data: [
      { id: "member-a1-opening", teamId: "team-a1", name: "A Opening" },
      { id: "member-a1-witness", teamId: "team-a1", name: "A Witness" },
      { id: "member-a2-cross", teamId: "team-a2", name: "B Crossing" },
    ],
  });
  await database.pairing.createMany({
    data: [
      {
        id: "pairing-a1",
        tournamentId: "tournament-a",
        roundNumber: 1,
        prosecutionId: "team-a1",
        defenseId: "team-a2",
        room: "A101",
      },
      {
        id: "pairing-a2-unassigned",
        tournamentId: "tournament-a",
        roundNumber: 2,
        prosecutionId: "team-a2",
        defenseId: "team-a1",
        room: "A102",
        presidingJudgeName: "Judge A",
      },
      {
        id: "pairing-a3-submitted",
        tournamentId: "tournament-a",
        roundNumber: 3,
        prosecutionId: "team-a1",
        defenseId: "team-a2",
        room: "A103",
      },
      {
        id: "pairing-a4-cancelled",
        tournamentId: "tournament-a",
        roundNumber: 4,
        prosecutionId: "team-a2",
        defenseId: "team-a1",
        room: "A104",
      },
      {
        id: "pairing-b1",
        tournamentId: "tournament-b",
        roundNumber: 1,
        prosecutionId: "team-b1",
        defenseId: "team-b2",
        room: "B201",
        presidingJudgeName: "Judge A",
      },
    ],
  });
  await database.judge.createMany({
    data: [
      {
        id: "judge-a",
        tournamentId: "tournament-a",
        name: "Judge A",
        email: "judge-a@example.test",
        accessCode: "legacy-a",
        notes: "private judge notes",
      },
      {
        id: "judge-a2",
        tournamentId: "tournament-a",
        name: "Judge A2",
        accessCode: "legacy-a2",
      },
      {
        id: "judge-b",
        tournamentId: "tournament-b",
        name: "Judge B",
        accessCode: "legacy-b",
      },
    ],
  });
  await database.tournamentIdentity.createMany({
    data: [
      {
        id: "identity-judge-a",
        tournamentId: "tournament-a",
        type: "JUDGE",
        claimedByUserId: "judge-user-a",
        judgeId: "judge-a",
        claimedAt: now,
      },
      {
        id: "identity-judge-a2",
        tournamentId: "tournament-a",
        type: "JUDGE",
        claimedByUserId: "judge-user-a2",
        judgeId: "judge-a2",
        claimedAt: now,
      },
      {
        id: "identity-corrupt",
        tournamentId: "tournament-a",
        type: "JUDGE",
        claimedByUserId: "corrupt-identity",
        judgeId: "judge-b",
        claimedAt: now,
      },
    ],
  });
  await database.judgeAssignment.createMany({
    data: [
      {
        id: "assignment-a1",
        pairingId: "pairing-a1",
        judgeId: "judge-a",
        status: "assigned",
      },
      {
        id: "assignment-a1-second-judge",
        pairingId: "pairing-a1",
        judgeId: "judge-a2",
        status: "assigned",
      },
      {
        id: "assignment-a3",
        pairingId: "pairing-a3-submitted",
        judgeId: "judge-a",
        status: "submitted",
      },
      {
        id: "assignment-a4",
        pairingId: "pairing-a4-cancelled",
        judgeId: "judge-a",
        status: "cancelled",
      },
    ],
  });
  await database.roundRoleAssignment.createMany({
    data: [
      {
        id: "roster-a1-opening",
        pairingId: "pairing-a1",
        teamId: "team-a1",
        memberId: "member-a1-opening",
        side: "P",
        role: "opening",
      },
      {
        id: "roster-a1-witness",
        pairingId: "pairing-a1",
        teamId: "team-a1",
        memberId: "member-a1-witness",
        side: "P",
        role: "witness",
        witnessSlot: 1,
      },
      {
        id: "roster-a2-cross",
        pairingId: "pairing-a1",
        teamId: "team-a2",
        memberId: "member-a2-cross",
        side: "D",
        role: "cross_attorney",
        witnessSlot: 1,
      },
    ],
  });
  await database.ballot.create({
    data: {
      id: "private-ballot",
      pairingId: "pairing-a1",
      judgeName: "Another Judge",
      prosecutionTotal: 50,
      defenseTotal: 45,
      lifecycleStatus: "SUBMITTED",
      submitted: true,
    },
  });

  const lifecycle = createSessionLifecycleService({ database });
  const sessions = new Map<string, Awaited<ReturnType<typeof lifecycle.createForUser>>>();
  for (const userId of [
    "judge-user-a",
    "judge-user-a2",
    "admin-a",
    "participant-a",
    "missing-membership",
    "missing-identity",
    "corrupt-identity",
  ]) {
    sessions.set(userId, await lifecycle.createForUser({ userId, now }));
  }
  const requests = createSessionRequestService({
    lifecycleService: lifecycle,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeyring,
    async renewCookie() {},
  });
  const authorization = createAuthenticatedAuthorizationService({
    policy: createAuthorizationPolicyService({ database }),
    resolveAuthenticatedRequest: requests.resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation:
      requests.validateAuthenticatedRequestMutation,
  });
  const { createJudgePairingReadHandler } = await import(
    "../lib/authorization/judge-pairing-reads"
  );
  const handle = createJudgePairingReadHandler({
    database,
    authenticateRead: authorization.authenticateRead,
    now: () => now,
  });

  function request(
    userId?: string,
    tournamentId: string | null = "tournament-a"
  ) {
    const headers = new Headers();
    if (userId) {
      const session = sessions.get(userId);
      assert.ok(session);
      headers.set(
        "cookie",
        `${configuration.cookieName}=${session.token}`
      );
    }
    const url = new URL(`${origin}/api/judge/pairings`);
    if (tournamentId !== null) url.searchParams.set("tournamentId", tournamentId);
    return new Request(url, { headers });
  }

  return { database, handle, request, temporary };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function fixture(run: (context: Fixture) => Promise<void>) {
  const context = await makeFixture();
  try {
    await run(context);
  } finally {
    await context.database.$disconnect();
    context.temporary.cleanup();
  }
}

async function json(response: Response) {
  return response.json() as Promise<unknown>;
}

test("assigned Judge sees only authoritative relational Pairings with a minimal projection", () =>
  fixture(async ({ handle, request }) => {
    const response = await handle(request("judge-user-a"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    const body = await json(response);
    assert.deepEqual(body, [
      {
        id: "pairing-a1",
        tournamentId: "tournament-a",
        roundNumber: 1,
        room: "A101",
        isChampionship: false,
        prosecutionTeam: { id: "team-a1", teamNumber: "101", name: "Alpha" },
        defenseTeam: { id: "team-a2", teamNumber: "102", name: "Beta" },
        roleAssignments: [
          { side: "P", role: "opening", witnessSlot: null, participantName: "A Opening", memberId: "member-a1-opening" },
          { side: "P", role: "witness", witnessSlot: 1, participantName: "A Witness", memberId: "member-a1-witness" },
          { side: "D", role: "cross_attorney", witnessSlot: 1, participantName: "B Crossing", memberId: "member-a2-cross" },
        ],
        teamMembers: [
          { id: "member-a1-opening", side: "P", name: "A Opening", preferredRole: null },
          { id: "member-a1-witness", side: "P", name: "A Witness", preferredRole: null },
          { id: "member-a2-cross", side: "D", name: "B Crossing", preferredRole: null },
        ],
      },
      {
        id: "pairing-a3-submitted",
        tournamentId: "tournament-a",
        roundNumber: 3,
        room: "A103",
        isChampionship: false,
        prosecutionTeam: { id: "team-a1", teamNumber: "101", name: "Alpha" },
        defenseTeam: { id: "team-a2", teamNumber: "102", name: "Beta" },
        roleAssignments: [],
        teamMembers: [
          { id: "member-a1-opening", side: "P", name: "A Opening", preferredRole: null },
          { id: "member-a1-witness", side: "P", name: "A Witness", preferredRole: null },
          { id: "member-a2-cross", side: "D", name: "B Crossing", preferredRole: null },
        ],
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(body),
      /ballot|score|judgeName|presiding|scoring|accessCode|email|notes|private/i
    );
  }));

test("corrupt, duplicate, or cross-team Round roster rows are never shown and never block Judges", () =>
  fixture(async ({ database, handle, request }) => {
    await database.teamMember.create({
      data: { id: "member-a1-second", teamId: "team-a1", name: "A Second Witness" },
    });
    await database.roundRoleAssignment.createMany({
      data: [
        // Cross-team: a Prosecution member stored on the Defense side.
        {
          id: "roster-corrupt-cross-team",
          pairingId: "pairing-a1",
          teamId: "team-a2",
          memberId: "member-a1-opening",
          side: "D",
          role: "opening",
        },
        // Duplicate: a second Prosecution witness in slot 1 makes slot 1 ambiguous.
        {
          id: "roster-duplicate-witness",
          pairingId: "pairing-a1",
          teamId: "team-a1",
          memberId: "member-a1-second",
          side: "P",
          role: "witness",
          witnessSlot: 1,
        },
        // Out-of-format slot for a 4v4 tournament.
        {
          id: "roster-invalid-slot",
          pairingId: "pairing-a1",
          teamId: "team-a1",
          memberId: "member-a1-second",
          side: "P",
          role: "direct_attorney",
          witnessSlot: 3,
        },
      ],
    });
    const response = await handle(request("judge-user-a"));
    assert.equal(response.status, 200);
    const body = (await json(response)) as Array<{
      id: string;
      roleAssignments: Array<{ side: string; role: string; witnessSlot: number | null; participantName: string }>;
    }>;
    const pairing = body.find((entry) => entry.id === "pairing-a1");
    assert.deepEqual(pairing?.roleAssignments, [
      { side: "P", role: "opening", witnessSlot: null, participantName: "A Opening", memberId: "member-a1-opening" },
      { side: "D", role: "cross_attorney", witnessSlot: 1, participantName: "B Crossing", memberId: "member-a2-cross" },
    ]);
    // The ambiguous roster row is not shown as a role; the member remains an
    // award and participant candidate because they are on the team.
    assert.doesNotMatch(JSON.stringify(pairing?.roleAssignments), /A Second Witness|member-a1-second/);
  }));

test("multiple Judges assigned to one Pairing can each see only their own scope", () =>
  fixture(async ({ handle, request }) => {
    const response = await handle(request("judge-user-a2"));
    assert.equal(response.status, 200);
    assert.deepEqual(
      (await json(response) as Array<{ id: string }>).map(({ id }) => id),
      ["pairing-a1"]
    );
  }));

test("wrong role, missing membership, missing identity, and corrupt target fail closed", () =>
  fixture(async ({ handle, request }) => {
    for (const userId of ["admin-a", "participant-a", "missing-membership", "missing-identity"]) {
      assert.equal((await handle(request(userId))).status, 403);
    }
    assert.equal((await handle(request("corrupt-identity"))).status, 409);
    assert.equal((await handle(request())).status, 401);
    assert.equal((await handle(request("judge-user-a", null))).status, 400);
  }));

test("same-tournament names and foreign tournament membership never widen Pairing scope", () =>
  fixture(async ({ handle, request }) => {
    const sameTournament = await handle(request("judge-user-a"));
    const ids = (await json(sameTournament) as Array<{ id: string }>).map(
      ({ id }) => id
    );
    assert.ok(!ids.includes("pairing-a2-unassigned"));
    assert.ok(!ids.includes("pairing-a4-cancelled"));

    const foreign = await handle(request("judge-user-a", "tournament-b"));
    assert.equal(foreign.status, 403);
    assert.doesNotMatch(JSON.stringify(await json(foreign)), /pairing-b1|B201/);
  }));

test("assignment, membership, identity, and status changes take effect immediately", () =>
  fixture(async ({ database, handle, request }) => {
    const read = () => handle(request("judge-user-a"));
    assert.equal((await read()).status, 200);

    await database.judgeAssignment.update({
      where: { id: "assignment-a1" },
      data: { status: "cancelled" },
    });
    assert.deepEqual(
      (await json(await read()) as Array<{ id: string }>).map(({ id }) => id),
      ["pairing-a3-submitted"]
    );

    await database.judgeAssignment.delete({ where: { id: "assignment-a3" } });
    assert.deepEqual(await json(await read()), []);

    await database.tournamentRoleGrant.delete({
      where: { membershipId_role: { membershipId: "membership-judge-a", role: "JUDGE" } },
    });
    assert.equal((await read()).status, 403);

    await database.tournamentRoleGrant.create({
      data: { membershipId: "membership-judge-a", role: "JUDGE" },
    });
    await database.tournamentIdentity.update({
      where: { id: "identity-judge-a" },
      data: { claimedByUserId: null, claimedAt: null },
    });
    assert.equal((await read()).status, 403);

    await database.tournamentIdentity.update({
      where: { id: "identity-judge-a" },
      data: { claimedByUserId: "admin-a", claimedAt: now },
    });
    assert.equal((await read()).status, 403);
  }));

test("storage failure returns a bounded private 503 response", async () => {
  const { createJudgePairingReadHandler } = await import(
    "../lib/authorization/judge-pairing-reads"
  );
  const handle = createJudgePairingReadHandler({
    database: {
      async $transaction() {
        throw new Error("private storage diagnostics");
      },
    } as never,
    async authenticateRead() {
      return { userId: "judge-user-a", sessionId: "session-a" };
    },
  });
  const response = await handle(
    new Request(`${origin}/api/judge/pairings?tournamentId=tournament-a`)
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
});

test("Judges receive only IDs, names, and preferred roles of their assigned pairings' two teams", () =>
  fixture(async ({ database, handle, request }) => {
    const response = await handle(request("judge-user-a"));
    assert.equal(response.status, 200);
    const body = (await json(response)) as Array<{
      id: string;
      teamMembers: Array<{ id: string; side: string; name: string; preferredRole: string | null }>;
    }>;
    const pairing = body.find((entry) => entry.id === "pairing-a1")!;
    assert.deepEqual(pairing.teamMembers, [
      { id: "member-a1-opening", side: "P", name: "A Opening", preferredRole: null },
      { id: "member-a1-witness", side: "P", name: "A Witness", preferredRole: null },
      { id: "member-a2-cross", side: "D", name: "B Crossing", preferredRole: null },
    ]);
    // Member IDs are needed to record Round roster selections; only the two
    // pairing teams' members are ever projected, never notes.
    await database.teamMember.create({
      data: { id: "member-b1-foreign", teamId: "team-b1", name: "Foreign Student" },
    });
    const again = JSON.stringify(await json(await handle(request("judge-user-a"))));
    assert.doesNotMatch(again, /member-b1-foreign|Foreign Student|notes|characterName/);
    assert.ok(await database.teamMember.count() >= 3);
  }));
