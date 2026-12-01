import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { AuthorizationError } from "../lib/authorization/authorization";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";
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
const now = new Date();
const configuration = parseSessionSecurityConfiguration({
  applicationOrigin: origin,
  environment: "test",
});
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 73).toString("base64")}`,
});

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-protected-reads-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
      { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
      { id: "tournament-c", name: "Tournament C", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({
    data: [
      { id: "admin-a" },
      { id: "admin-b" },
      { id: "multi-role" },
      { id: "judge-a" },
      { id: "participant-a" },
      { id: "outsider" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      { id: "membership-admin-a", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
      { id: "membership-admin-b", userId: "admin-b", tournamentId: "tournament-b", role: "ADMIN" },
      { id: "membership-multi-a", userId: "multi-role", tournamentId: "tournament-a", role: "ADMIN" },
      { id: "membership-multi-b", userId: "multi-role", tournamentId: "tournament-b", role: "JUDGE" },
      { id: "membership-judge-a", userId: "judge-a", tournamentId: "tournament-a", role: "JUDGE" },
      { id: "membership-participant-a", userId: "participant-a", tournamentId: "tournament-a", role: "PARTICIPANT" },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101", name: "Alpha" },
      { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102", name: "Beta" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201", name: "Gamma" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202", name: "Delta" },
      { id: "team-c1", tournamentId: "tournament-c", teamNumber: "301", name: "Hidden" },
      { id: "team-c2", tournamentId: "tournament-c", teamNumber: "302", name: "Hidden Two" },
    ],
  });
  await database.teamMember.createMany({
    data: [
      { id: "member-a", teamId: "team-a1", name: "Member A", preferredRole: "Attorney", notes: "private-a" },
      { id: "member-b", teamId: "team-b1", name: "Member B", preferredRole: "Witness", notes: "private-b" },
      { id: "member-c", teamId: "team-c1", name: "Member C", preferredRole: "Both", notes: "private-c" },
    ],
  });
  await database.tournamentIdentity.create({
    data: {
      id: "participant-identity-a",
      tournamentId: "tournament-a",
      type: "PARTICIPANT",
      claimedByUserId: "participant-a",
      teamMemberId: "member-a",
      claimedAt: now,
    },
  });
  await database.pairing.createMany({
    data: [
      { id: "pairing-a", tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-a1", defenseId: "team-a2", room: "A101", presidingJudgeName: "Judge A" },
      { id: "pairing-other-a", tournamentId: "tournament-a", roundNumber: 2, prosecutionId: "team-a2", defenseId: "team-a2", room: "A102", presidingJudgeName: "Private Other Judge" },
      { id: "pairing-b", tournamentId: "tournament-b", roundNumber: 1, prosecutionId: "team-b1", defenseId: "team-b2", room: "B201", presidingJudgeName: "Judge B" },
      { id: "pairing-c", tournamentId: "tournament-c", roundNumber: 1, prosecutionId: "team-c1", defenseId: "team-c2", room: "C301", presidingJudgeName: "Judge C" },
      { id: "championship-a", tournamentId: "tournament-a", roundNumber: 5, prosecutionId: "team-a1", defenseId: "team-a2", room: "Final A", isChampionship: true },
      { id: "championship-b", tournamentId: "tournament-b", roundNumber: 5, prosecutionId: "team-b1", defenseId: "team-b2", room: "Final B", isChampionship: true },
    ],
  });
  await database.ballot.createMany({
    data: [
      { id: "ballot-a", pairingId: "pairing-a", judgeName: "Judge A", prosecutionTotal: 50, defenseTotal: 45, winnerTeamId: "team-a1", margin: 5, lifecycleStatus: "SUBMITTED", submitted: true, generalComments: "private comment a" },
      { id: "ballot-b", pairingId: "pairing-b", judgeName: "Judge B", prosecutionTotal: 48, defenseTotal: 49, winnerTeamId: "team-b2", margin: 1, lifecycleStatus: "SUBMITTED", submitted: true, generalComments: "private comment b" },
      { id: "ballot-c", pairingId: "pairing-c", judgeName: "Judge C", prosecutionTotal: 47, defenseTotal: 46, winnerTeamId: "team-c1", margin: 1, lifecycleStatus: "SUBMITTED", submitted: true, generalComments: "private comment c" },
      { id: "championship-ballot-a", pairingId: "championship-a", judgeName: "Final Judge A", prosecutionTotal: 51, defenseTotal: 50, winnerTeamId: "team-a1", margin: 1, lifecycleStatus: "SUBMITTED", submitted: true },
    ],
  });
  await database.score.createMany({
    data: [
      { id: "score-a", ballotId: "ballot-a", side: "P", category: "opening", value: 8, comment: "private score note" },
      { id: "score-b", ballotId: "ballot-b", side: "P", category: "opening", value: 7 },
      { id: "score-final-a", ballotId: "championship-ballot-a", side: "P", category: "opening", value: 9 },
    ],
  });
  await database.awardNomination.createMany({
    data: [
      { id: "award-a", ballotId: "ballot-a", teamId: "team-a1", studentName: "Student A", category: "attorney", side: "P", rank: 1, points: 5 },
      { id: "award-b", ballotId: "ballot-b", teamId: "team-b1", studentName: "Student B", category: "witness", side: "D", rank: 1, points: 5 },
    ],
  });
  await database.roundRoleAssignment.createMany({
    data: [
      { id: "roster-a", pairingId: "pairing-a", teamId: "team-a1", memberId: "member-a", side: "P", role: "opening" },
      { id: "roster-b", pairingId: "pairing-b", teamId: "team-b1", memberId: "member-b", side: "P", role: "opening" },
    ],
  });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<
    string,
    Awaited<ReturnType<typeof sessions.createForUser>>
  >();
  for (const userId of [
    "admin-a",
    "admin-b",
    "multi-role",
    "judge-a",
    "participant-a",
    "outsider",
  ]) {
    issued.set(userId, await sessions.createForUser({ userId, now }));
  }
  const requestSessions = createSessionRequestService({
    lifecycleService: sessions,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeyring,
    async renewCookie() {},
  });
  const authorization = createAuthenticatedAuthorizationService({
    policy: createAuthorizationPolicyService({ database }),
    resolveAuthenticatedRequest: requestSessions.resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation:
      requestSessions.validateAuthenticatedRequestMutation,
  });
  const handlers = createProtectedTournamentReadHandlers({
    database,
    authenticateRead: authorization.authenticateRead,
    now: () => now,
  });

  function request(path: string, userId?: string) {
    const headers = new Headers();
    if (userId) {
      const session = issued.get(userId);
      assert.ok(session);
      headers.set("cookie", `${configuration.cookieName}=${session.token}`);
    }
    return new Request(`${origin}${path}`, { headers });
  }

  return { temporary, database, handlers, request };
}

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
  return response.json() as Promise<Record<string, unknown> | unknown[]>;
}

function assertPrivate(response: Response) {
  assert.equal(response.headers.get("cache-control"), "private, no-store");
}

test("every protected read requires a modern Session and private caching", () =>
  fixture(async ({ handlers, request }) => {
    const responses = await Promise.all([
      handlers.listTournaments(request("/api/tournaments")),
      handlers.listTeams(request("/api/teams?tournamentId=tournament-a")),
      handlers.listTeamMembers(request("/api/team-members?teamId=team-a1")),
      handlers.listPairings(request("/api/pairings?tournamentId=tournament-a")),
      handlers.listBallots(request("/api/ballots?tournamentId=tournament-a")),
      handlers.getStandings(request("/api/standings?tournamentId=tournament-a")),
      handlers.getAwards(request("/api/awards?tournamentId=tournament-a")),
      handlers.exportBallots(request("/api/export/ballots?tournamentId=tournament-a")),
      handlers.exportStandings(request("/api/export/standings?tournamentId=tournament-a")),
      handlers.getChampionship(request("/api/championship?tournamentId=tournament-a")),
      handlers.getRoster(request("/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P")),
    ]);

    for (const response of responses) {
      assert.equal(response.status, 401);
      assertPrivate(response);
    }
  }));

test("tournament listing is live-membership scoped and minimally projected", () =>
  fixture(async ({ handlers, request }) => {
    const response = await handlers.listTournaments(
      request("/api/tournaments", "multi-role")
    );
    assert.equal(response.status, 200);
    assertPrivate(response);
    const tournaments = (await json(response)) as Array<Record<string, unknown>>;
    assert.deepEqual(
      tournaments.map((entry) => entry.id).sort(),
      ["tournament-a", "tournament-b"]
    );
    for (const tournament of tournaments) {
      assert.deepEqual(Object.keys(tournament).sort(), [
        "createdAt",
        "format",
        "id",
        "name",
        "rankingFormulaVersion",
        "roles",
        "rounds",
        "status",
      ]);
    }
    assert.deepEqual(
      Object.fromEntries(tournaments.map((entry) => [entry.id, entry.roles])),
      { "tournament-a": ["ADMIN"], "tournament-b": ["JUDGE"] }
    );

    const outsider = await handlers.listTournaments(
      request("/api/tournaments", "outsider")
    );
    assert.equal(outsider.status, 200);
    assert.deepEqual(await json(outsider), []);
  }));

test("ADMIN reads are tournament-scoped and return only current UI fields", () =>
  fixture(async ({ handlers, request }) => {
    const teamsResponse = await handlers.listTeams(
      request("/api/teams?tournamentId=tournament-a", "admin-a")
    );
    const teams = (await json(teamsResponse)) as Array<Record<string, unknown>>;
    assert.equal(teamsResponse.status, 200);
    assert.deepEqual(teams.map((team) => team.id), ["team-a1", "team-a2"]);
    assert.deepEqual(Object.keys(teams[0]).sort(), [
      "id",
      "members",
      "name",
      "teamNumber",
    ]);
    const embeddedMember = (teams[0].members as Array<Record<string, unknown>>)[0];
    assert.deepEqual(Object.keys(embeddedMember).sort(), ["id", "name"]);

    const membersResponse = await handlers.listTeamMembers(
      request("/api/team-members?teamId=team-a1", "admin-a")
    );
    const members = (await json(membersResponse)) as Array<Record<string, unknown>>;
    assert.equal(membersResponse.status, 200);
    assert.deepEqual(Object.keys(members[0]).sort(), [
      "id",
      "name",
      "preferredRole",
    ]);
    assert.equal("notes" in members[0], false);

    const pairingsResponse = await handlers.listPairings(
      request("/api/pairings?tournamentId=tournament-a", "admin-a")
    );
    const pairings = (await json(pairingsResponse)) as Array<Record<string, unknown>>;
    assert.equal(pairingsResponse.status, 200);
    assert.deepEqual(pairings.map((pairing) => pairing.id), [
      "pairing-a",
      "pairing-other-a",
    ]);
    assert.deepEqual(
      Object.keys(pairings[0].prosecutionTeam as Record<string, unknown>).sort(),
      ["id", "name", "teamNumber"]
    );
    assert.deepEqual(Object.keys(pairings[0]).sort(), [
      "defenseAllLossPenalty",
      "defenseId",
      "defenseTeam",
      "id",
      "presidingJudgeName",
      "prosecutionAllLossPenalty",
      "prosecutionId",
      "prosecutionTeam",
      "room",
      "roundNumber",
      "scoringJudgeNames",
    ]);

    const ballotListResponse = await handlers.listBallots(
      request("/api/ballots?tournamentId=tournament-a", "admin-a")
    );
    const ballots = (await json(ballotListResponse)) as Array<Record<string, unknown>>;
    assert.equal(ballotListResponse.status, 200);
    assert.deepEqual(
      ballots.map((ballot) => ballot.id).sort(),
      ["ballot-a", "championship-ballot-a"]
    );
    assert.equal("scores" in ballots[0], false);
    assert.equal("pairing" in ballots[0], false);
    assert.deepEqual(Object.keys(ballots[0]).sort(), [
      "defenseTotal",
      "id",
      "judgeName",
      "lifecycleStatus",
      "margin",
      "pairingId",
      "prosecutionTotal",
      "provenance",
      "revisionNumber",
      "submitted",
      "winnerTeamId",
    ]);

    const ballotDetailResponse = await handlers.listBallots(
      request("/api/ballots?id=ballot-a", "admin-a")
    );
    const ballotDetail = (await json(ballotDetailResponse)) as Record<string, unknown>;
    assert.equal(ballotDetailResponse.status, 200);
    assert.equal("generalComments" in ballotDetail, false);
    assert.equal(ballotDetail.submitted, true);
    assert.equal(ballotDetail.lifecycleStatus, "SUBMITTED");
    assert.equal(ballotDetail.provenance, "ADMIN_PAPER");
    assert.equal(ballotDetail.revisionNumber, 0);
    assert.deepEqual(ballotDetail.revisionHistory, []);
    assert.equal(
      (ballotDetail.scores as Array<Record<string, unknown>>)[0].comment,
      "private score note"
    );
    assert.deepEqual(ballotDetail.pairing, { tournamentId: "tournament-a" });

    const standingsResponse = await handlers.getStandings(
      request("/api/standings?tournamentId=tournament-a", "admin-a")
    );
    const standings = (await json(standingsResponse)) as Record<string, unknown>;
    assert.equal(standingsResponse.status, 200);
    assert.equal((standings.tournament as Record<string, unknown>).id, "tournament-a");
    assert.ok(Array.isArray(standings.standings));

    const awardsResponse = await handlers.getAwards(
      request("/api/awards?tournamentId=tournament-a", "admin-a")
    );
    const awards = (await json(awardsResponse)) as Array<Record<string, unknown>>;
    assert.equal(awardsResponse.status, 200);
    assert.deepEqual(awards.map((award) => award.studentName), ["Student A"]);

    const championshipResponse = await handlers.getChampionship(
      request("/api/championship?tournamentId=tournament-a", "admin-a")
    );
    const championship = (await json(championshipResponse)) as Record<string, unknown>;
    assert.equal(championshipResponse.status, 200);
    assert.deepEqual(
      (championship.teams as Array<Record<string, unknown>>).map((team) => team.id),
      ["team-a1", "team-a2"]
    );
    assert.equal(
      "createdAt" in
        ((championship.pairing as Record<string, unknown>).ballots as Array<Record<string, unknown>>)[0],
      false
    );
    assert.deepEqual(
      Object.keys(championship.pairing as Record<string, unknown>).sort(),
      ["ballots", "defenseId", "id", "prosecutionId"]
    );
    assert.deepEqual(
      Object.keys(
        ((championship.pairing as Record<string, unknown>).ballots as Array<
          Record<string, unknown>
        >)[0]
      ).sort(),
      [
        "defenseTotal",
        "id",
        "judgeName",
        "lifecycleStatus",
        "prosecutionTotal",
        "provenance",
        "revisionNumber",
        "scores",
        "submitted",
        "winnerTeamId",
      ]
    );

    const rosterResponse = await handlers.getRoster(
      request(
        "/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P",
        "admin-a"
      )
    );
    const roster = (await json(rosterResponse)) as Array<Record<string, unknown>>;
    assert.equal(rosterResponse.status, 200);
    assert.deepEqual(Object.keys(roster[0]).sort(), [
      "memberId",
      "role",
      "witnessSlot",
    ]);
    assert.equal("member" in roster[0], false);

    for (const response of [
      teamsResponse,
      membersResponse,
      pairingsResponse,
      ballotListResponse,
      ballotDetailResponse,
      standingsResponse,
      awardsResponse,
      championshipResponse,
      rosterResponse,
    ]) {
      assertPrivate(response);
    }
  }));

test("exports contain only the authorized tournament and remain private", () =>
  fixture(async ({ handlers, request }) => {
    const ballotsResponse = await handlers.exportBallots(
      request("/api/export/ballots?tournamentId=tournament-a", "admin-a")
    );
    const ballotsCsv = await ballotsResponse.text();
    assert.equal(ballotsResponse.status, 200);
    assert.match(ballotsCsv, /ballot-a/);
    assert.doesNotMatch(ballotsCsv, /ballot-b|ballot-c|Judge B|Judge C/);
    assertPrivate(ballotsResponse);

    const standingsResponse = await handlers.exportStandings(
      request("/api/export/standings?tournamentId=tournament-a", "admin-a")
    );
    const standingsCsv = await standingsResponse.text();
    assert.equal(standingsResponse.status, 200);
    assert.match(standingsCsv, /"101"/);
    assert.doesNotMatch(standingsCsv, /"201"|"301"/);
    assertPrivate(standingsResponse);
  }));

test("scoring projections exclude draft and reopened ballots", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.ballot.createMany({
      data: [
        {
          id: "draft-ballot-a",
          pairingId: "pairing-a",
          judgeName: "Draft Judge",
          lifecycleStatus: "DRAFT",
          submitted: false,
        },
        {
          id: "reopened-ballot-a",
          pairingId: "pairing-a",
          judgeName: "Reopened Judge",
          prosecutionTotal: 100,
          defenseTotal: 0,
          winnerTeamId: "team-a1",
          margin: 100,
          lifecycleStatus: "REOPENED",
          submitted: false,
        },
        {
          id: "reopened-championship-ballot-a",
          pairingId: "championship-a",
          judgeName: "Reopened Final Judge",
          prosecutionTotal: 100,
          defenseTotal: 0,
          winnerTeamId: "team-a1",
          margin: 100,
          lifecycleStatus: "REOPENED",
          submitted: false,
        },
      ],
    });
    await database.awardNomination.create({
      data: {
        id: "draft-award-a",
        ballotId: "draft-ballot-a",
        teamId: "team-a1",
        studentName: "Draft Student",
        category: "attorney",
        side: "P",
        rank: 1,
        points: 5,
      },
    });

    const standingsResponse = await handlers.getStandings(
      request("/api/standings?tournamentId=tournament-a", "admin-a")
    );
    const standings = (await json(standingsResponse)) as Record<string, unknown>;
    const alpha = (standings.standings as Array<Record<string, unknown>>).find(
      (item) => item.teamId === "team-a1"
    );
    assert.ok(alpha);
    assert.equal(alpha.rawWins, 1);
    assert.equal(alpha.PD, 5);

    const awardsResponse = await handlers.getAwards(
      request("/api/awards?tournamentId=tournament-a", "admin-a")
    );
    const awards = (await json(awardsResponse)) as Array<Record<string, unknown>>;
    assert.deepEqual(awards.map((award) => award.studentName), ["Student A"]);

    const exportResponse = await handlers.exportBallots(
      request("/api/export/ballots?tournamentId=tournament-a", "admin-a")
    );
    const csv = await exportResponse.text();
    assert.match(csv, /ballot-a/);
    assert.doesNotMatch(csv, /draft-ballot-a|reopened-ballot-a/);

    const championshipResponse = await handlers.getChampionship(
      request("/api/championship?tournamentId=tournament-a", "admin-a")
    );
    const championship = (await json(championshipResponse)) as Record<string, unknown>;
    const championshipBallots = (
      championship.pairing as Record<string, unknown>
    ).ballots as Array<Record<string, unknown>>;
    assert.deepEqual(
      championshipBallots.map((ballot) => ballot.id),
      ["championship-ballot-a"]
    );
  }));

test("unscoped global lists, wrong roles, and cross-tournament substitutions fail closed", () =>
  fixture(async ({ handlers, request }) => {
    const unscopedBallots = await handlers.listBallots(
      request("/api/ballots", "admin-a")
    );
    const unscopedMembers = await handlers.listTeamMembers(
      request("/api/team-members", "admin-a")
    );
    assert.equal(unscopedBallots.status, 400);
    assert.equal(unscopedMembers.status, 400);
    assert.doesNotMatch(await unscopedBallots.text(), /Judge A|Judge B|Judge C/);
    assert.doesNotMatch(await unscopedMembers.text(), /Member A|Member B|Member C/);

    for (const userId of ["judge-a", "outsider"]) {
      const responses = await Promise.all([
        handlers.listTeams(request("/api/teams?tournamentId=tournament-a", userId)),
        handlers.listTeamMembers(request("/api/team-members?teamId=team-a1", userId)),
        handlers.listPairings(request("/api/pairings?tournamentId=tournament-a", userId)),
        handlers.listBallots(request("/api/ballots?tournamentId=tournament-a", userId)),
        handlers.getStandings(request("/api/standings?tournamentId=tournament-a", userId)),
        handlers.getAwards(request("/api/awards?tournamentId=tournament-a", userId)),
        handlers.exportBallots(request("/api/export/ballots?tournamentId=tournament-a", userId)),
        handlers.exportStandings(request("/api/export/standings?tournamentId=tournament-a", userId)),
        handlers.getChampionship(request("/api/championship?tournamentId=tournament-a", userId)),
        handlers.getRoster(request("/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P", userId)),
      ]);
      for (const response of responses) {
        assert.ok([403, 404].includes(response.status));
        assert.doesNotMatch(
          await response.text(),
          /Tournament A|Alpha|Member A|Judge A|Student A|ballot-a/
        );
      }
    }

    const participantAdminOnlyResponses = await Promise.all([
      handlers.listBallots(request("/api/ballots?tournamentId=tournament-a", "participant-a")),
      handlers.getStandings(request("/api/standings?tournamentId=tournament-a", "participant-a")),
      handlers.getAwards(request("/api/awards?tournamentId=tournament-a", "participant-a")),
      handlers.exportBallots(request("/api/export/ballots?tournamentId=tournament-a", "participant-a")),
      handlers.exportStandings(request("/api/export/standings?tournamentId=tournament-a", "participant-a")),
      handlers.getChampionship(request("/api/championship?tournamentId=tournament-a", "participant-a")),
    ]);
    for (const response of participantAdminOnlyResponses) {
      assert.equal(response.status, 403);
      assert.doesNotMatch(
        await response.text(),
        /Tournament A|Alpha|Member A|Judge A|Student A|ballot-a/
      );
    }

    const idorResponses = await Promise.all([
      handlers.listTeams(request("/api/teams?tournamentId=tournament-b", "admin-a")),
      handlers.listTeamMembers(request("/api/team-members?teamId=team-b1", "admin-a")),
      handlers.listPairings(request("/api/pairings?tournamentId=tournament-b", "admin-a")),
      handlers.listBallots(request("/api/ballots?pairingId=pairing-b", "admin-a")),
      handlers.listBallots(request("/api/ballots?id=ballot-b", "admin-a")),
      handlers.getStandings(request("/api/standings?tournamentId=tournament-b", "admin-a")),
      handlers.getAwards(request("/api/awards?tournamentId=tournament-b", "admin-a")),
      handlers.exportBallots(request("/api/export/ballots?tournamentId=tournament-b", "admin-a")),
      handlers.exportStandings(request("/api/export/standings?tournamentId=tournament-b", "admin-a")),
      handlers.getChampionship(request("/api/championship?tournamentId=tournament-b", "admin-a")),
      handlers.getRoster(request("/api/rosters?pairingId=pairing-b&teamId=team-b1&side=P", "admin-a")),
    ]);
    for (const response of idorResponses) {
      assert.ok([403, 404].includes(response.status));
      assert.doesNotMatch(
        await response.text(),
        /Tournament B|Gamma|Member B|Judge B|Student B|ballot-b/
      );
    }

    const multiRoleB = await handlers.listTeams(
      request("/api/teams?tournamentId=tournament-b", "multi-role")
    );
    assert.equal(multiRoleB.status, 403);
  }));

test("PARTICIPANT reads expose only the claimed Team, its members, its Pairings, and its roster side", () =>
  fixture(async ({ handlers, request }) => {
    const teamsResponse = await handlers.listTeams(
      request("/api/teams?tournamentId=tournament-a", "participant-a")
    );
    assert.equal(teamsResponse.status, 200);
    const teams = (await json(teamsResponse)) as Array<Record<string, unknown>>;
    assert.deepEqual(teams.map((team) => team.id), ["team-a1"]);
    assert.doesNotMatch(JSON.stringify(teams), /team-a2|private-a/);

    const membersResponse = await handlers.listTeamMembers(
      request("/api/team-members?teamId=team-a1", "participant-a")
    );
    assert.equal(membersResponse.status, 200);
    const members = (await json(membersResponse)) as Array<Record<string, unknown>>;
    assert.deepEqual(members.map((member) => member.id), ["member-a"]);
    assert.deepEqual(Object.keys(members[0]).sort(), [
      "id",
      "name",
      "preferredRole",
    ]);

    const pairingsResponse = await handlers.listPairings(
      request("/api/pairings?tournamentId=tournament-a", "participant-a")
    );
    assert.equal(pairingsResponse.status, 200);
    const pairings = (await json(pairingsResponse)) as Array<Record<string, unknown>>;
    assert.deepEqual(pairings.map((pairing) => pairing.id), ["pairing-a"]);
    assert.deepEqual(Object.keys(pairings[0]).sort(), [
      "defenseId",
      "defenseTeam",
      "id",
      "ownSide",
      "prosecutionId",
      "prosecutionTeam",
      "room",
      "roundNumber",
    ]);
    assert.equal(pairings[0].ownSide, "P");
    assert.equal("presidingJudgeName" in pairings[0], false);
    assert.equal("scoringJudgeNames" in pairings[0], false);

    const rosterResponse = await handlers.getRoster(
      request(
        "/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P",
        "participant-a"
      )
    );
    assert.equal(rosterResponse.status, 200);
    assert.deepEqual(await json(rosterResponse), [
      { memberId: "member-a", role: "opening", witnessSlot: null },
    ]);

    for (const path of [
      "/api/team-members?teamId=team-a2",
      "/api/team-members?teamId=team-b1",
      "/api/rosters?pairingId=pairing-a&teamId=team-a2&side=D",
      "/api/rosters?pairingId=pairing-b&teamId=team-b1&side=P",
    ]) {
      const response = path.startsWith("/api/team-members")
        ? await handlers.listTeamMembers(request(path, "participant-a"))
        : await handlers.getRoster(request(path, "participant-a"));
      assert.ok([403, 404].includes(response.status));
      assert.doesNotMatch(await response.text(), /Beta|Gamma|Member B|roster-b/);
    }

    const crossTournamentTeams = await handlers.listTeams(
      request("/api/teams?tournamentId=tournament-b", "participant-a")
    );
    const crossTournamentPairings = await handlers.listPairings(
      request("/api/pairings?tournamentId=tournament-b", "participant-a")
    );
    assert.equal(crossTournamentTeams.status, 403);
    assert.equal(crossTournamentPairings.status, 403);
  }));

test("participant membership and identity changes take effect on the next read", () =>
  fixture(async ({ database, handlers, request }) => {
    const read = () =>
      handlers.listTeams(
        request("/api/teams?tournamentId=tournament-a", "participant-a")
      );
    assert.equal((await read()).status, 200);
    await database.tournamentIdentity.update({
      where: { id: "participant-identity-a" },
      data: { claimedByUserId: null, claimedAt: null },
    });
    assert.equal((await read()).status, 403);
    await database.tournamentIdentity.update({
      where: { id: "participant-identity-a" },
      data: { claimedByUserId: "participant-a", claimedAt: now },
    });
    await database.tournamentRoleGrant.delete({
      where: { membershipId_role: { membershipId: "membership-participant-a", role: "PARTICIPANT" } },
    });
    assert.equal((await read()).status, 403);
  }));

test("participant pairing reads fail closed on an inconsistent opponent tournament", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.pairing.update({
      where: { id: "pairing-a" },
      data: { defenseId: "team-b1" },
    });
    const response = await handlers.listPairings(
      request("/api/pairings?tournamentId=tournament-a", "participant-a")
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await json(response), { error: "AUTHORIZATION_CONFLICT" });
    const roster = await handlers.getRoster(
      request(
        "/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P",
        "participant-a"
      )
    );
    assert.equal(roster.status, 404);
  }));

test("roster reads validate pairing, team, and side as one tournament object", () =>
  fixture(async ({ handlers, request }) => {
    for (const path of [
      "/api/rosters?pairingId=pairing-a&teamId=team-b1&side=P",
      "/api/rosters?pairingId=pairing-a&teamId=team-a2&side=P",
      "/api/rosters?pairingId=pairing-a&teamId=team-a1&side=D",
      "/api/rosters?pairingId=pairing-a&teamId=team-a1&side=X",
    ]) {
      const response = await handlers.getRoster(request(path, "admin-a"));
      assert.ok([400, 404].includes(response.status));
      assert.doesNotMatch(await response.text(), /Member A|Member B/);
    }
  }));

test("membership changes take effect on the next protected read", () =>
  fixture(async ({ database, handlers, request }) => {
    const read = () =>
      handlers.listTeams(
        request("/api/teams?tournamentId=tournament-a", "admin-a")
      );
    assert.equal((await read()).status, 200);
    await database.tournamentRoleGrant.delete({
      where: { membershipId_role: { membershipId: "membership-admin-a", role: "ADMIN" } },
    });
    assert.equal((await read()).status, 403);
    await database.tournamentMembership.delete({
      where: { id: "membership-admin-a" },
    });
    assert.equal((await read()).status, 403);
  }));

test("authentication, membership, resource, and data failures return bounded 503", () =>
  fixture(async ({ database, handlers, request }) => {
    const authenticationFailure = createProtectedTournamentReadHandlers({
      database,
      async authenticateRead() {
        throw new AuthorizationError("SERVICE_UNAVAILABLE");
      },
      now: () => now,
    });
    assert.equal(
      (
        await authenticationFailure.listTeams(
          request("/api/teams?tournamentId=tournament-a", "admin-a")
        )
      ).status,
      503
    );

    const originalMembership = database.tournamentMembership.findUnique;
    database.tournamentMembership.findUnique = (async () => {
      throw new Error("private membership storage failure");
    }) as unknown as typeof database.tournamentMembership.findUnique;
    try {
      const response = await handlers.listTeams(
        request("/api/teams?tournamentId=tournament-a", "admin-a")
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
    } finally {
      database.tournamentMembership.findUnique = originalMembership;
    }

    const originalPairing = database.pairing.findUnique;
    database.pairing.findUnique = (async () => {
      throw new Error("private resource storage failure");
    }) as unknown as typeof database.pairing.findUnique;
    try {
      const response = await handlers.listBallots(
        request("/api/ballots?pairingId=pairing-a", "admin-a")
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
    } finally {
      database.pairing.findUnique = originalPairing;
    }

    const originalTeams = database.team.findMany;
    database.team.findMany = (async () => {
      throw new Error("private data storage failure");
    }) as unknown as typeof database.team.findMany;
    try {
      const response = await handlers.listTeams(
        request("/api/teams?tournamentId=tournament-a", "admin-a")
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
    } finally {
      database.team.findMany = originalTeams;
    }

    const originalIdentities = database.tournamentIdentity.findMany;
    database.tournamentIdentity.findMany = (async () => {
      throw new Error("private participant identity failure");
    }) as typeof database.tournamentIdentity.findMany;
    try {
      const response = await handlers.listTeams(
        request("/api/teams?tournamentId=tournament-a", "participant-a")
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
    } finally {
      database.tournamentIdentity.findMany = originalIdentities;
    }

    const originalAssignments = database.roundRoleAssignment.findMany;
    database.roundRoleAssignment.findMany = (async () => {
      throw new Error("private roster storage failure");
    }) as typeof database.roundRoleAssignment.findMany;
    try {
      const response = await handlers.getRoster(
        request(
          "/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P",
          "participant-a"
        )
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
    } finally {
      database.roundRoleAssignment.findMany = originalAssignments;
    }
  }));

test("Ballot feedback read is ADMIN-only, comments-only, submitted-only, and read-only", () =>
  fixture(async ({ database, handlers, request }) => {
    const path = "/api/ballots/feedback?id=ballot-a";
    // Defense comment, an unassigned historical-style field, and a draft Ballot.
    await database.score.createMany({
      data: [
        { id: "score-a-d", ballotId: "ballot-a", side: "D", category: "closing", value: 6, comment: "defense closing 中文 note" },
        { id: "score-a-empty", ballotId: "ballot-a", side: "P", category: "closing", value: 9, comment: "  " },
      ],
    });
    await database.ballot.create({
      data: { id: "draft-a", pairingId: "pairing-a", judgeName: "Draft Judge", prosecutionTotal: 40, defenseTotal: 41, lifecycleStatus: "DRAFT", submitted: false, generalComments: "draft general" },
    });
    const snapshot = async () =>
      JSON.stringify(
        await database.ballot.findMany({
          orderBy: { id: "asc" },
          include: { scores: { orderBy: { id: "asc" } }, awardNominations: { orderBy: { id: "asc" } }, revisions: true },
        })
      );
    const before = await snapshot();

    const unauthenticated = await handlers.getBallotFeedback(request(path));
    assert.equal(unauthenticated.status, 401);
    assertPrivate(unauthenticated);

    for (const userId of ["admin-b", "judge-a", "participant-a", "outsider"]) {
      const denied = await handlers.getBallotFeedback(request(path, userId));
      assert.ok([403, 404].includes(denied.status), `${userId}: ${denied.status}`);
      assertPrivate(denied);
      assert.doesNotMatch(await denied.text(), /private score note|private comment a|Judge A|Alpha/);
    }

    const response = await handlers.getBallotFeedback(request(path, "admin-a"));
    assert.equal(response.status, 200);
    assertPrivate(response);
    const text = await response.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), [
      "comments",
      "defenseTeam",
      "format",
      "generalComments",
      "isChampionship",
      "judgeName",
      "lifecycleStatus",
      "prosecutionTeam",
      "roleAssignments",
      "roundNumber",
      "tournamentName",
    ]);
    // Scores, totals, winner, margin, and award nominations are never selected.
    assert.doesNotMatch(text, /"value"|Total|winner|margin|award|Student A|"rank"|"points"/i);
    // Whitespace-only comments are omitted; order is not significant.
    const comments = (body.comments as Array<{ side: string; category: string }>)
      .slice()
      .sort((a, b) => `${a.side}:${a.category}`.localeCompare(`${b.side}:${b.category}`));
    assert.deepEqual(comments, [
      { side: "D", category: "closing", slot: null, comment: "defense closing 中文 note" },
      { side: "P", category: "opening", slot: null, comment: "private score note" },
    ]);
    assert.deepEqual(body.roleAssignments, [
      { side: "P", role: "opening", witnessSlot: null, participantName: "Member A" },
    ]);
    assert.equal(body.generalComments, "private comment a");
    assert.equal(body.tournamentName, "Tournament A");
    assert.deepEqual(body.prosecutionTeam, { id: "team-a1", teamNumber: "101", name: "Alpha" });

    const draft = await handlers.getBallotFeedback(request("/api/ballots/feedback?id=draft-a", "admin-a"));
    assert.equal(draft.status, 409);
    assert.deepEqual(await draft.json(), { error: "BALLOT_NOT_SUBMITTED" });

    const missingId = await handlers.getBallotFeedback(request("/api/ballots/feedback", "admin-a"));
    assert.equal(missingId.status, 400);
    const unknown = await handlers.getBallotFeedback(request("/api/ballots/feedback?id=missing", "admin-a"));
    assert.ok([403, 404].includes(unknown.status));

    assert.equal(await snapshot(), before);
  }));
