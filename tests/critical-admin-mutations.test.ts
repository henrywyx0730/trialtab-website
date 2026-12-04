import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { AuthorizationError } from "../lib/authorization/authorization";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createCriticalAdminMutationHandlers } from "../lib/authorization/critical-admin-mutations";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const now = new Date("2031-03-04T05:06:07.000Z");
const origin = "https://numt.example";
const configuration = parseSessionSecurityConfiguration({
  applicationOrigin: origin,
  environment: "test",
});
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 91).toString("base64")}`,
});

type ModuleResolution = {
  shortCircuit?: boolean;
  url: string;
};

const registerModuleHooks = (
  nodeModule as unknown as {
    registerHooks(hooks: {
      resolve(
        specifier: string,
        context: unknown,
        nextResolve: (
          specifier: string,
          context: unknown
        ) => ModuleResolution | Promise<ModuleResolution>
      ): ModuleResolution | Promise<ModuleResolution>;
    }): unknown;
  }
).registerHooks;

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

function scores(prosecution = 40, defense = 35) {
  const values: Array<{
    side: "P" | "D";
    category: string;
    slot: number | null;
    value: number;
  }> = [
    { side: "P", category: "opening", slot: null, value: prosecution },
    { side: "D", category: "opening", slot: null, value: defense },
    { side: "P", category: "closing", slot: null, value: 0 },
    { side: "D", category: "closing", slot: null, value: 0 },
  ];
  for (let slot = 1; slot <= 2; slot += 1) {
    values.push(
      { side: "P", category: "direct_exam", slot, value: 0 },
      { side: "P", category: "witness_direct", slot, value: 0 },
      { side: "P", category: "witness_cross", slot, value: 0 },
      { side: "D", category: "cross_exam", slot, value: 0 },
      { side: "D", category: "direct_exam", slot, value: 0 },
      { side: "D", category: "witness_direct", slot, value: 0 },
      { side: "D", category: "witness_cross", slot, value: 0 },
      { side: "P", category: "cross_exam", slot, value: 0 }
    );
  }
  return values;
}

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-critical-admin-");
  deployCommittedMigrations(process.cwd(), temporary);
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
      { id: "admin-a" },
      { id: "admin-b" },
      { id: "judge-a" },
      { id: "participant-a" },
      { id: "outsider" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      {
        id: "membership-admin-a",
        userId: "admin-a",
        tournamentId: "tournament-a",
        role: "ADMIN",
      },
      {
        id: "membership-admin-b",
        userId: "admin-b",
        tournamentId: "tournament-b",
        role: "ADMIN",
      },
      {
        id: "membership-judge-a",
        userId: "judge-a",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "membership-participant-a",
        userId: "participant-a",
        tournamentId: "tournament-a",
        role: "PARTICIPANT",
      },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
      { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
      { id: "team-a3", tournamentId: "tournament-a", teamNumber: "103" },
      { id: "team-a4", tournamentId: "tournament-a", teamNumber: "104" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202" },
    ],
  });
  await database.teamMember.createMany({
    data: [
      { id: "member-a", teamId: "team-a1", name: "Member A" },
      { id: "member-b", teamId: "team-b1", name: "Member B" },
    ],
  });
  await database.pairing.createMany({
    data: [
      {
        id: "pairing-a",
        tournamentId: "tournament-a",
        roundNumber: 1,
        prosecutionId: "team-a1",
        defenseId: "team-a2",
      },
      {
        id: "pairing-a-delete",
        tournamentId: "tournament-a",
        roundNumber: 2,
        prosecutionId: "team-a3",
        defenseId: "team-a4",
      },
      {
        id: "pairing-b",
        tournamentId: "tournament-b",
        roundNumber: 1,
        prosecutionId: "team-b1",
        defenseId: "team-b2",
      },
      {
        id: "championship-a",
        tournamentId: "tournament-a",
        roundNumber: 5,
        prosecutionId: "team-a1",
        defenseId: "team-a2",
        isChampionship: true,
      },
      {
        id: "championship-b",
        tournamentId: "tournament-b",
        roundNumber: 5,
        prosecutionId: "team-b1",
        defenseId: "team-b2",
        isChampionship: true,
      },
    ],
  });
  await database.ballot.createMany({
    data: [
      {
        id: "ballot-a",
        pairingId: "pairing-a",
        judgeName: "Judge A",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
      },
      {
        id: "ballot-b",
        pairingId: "pairing-b",
        judgeName: "Judge B",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
      },
      {
        id: "championship-ballot-a",
        pairingId: "championship-a",
        judgeName: "Final Judge A",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
      },
      {
        id: "championship-ballot-b",
        pairingId: "championship-b",
        judgeName: "Final Judge B",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
      },
    ],
  });
  await database.score.createMany({
    data: [
      {
        id: "score-a",
        ballotId: "ballot-a",
        side: "P",
        category: "opening",
        value: 8,
      },
      {
        id: "score-b",
        ballotId: "ballot-b",
        side: "P",
        category: "opening",
        value: 7,
      },
      {
        id: "score-final-a",
        ballotId: "championship-ballot-a",
        side: "P",
        category: "opening",
        value: 9,
      },
      {
        id: "score-final-b",
        ballotId: "championship-ballot-b",
        side: "P",
        category: "opening",
        value: 6,
      },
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
  const handlers = createCriticalAdminMutationHandlers({
    database,
    authenticateMutation: authorization.authenticateMutation,
    now: () => now,
  });

  function request(input: {
    method: "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    body?: unknown;
    userId?: string;
    csrf?: "VALID" | "INVALID" | "MISSING";
    requestOrigin?: string;
    fetchSite?: string;
    contentType?: string;
  }) {
    const headers = new Headers();
    headers.set("origin", input.requestOrigin ?? origin);
    headers.set("sec-fetch-site", input.fetchSite ?? "same-origin");
    headers.set("content-type", input.contentType ?? "application/json");
    if (input.userId) {
      const session = issued.get(input.userId);
      assert.ok(session);
      headers.set(
        "cookie",
        `${configuration.cookieName}=${session.token}`
      );
      if (input.csrf !== "MISSING") {
        headers.set(
          "x-numt-csrf",
          input.csrf === "INVALID"
            ? "invalid"
            : createSessionCsrfToken(session.session.id, csrfKeyring)
        );
      }
    }
    return new Request(`${origin}${input.path}`, {
      method: input.method,
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    });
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

async function body(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

test("every critical mutation family rejects a missing modern Session before writing", () =>
  fixture(async ({ database, handlers, request }) => {
    const before = {
      tournaments: await database.tournament.count(),
      teams: await database.team.count(),
      members: await database.teamMember.count(),
      pairings: await database.pairing.count(),
      ballots: await database.ballot.count(),
      scores: await database.score.count(),
    };
    const cases = [
      handlers.createTournament(
        request({ method: "POST", path: "/api/tournaments", body: { name: "X", rounds: 4 } })
      ),
      handlers.createTeam(
        request({ method: "POST", path: "/api/teams", body: { tournamentId: "tournament-a", teamNumber: "999" } })
      ),
      handlers.updateTeam(
        request({ method: "PATCH", path: "/api/teams", body: { id: "team-a1", name: "Changed" } })
      ),
      handlers.createTeamMember(
        request({ method: "POST", path: "/api/team-members", body: { teamId: "team-a1", name: "New" } })
      ),
      handlers.createPairing(
        request({ method: "POST", path: "/api/pairings", body: { tournamentId: "tournament-a", roundNumber: 3, prosecutionId: "team-a3", defenseId: "team-a4" } })
      ),
      handlers.updatePairing(
        request({ method: "PATCH", path: "/api/pairings", body: { id: "pairing-a", room: "Changed" } })
      ),
      handlers.deletePairing(
        request({ method: "DELETE", path: "/api/pairings?id=pairing-a-delete" })
      ),
      handlers.createBallot(
        request({ method: "POST", path: "/api/ballots", body: { pairingId: "pairing-a", judgeName: "New", scores: scores() } })
      ),
      handlers.updateBallot(
        request({ method: "PATCH", path: "/api/ballots", body: { ballotId: "ballot-a", judgeName: "Changed", scores: scores() } })
      ),
      handlers.deleteBallot(
        request({ method: "DELETE", path: "/api/ballots?id=ballot-a" })
      ),
      handlers.saveChampionship(
        request({ method: "POST", path: "/api/championship", body: { tournamentId: "tournament-a", prosecutionId: "team-a1", defenseId: "team-a2" } })
      ),
      handlers.saveChampionshipBallot(
        request({ method: "PUT", path: "/api/championship", body: { pairingId: "championship-a", judgeName: "Changed", scores: scores(), ballotId: "championship-ballot-a" } })
      ),
      handlers.deleteChampionshipBallot(
        request({ method: "DELETE", path: "/api/championship?ballotId=championship-ballot-a" })
      ),
    ];

    for (const operation of cases) {
      assert.equal((await operation).status, 401);
    }
    assert.deepEqual(
      {
        tournaments: await database.tournament.count(),
        teams: await database.team.count(),
        members: await database.teamMember.count(),
        pairings: await database.pairing.count(),
        ballots: await database.ballot.count(),
        scores: await database.score.count(),
      },
      before
    );
  }));

test("shared mutation security rejects CSRF, Origin, Fetch Metadata, content type, and oversized bodies", () =>
  fixture(async ({ database, handlers, request }) => {
    const attempts = [
      request({ method: "POST", path: "/api/teams", userId: "admin-a", csrf: "MISSING", body: { tournamentId: "tournament-a", teamNumber: "901" } }),
      request({ method: "POST", path: "/api/teams", userId: "admin-a", csrf: "INVALID", body: { tournamentId: "tournament-a", teamNumber: "902" } }),
      request({ method: "POST", path: "/api/teams", userId: "admin-a", requestOrigin: "https://attacker.example", body: { tournamentId: "tournament-a", teamNumber: "903" } }),
      request({ method: "POST", path: "/api/teams", userId: "admin-a", fetchSite: "cross-site", body: { tournamentId: "tournament-a", teamNumber: "904" } }),
      request({ method: "POST", path: "/api/teams", userId: "admin-a", contentType: "text/plain", body: { tournamentId: "tournament-a", teamNumber: "905" } }),
    ];
    for (const attempted of attempts) {
      assert.equal((await handlers.createTeam(attempted)).status, 403);
    }

    const oversized = await handlers.createTeam(
      request({
        method: "POST",
        path: "/api/teams",
        userId: "admin-a",
        body: {
          tournamentId: "tournament-a",
          teamNumber: "906",
          name: "x".repeat(40_000),
        },
      })
    );
    assert.equal(oversized.status, 413);
    assert.equal(await database.team.count({ where: { teamNumber: { startsWith: "90" } } }), 0);
  }));

test("JUDGE, PARTICIPANT, and no-membership users cannot use any ADMIN mutation family", () =>
  fixture(async ({ database, handlers, request }) => {
    const families = [
      (userId: string) => handlers.createTeam(request({ method: "POST", path: "/api/teams", userId, body: { tournamentId: "tournament-a", teamNumber: `role-${userId}` } })),
      (userId: string) => handlers.createTeamMember(request({ method: "POST", path: "/api/team-members", userId, body: { teamId: "team-a1", name: `role-${userId}` } })),
      (userId: string) => handlers.updatePairing(request({ method: "PATCH", path: "/api/pairings", userId, body: { id: "pairing-a", room: `role-${userId}` } })),
      (userId: string) => handlers.updateBallot(request({ method: "PATCH", path: "/api/ballots", userId, body: { ballotId: "ballot-a", judgeName: `role-${userId}`, scores: scores() } })),
      (userId: string) => handlers.saveChampionshipBallot(request({ method: "PUT", path: "/api/championship", userId, body: { pairingId: "championship-a", ballotId: "championship-ballot-a", judgeName: `role-${userId}`, scores: scores() } })),
    ];

    for (const userId of ["judge-a", "participant-a", "outsider"]) {
      for (const family of families) {
        const response = await family(userId);
        assert.ok([403, 404].includes(response.status));
      }
    }
    assert.equal((await database.pairing.findUniqueOrThrow({ where: { id: "pairing-a" } })).room, null);
    assert.equal((await database.ballot.findUniqueOrThrow({ where: { id: "ballot-a" } })).judgeName, "Judge A");
  }));

test("stored resource ownership blocks cross-tournament IDOR for every existing-resource family", () =>
  fixture(async ({ database, handlers, request }) => {
    const responses = [
      await handlers.updateTeam(request({ method: "PATCH", path: "/api/teams", userId: "admin-a", body: { id: "team-b1", name: "Stolen" } })),
      await handlers.createTeamMember(request({ method: "POST", path: "/api/team-members", userId: "admin-a", body: { teamId: "team-b1", name: "Stolen" } })),
      await handlers.updatePairing(request({ method: "PATCH", path: "/api/pairings", userId: "admin-a", body: { id: "pairing-b", room: "Stolen" } })),
      await handlers.deletePairing(request({ method: "DELETE", path: "/api/pairings?id=pairing-b", userId: "admin-a" })),
      await handlers.updateBallot(request({ method: "PATCH", path: "/api/ballots", userId: "admin-a", body: { ballotId: "ballot-b", judgeName: "Stolen", scores: scores() } })),
      await handlers.deleteBallot(request({ method: "DELETE", path: "/api/ballots?id=ballot-b", userId: "admin-a" })),
      await handlers.saveChampionshipBallot(request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-b", ballotId: "championship-ballot-b", judgeName: "Stolen", scores: scores() } })),
      await handlers.saveChampionshipBallot(request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-a", ballotId: "championship-ballot-b", judgeName: "Mixed stolen", scores: scores() } })),
      await handlers.saveChampionshipBallot(request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-b", ballotId: "championship-ballot-a", judgeName: "Mixed stolen", scores: scores() } })),
      await handlers.deleteChampionshipBallot(request({ method: "DELETE", path: "/api/championship?ballotId=championship-ballot-b", userId: "admin-a" })),
    ];
    responses.forEach((response) => assert.equal(response.status, 404));
    assert.equal((await database.team.findUniqueOrThrow({ where: { id: "team-b1" } })).name, null);
    assert.equal(await database.teamMember.count({ where: { teamId: "team-b1" } }), 1);
    assert.equal((await database.pairing.findUniqueOrThrow({ where: { id: "pairing-b" } })).room, null);
    assert.equal((await database.ballot.findUniqueOrThrow({ where: { id: "ballot-b" } })).judgeName, "Judge B");
    assert.equal(await database.ballot.count({ where: { id: "championship-ballot-b" } }), 1);
  }));

test("Pairing and Championship creation reject cross-tournament related Team IDs", () =>
  fixture(async ({ database, handlers, request }) => {
    const pairing = await handlers.createPairing(
      request({
        method: "POST",
        path: "/api/pairings",
        userId: "admin-a",
        body: {
          tournamentId: "tournament-a",
          roundNumber: 3,
          prosecutionId: "team-a3",
          defenseId: "team-b1",
        },
      })
    );
    const championship = await handlers.saveChampionship(
      request({
        method: "POST",
        path: "/api/championship",
        userId: "admin-a",
        body: {
          tournamentId: "tournament-a",
          prosecutionId: "team-a1",
          defenseId: "team-b1",
        },
      })
    );
    assert.equal(pairing.status, 404);
    assert.equal(championship.status, 404);
    assert.equal(await database.pairing.count({ where: { tournamentId: "tournament-a" } }), 3);
  }));

test("ADMIN mutations preserve team, pairing, All Loss, and TeamMember behavior", () =>
  fixture(async ({ database, handlers, request }) => {
    const createdTeamResponse = await handlers.createTeam(
      request({ method: "POST", path: "/api/teams", userId: "admin-a", body: { tournamentId: "tournament-a", teamNumber: "105", name: "Five" } })
    );
    assert.equal(createdTeamResponse.status, 200);
    const createdTeam = (await body(createdTeamResponse)) as { id: string };
    assert.equal((await handlers.updateTeam(request({ method: "PATCH", path: "/api/teams", userId: "admin-a", body: { id: createdTeam.id, name: "Renamed" } }))).status, 200);
    assert.equal((await handlers.createTeamMember(request({ method: "POST", path: "/api/team-members", userId: "admin-a", body: { teamId: createdTeam.id, name: "Student", preferredRole: "Attorney", notes: "note" } }))).status, 200);

    const createdPairingResponse = await handlers.createPairing(
      request({ method: "POST", path: "/api/pairings", userId: "admin-a", body: { tournamentId: "tournament-a", roundNumber: 3, prosecutionId: "team-a3", defenseId: createdTeam.id, room: "301" } })
    );
    assert.equal(createdPairingResponse.status, 200);
    const createdPairing = (await body(createdPairingResponse)) as { id: string };
    const updated = await handlers.updatePairing(
      request({ method: "PATCH", path: "/api/pairings", userId: "admin-a", body: { id: createdPairing.id, allLossPenalty: true, room: "302", presidingJudgeName: "Metadata only", scoringJudgeNames: "Also metadata" } })
    );
    assert.equal(updated.status, 200);
    const stored = await database.pairing.findUniqueOrThrow({ where: { id: createdPairing.id } });
    assert.equal(stored.prosecutionAllLossPenalty, true);
    assert.equal(stored.defenseAllLossPenalty, true);
    assert.equal(stored.room, "302");
    assert.equal((await handlers.deletePairing(request({ method: "DELETE", path: `/api/pairings?id=${createdPairing.id}`, userId: "admin-a" }))).status, 200);
  }));

test("Team numbers are trimmed, required, and unique within one tournament", () =>
  fixture(async ({ database, handlers, request }) => {
    const create = (userId: string, tournamentId: string, teamNumber: unknown) =>
      handlers.createTeam(
        request({ method: "POST", path: "/api/teams", userId, body: { tournamentId, teamNumber } })
      );
    const trimmed = await create("admin-a", "tournament-a", " 105 ");
    assert.equal(trimmed.status, 200);
    assert.equal(((await body(trimmed)) as { teamNumber: string }).teamNumber, "105");

    for (const duplicate of ["105", " 105", "101"]) {
      const response = await create("admin-a", "tournament-a", duplicate);
      assert.equal(response.status, 409, duplicate);
      assert.deepEqual(await body(response), { error: "MUTATION_CONFLICT" });
    }
    for (const invalid of ["", "   ", {}, [], null, true]) {
      assert.equal((await create("admin-a", "tournament-a", invalid)).status, 400);
    }
    assert.equal(
      await database.team.count({ where: { tournamentId: "tournament-a", teamNumber: "105" } }),
      1
    );
    // The same number in another tournament is a different team.
    assert.equal((await create("admin-b", "tournament-b", "101")).status, 200);
  }));

test("Pairing rounds must be whole rounds within the tournament", () =>
  fixture(async ({ database, handlers, request }) => {
    const before = await database.pairing.count();
    const create = (roundNumber: unknown) =>
      handlers.createPairing(
        request({
          method: "POST",
          path: "/api/pairings",
          userId: "admin-a",
          body: { tournamentId: "tournament-a", roundNumber, prosecutionId: "team-a3", defenseId: "team-a1" },
        })
      );
    for (const invalid of [2.5, 0, -1, 5, 99, "abc", "3", null, Number.NaN]) {
      const response = await create(invalid);
      assert.equal(response.status, 400, String(invalid));
      assert.deepEqual(await body(response), { error: "INVALID_REQUEST" });
    }
    assert.equal(await database.pairing.count(), before);
    assert.equal((await create(4)).status, 200);
  }));

test("rematches are rejected whichever round is entered first", () =>
  fixture(async ({ handlers, request }) => {
    const create = (roundNumber: number, prosecutionId: string, defenseId: string) =>
      handlers.createPairing(
        request({
          method: "POST",
          path: "/api/pairings",
          userId: "admin-a",
          body: { tournamentId: "tournament-a", roundNumber, prosecutionId, defenseId },
        })
      );
    assert.equal((await create(4, "team-a1", "team-a3")).status, 200);
    const earlierRound = await create(3, "team-a3", "team-a1");
    assert.equal(earlierRound.status, 409);
    assert.deepEqual(await body(earlierRound), { error: "MUTATION_CONFLICT" });
    // Round 1 already has Team 101 v Team 102.
    assert.equal((await create(3, "team-a2", "team-a1")).status, 409);
    assert.equal((await create(3, "team-a2", "team-a3")).status, 200);
  }));

test("a pairing with Judge assignments or roster rows cannot be deleted", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judge.create({
      data: { id: "judge-delete-guard", tournamentId: "tournament-a", name: "Guard Judge", accessCode: "guard-judge" },
    });
    await database.judgeAssignment.create({
      data: { id: "assignment-delete-guard", pairingId: "pairing-a-delete", judgeId: "judge-delete-guard", position: "PRESIDING", status: "assigned" },
    });
    const response = await handlers.deletePairing(
      request({ method: "DELETE", path: "/api/pairings?id=pairing-a-delete", userId: "admin-a" })
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await body(response), { error: "MUTATION_CONFLICT" });
    assert.ok(await database.pairing.findUnique({ where: { id: "pairing-a-delete" } }));
  }));

test("finals are created and edited only through the Championship workflow", () =>
  fixture(async ({ database, handlers, request }) => {
    const finalsBefore = await database.pairing.count({ where: { isChampionship: true } });
    const created = await handlers.createPairing(
      request({
        method: "POST",
        path: "/api/pairings",
        userId: "admin-a",
        body: { tournamentId: "tournament-a", roundNumber: 4, prosecutionId: "team-a3", defenseId: "team-a4", isChampionship: true, allLossPenalty: true },
      })
    );
    assert.equal(created.status, 400);
    assert.deepEqual(await body(created), { error: "INVALID_REQUEST" });
    assert.equal(await database.pairing.count({ where: { isChampionship: true } }), finalsBefore);

    const edited = await handlers.updatePairing(
      request({ method: "PATCH", path: "/api/pairings", userId: "admin-a", body: { id: "championship-a", allLossPenalty: true, room: "Elsewhere" } })
    );
    assert.equal(edited.status, 409);
    assert.deepEqual(await body(edited), { error: "MUTATION_CONFLICT" });
    const final = await database.pairing.findUniqueOrThrow({ where: { id: "championship-a" } });
    assert.equal(final.prosecutionAllLossPenalty, false);
    assert.equal(final.defenseAllLossPenalty, false);
    assert.notEqual(final.room, "Elsewhere");
  }));

test("a tournament with two finals fails closed instead of choosing one", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.pairing.create({
      data: { id: "championship-a-duplicate", tournamentId: "tournament-a", roundNumber: 5, prosecutionId: "team-a3", defenseId: "team-a4", isChampionship: true },
    });
    const ballotsBefore = await database.ballot.count();

    const saved = await handlers.saveChampionship(
      request({ method: "POST", path: "/api/championship", userId: "admin-a", body: { tournamentId: "tournament-a", prosecutionId: "team-a1", defenseId: "team-a2" } })
    );
    assert.equal(saved.status, 409);
    assert.deepEqual(await body(saved), { error: "CHAMPIONSHIP_CONFLICT" });

    const ballot = await handlers.saveChampionshipBallot(
      request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-a", judgeName: "Blocked Final Judge", scores: scores(10, 9) } })
    );
    assert.equal(ballot.status, 409);
    assert.deepEqual(await body(ballot), { error: "CHAMPIONSHIP_CONFLICT" });
    assert.equal(await database.ballot.count(), ballotsBefore);
    assert.equal(await database.pairing.count({ where: { tournamentId: "tournament-a", isChampionship: true } }), 2);
  }));

test("concurrent finalist saves leave exactly one final", () =>
  fixture(async ({ database, handlers, request }) => {
    // Start tournament-b with no final.
    const finalBallots = { ballot: { pairingId: "championship-b" } };
    await database.score.deleteMany({ where: finalBallots });
    await database.awardNomination.deleteMany({ where: finalBallots });
    await database.ballotRevision.deleteMany({ where: finalBallots });
    await database.ballot.deleteMany({ where: { pairingId: "championship-b" } });
    await database.judgeAssignment.deleteMany({ where: { pairingId: "championship-b" } });
    await database.pairing.delete({ where: { id: "championship-b" } });
    const save = (prosecutionId: string, defenseId: string) =>
      handlers.saveChampionship(
        request({ method: "POST", path: "/api/championship", userId: "admin-b", body: { tournamentId: "tournament-b", prosecutionId, defenseId } })
      );
    const responses = await Promise.all([save("team-b1", "team-b2"), save("team-b2", "team-b1")]);
    assert.deepEqual(responses.map(({ status }) => status), [200, 200]);
    assert.equal(await database.pairing.count({ where: { tournamentId: "tournament-b", isChampionship: true } }), 1);
  }));

// On PostgreSQL the default isolation (Read Committed) let concurrent requests
// pass the same duplicate check and all insert (B.8.1). SQLite cannot reproduce
// that race, so this pins the protection: Serializable, retried, and a bounded
// 409 once retries are exhausted.
test("team, pairing and finalist creation retry Serializable conflicts, then return 409", async () => {
  const cases = [
    { handler: "createTeam", body: { tournamentId: "tournament-a", teamNumber: "999" } },
    { handler: "createPairing", body: { tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-a1", defenseId: "team-a2" } },
    { handler: "saveChampionship", body: { tournamentId: "tournament-a", prosecutionId: "team-a1", defenseId: "team-a2" } },
  ] as const;
  for (const { handler, body: input } of cases) {
    const isolationLevels: unknown[] = [];
    const handlers = createCriticalAdminMutationHandlers({
      database: {
        async $transaction(_operation: unknown, options?: { isolationLevel?: string }) {
          isolationLevels.push(options?.isolationLevel);
          throw Object.assign(new Error("write conflict"), { code: "P2034" });
        },
      } as unknown as PrismaClient,
      async authenticateMutation() {
        return { userId: "admin-a", sessionId: "session-a" };
      },
      now: () => now,
    });
    const response = await handlers[handler](
      new Request(`${origin}/api/test`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      })
    );
    assert.equal(response.status, 409, handler);
    assert.deepEqual(await body(response), { error: "CONCURRENT_MODIFICATION" }, handler);
    assert.deepEqual(isolationLevels, ["Serializable", "Serializable", "Serializable"], handler);
  }
});

test("ADMIN ballot mutations preserve scoring and atomically replace child rows", () =>
  fixture(async ({ database, handlers, request }) => {
    const createdResponse = await handlers.createBallot(
      request({ method: "POST", path: "/api/ballots", userId: "admin-a", body: { pairingId: "pairing-a", judgeName: "Paper Judge", scores: scores(9, 7), awardNominations: [{ category: "attorney", side: "P", rank: 1, studentName: "Student" }] } })
    );
    assert.equal(createdResponse.status, 200);
    const created = (await body(createdResponse)) as { id: string };
    const stored = await database.ballot.findUniqueOrThrow({ where: { id: created.id }, include: { scores: true, awardNominations: true } });
    assert.equal(stored.prosecutionTotal, 9);
    assert.equal(stored.defenseTotal, 7);
    assert.equal(stored.winnerTeamId, "team-a1");
    assert.equal(stored.provenance, "ADMIN_PAPER");
    assert.equal(stored.lifecycleStatus, "SUBMITTED");
    assert.equal(stored.submitted, true);
    assert.equal(stored.judgeAssignmentId, null);
    assert.equal(stored.awardNominations[0].points, 5);
    assert.equal(
      await database.ballotRevision.count({ where: { ballotId: created.id } }),
      1
    );

    const unaudited = await handlers.updateBallot(
      request({ method: "PATCH", path: "/api/ballots", userId: "admin-a", body: { ballotId: created.id, judgeName: "Unaudited", scores: scores(6, 8), awardNominations: [] } })
    );
    assert.equal(unaudited.status, 400);

    const updated = await handlers.updateBallot(
      request({ method: "PATCH", path: "/api/ballots", userId: "admin-a", body: { ballotId: created.id, expectedRevisionNumber: 1, reason: "Corrected from the signed paper ballot", judgeName: "Corrected", scores: scores(6, 8), awardNominations: [] } })
    );
    assert.equal(updated.status, 200);
    const corrected = await database.ballot.findUniqueOrThrow({ where: { id: created.id }, include: { scores: true, awardNominations: true } });
    assert.equal(corrected.winnerTeamId, "team-a2");
    assert.equal(corrected.provenance, "ADMIN_PAPER");
    assert.equal(corrected.lifecycleStatus, "SUBMITTED");
    assert.equal(corrected.scores.length, 20);
    assert.equal(corrected.awardNominations.length, 0);
    const correction = await database.ballotRevision.findFirstOrThrow({
      where: { ballotId: created.id, action: "CORRECTED" },
    });
    assert.equal(correction.revisionNumber, 2);
    assert.equal(correction.reason, "Corrected from the signed paper ballot");
    const correctionSnapshot = JSON.parse(correction.snapshotJson);
    assert.equal(correctionSnapshot.before.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(correctionSnapshot.after.ballot.lifecycleStatus, "SUBMITTED");
    const deletion = await handlers.deleteBallot(
      request({
        method: "DELETE",
        path: `/api/ballots?id=${created.id}`,
        userId: "admin-a",
      })
    );
    assert.equal(deletion.status, 409);
    assert.deepEqual(await body(deletion), { error: "COMMITTED_HISTORY" });
    assert.equal(await database.ballot.count({ where: { id: created.id } }), 1);
  }));

test("invalid ADMIN correction leaves existing ballot children unchanged", () =>
  fixture(async ({ database, handlers, request }) => {
    const before = await database.score.findMany({ where: { ballotId: "ballot-a" } });
    const response = await handlers.updateBallot(
      request({ method: "PATCH", path: "/api/ballots", userId: "admin-a", body: { ballotId: "ballot-a", expectedRevisionNumber: 0, reason: "Invalid score must not persist", judgeName: "Broken", scores: scores(1e100, 1) } })
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await database.score.findMany({ where: { ballotId: "ballot-a" } }), before);
    assert.equal((await database.ballot.findUniqueOrThrow({ where: { id: "ballot-a" } })).judgeName, "Judge A");
  }));

test("ADMIN reopening is reasoned, revision-checked, and scoped to one online Ballot", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judge.create({
      data: {
        id: "operational-judge-a",
        tournamentId: "tournament-a",
        name: "Operational Judge A",
        accessCode: "legacy-operational-a",
      },
    });
    await database.tournamentIdentity.create({
      data: {
        id: "operational-judge-identity-a",
        tournamentId: "tournament-a",
        type: "JUDGE",
        claimedByUserId: "judge-a",
        judgeId: "operational-judge-a",
        claimedAt: now,
      },
    });
    await database.judgeAssignment.create({
      data: {
        id: "online-assignment-a",
        pairingId: "pairing-a",
        judgeId: "operational-judge-a",
        status: "submitted",
      },
    });
    await database.ballot.create({
      data: {
        id: "online-ballot-a",
        pairingId: "pairing-a",
        judgeAssignmentId: "online-assignment-a",
        judgeName: "Operational Judge A",
        provenance: "JUDGE_ONLINE",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
      },
    });
    await database.ballotRevision.create({
      data: {
        id: "online-revision-a",
        ballotId: "online-ballot-a",
        revisionNumber: 1,
        actorUserId: "judge-a",
        actorRole: "JUDGE",
        action: "SUBMITTED",
        lifecycleStatus: "SUBMITTED",
        snapshotJson: JSON.stringify({
          ballot: { id: "online-ballot-a" },
          scores: [],
          awardNominations: [],
        }),
      },
    });

    const missingReason = await handlers.reopenBallot(
      request({
        method: "PUT",
        path: "/api/ballots",
        userId: "admin-a",
        body: {
          ballotId: "online-ballot-a",
          expectedRevisionNumber: 1,
          reason: " ",
        },
      })
    );
    assert.equal(missingReason.status, 400);

    const stale = await handlers.reopenBallot(
      request({
        method: "PUT",
        path: "/api/ballots",
        userId: "admin-a",
        body: {
          ballotId: "online-ballot-a",
          expectedRevisionNumber: 0,
          reason: "Judge requested a correction",
        },
      })
    );
    assert.equal(stale.status, 409);

    const foreign = await handlers.reopenBallot(
      request({
        method: "PUT",
        path: "/api/ballots",
        userId: "admin-b",
        body: {
          ballotId: "online-ballot-a",
          expectedRevisionNumber: 1,
          reason: "Foreign tournament attempt",
        },
      })
    );
    assert.equal(foreign.status, 404);

    const reopened = await handlers.reopenBallot(
      request({
        method: "PUT",
        path: "/api/ballots",
        userId: "admin-a",
        body: {
          ballotId: "online-ballot-a",
          expectedRevisionNumber: 1,
          reason: "Judge requested a correction",
        },
      })
    );
    assert.equal(reopened.status, 200);
    assert.equal((await body(reopened)).lifecycleStatus, "REOPENED");
    assert.equal(
      (
        await database.ballot.findUniqueOrThrow({
          where: { id: "online-ballot-a" },
        })
      ).submitted,
      false
    );
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "online-assignment-a" },
        })
      ).status,
      "assigned"
    );
    assert.equal(
      await database.ballotRevision.count({
        where: { ballotId: "online-ballot-a" },
      }),
      2
    );
    assert.equal(
      (
        await database.ballot.findUniqueOrThrow({ where: { id: "ballot-a" } })
      ).lifecycleStatus,
      "SUBMITTED"
    );
  }));

test("durable Ballot revisions prevent destructive ADMIN deletion", () =>
  fixture(async ({ database, handlers, request }) => {
    const beforeScores = await database.score.findMany({
      where: { ballotId: "ballot-a" },
    });
    await database.ballotRevision.create({
      data: {
        id: "revision-ballot-a",
        ballotId: "ballot-a",
        revisionNumber: 1,
        actorUserId: "admin-a",
        actorRole: "ADMIN",
        action: "CORRECTED",
        lifecycleStatus: "SUBMITTED",
        reason: "Preserve the corrected paper scoring record",
        snapshotJson: JSON.stringify({
          ballot: { judgeName: "Judge A" },
          scores: beforeScores,
          awardNominations: [],
        }),
      },
    });

    const response = await handlers.deleteBallot(
      request({
        method: "DELETE",
        path: "/api/ballots?id=ballot-a",
        userId: "admin-a",
      })
    );

    assert.equal(response.status, 409);
    assert.equal(await database.ballot.count({ where: { id: "ballot-a" } }), 1);
    assert.deepEqual(
      await database.score.findMany({ where: { ballotId: "ballot-a" } }),
      beforeScores
    );
    assert.equal(
      await database.ballotRevision.count({
        where: { id: "revision-ballot-a" },
      }),
      1
    );
  }));

test("ADMIN championship mutations remain scoped and return current championship state", () =>
  fixture(async ({ database, handlers, request }) => {
    const configured = await handlers.saveChampionship(
      request({ method: "POST", path: "/api/championship", userId: "admin-a", body: { tournamentId: "tournament-a", prosecutionId: "team-a1", defenseId: "team-a2", room: "Final Court" } })
    );
    assert.equal(configured.status, 200);
    const saved = await handlers.saveChampionshipBallot(
      request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-a", judgeName: "New Final Judge", scores: scores(10, 9) } })
    );
    assert.equal(saved.status, 200);
    const newBallot = await database.ballot.findFirstOrThrow({ where: { pairingId: "championship-a", judgeName: "New Final Judge" } });
    assert.equal(newBallot.provenance, "ADMIN_PAPER");
    assert.equal(newBallot.lifecycleStatus, "SUBMITTED");
    assert.equal(await database.ballotRevision.count({ where: { ballotId: newBallot.id } }), 1);
    assert.equal((await handlers.deleteChampionshipBallot(request({ method: "DELETE", path: `/api/championship?ballotId=${newBallot.id}`, userId: "admin-a" }))).status, 409);
    assert.equal(await database.ballot.count({ where: { id: newBallot.id } }), 1);
  }));

test("a repeated championship ballot save is refused instead of counting twice", () =>
  fixture(async ({ database, handlers, request }) => {
    const save = () =>
      handlers.saveChampionshipBallot(
        request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-a", judgeName: "New Final Judge", scores: scores(10, 9) } })
      );
    assert.equal((await save()).status, 200);
    const repeated = await save();
    assert.equal(repeated.status, 409);
    assert.deepEqual(await repeated.json(), { error: "DUPLICATE_JUDGE_BALLOT" });
    assert.equal(
      await database.ballot.count({ where: { pairingId: "championship-a", judgeName: "New Final Judge" } }),
      1
    );
  }));

test("ADMIN corrections keep Judge feedback the correction form does not send", () =>
  fixture(async ({ database, handlers, request }) => {
    assert.equal(
      (await handlers.saveChampionshipBallot(
        request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-a", judgeName: "Commenting Judge", scores: scores(10, 9) } })
      )).status,
      200
    );
    const ballot = await database.ballot.findFirstOrThrow({ where: { pairingId: "championship-a", judgeName: "Commenting Judge" } });
    await database.ballot.update({ where: { id: ballot.id }, data: { generalComments: "Strong final." } });
    await database.score.updateMany({ where: { ballotId: ballot.id, category: "opening", side: "P" }, data: { comment: "Clear theory." } });
    await database.awardNomination.create({
      data: { ballotId: ballot.id, teamId: "team-a1", studentName: "Member A", category: "attorney", side: "P", rank: 1, points: 5 },
    });

    // The Championship page sends scores without comments and no awards.
    const championship = await handlers.saveChampionshipBallot(
      request({ method: "PUT", path: "/api/championship", userId: "admin-a", body: { pairingId: "championship-a", ballotId: ballot.id, expectedRevisionNumber: 1, reason: "Score typo", judgeName: "Commenting Judge", scores: scores(9, 9) } })
    );
    assert.equal(championship.status, 200);
    const afterChampionship = await database.ballot.findUniqueOrThrow({
      where: { id: ballot.id },
      include: { scores: true, awardNominations: true },
    });
    assert.equal(afterChampionship.generalComments, "Strong final.");
    assert.equal(afterChampionship.scores.find((score) => score.side === "P" && score.category === "opening")?.comment, "Clear theory.");
    assert.equal(afterChampionship.awardNominations.length, 1);
    // Paper Ballot Entry sends scores and awards but no General Comments.
    const paperEntry = await handlers.updateBallot(
      request({ method: "PUT", path: "/api/ballots", userId: "admin-a", body: { ballotId: ballot.id, expectedRevisionNumber: 2, reason: "Second typo", judgeName: "Commenting Judge", scores: scores(10, 8).map((score) => ({ ...score, comment: score.side === "P" && score.category === "opening" ? "Clear theory." : null })), awardNominations: [{ category: "attorney", side: "P", rank: 1, studentName: "Member A" }] } })
    );
    assert.equal(paperEntry.status, 200);

    const stored = await database.ballot.findUniqueOrThrow({
      where: { id: ballot.id },
      include: { scores: true, awardNominations: true },
    });
    assert.equal(stored.generalComments, "Strong final.");
    assert.equal(stored.scores.find((score) => score.side === "P" && score.category === "opening")?.comment, "Clear theory.");
    assert.equal(stored.awardNominations.length, 1);
    assert.equal(stored.awardNominations[0].studentName, "Member A");
  }));

test("live membership changes take effect on the next mutation without logout", () =>
  fixture(async ({ database, handlers, request }) => {
    async function rename(name: string) {
      return handlers.updateTeam(
        request({ method: "PATCH", path: "/api/teams", userId: "admin-a", body: { id: "team-a1", name } })
      );
    }
    assert.equal((await rename("Allowed")).status, 200);
    await database.tournamentRoleGrant.delete({ where: { membershipId_role: { membershipId: "membership-admin-a", role: "ADMIN" } } });
    await database.tournamentRoleGrant.create({ data: { membershipId: "membership-admin-a", role: "JUDGE" } });
    assert.equal((await rename("Judge denied")).status, 403);
    await database.tournamentRoleGrant.delete({ where: { membershipId_role: { membershipId: "membership-admin-a", role: "JUDGE" } } });
    await database.tournamentRoleGrant.create({ data: { membershipId: "membership-admin-a", role: "PARTICIPANT" } });
    assert.equal((await rename("Participant denied")).status, 403);
    await database.tournamentMembership.delete({ where: { id: "membership-admin-a" } });
    assert.equal((await rename("No membership denied")).status, 404);
    assert.equal((await database.team.findUniqueOrThrow({ where: { id: "team-a1" } })).name, "Allowed");
  }));

test("separate tournament ADMINs can mutate only their own tournament", () =>
  fixture(async ({ database, handlers, request }) => {
    assert.equal((await handlers.updateTeam(request({ method: "PATCH", path: "/api/teams", userId: "admin-a", body: { id: "team-a1", name: "A" } }))).status, 200);
    assert.equal((await handlers.updateTeam(request({ method: "PATCH", path: "/api/teams", userId: "admin-a", body: { id: "team-b1", name: "Wrong" } }))).status, 404);
    assert.equal((await handlers.updateTeam(request({ method: "PATCH", path: "/api/teams", userId: "admin-b", body: { id: "team-b1", name: "B" } }))).status, 200);
    assert.equal((await database.team.findUniqueOrThrow({ where: { id: "team-a1" } })).name, "A");
    assert.equal((await database.team.findUniqueOrThrow({ where: { id: "team-b1" } })).name, "B");
  }));

test("public tournament provisioning is disabled even for authenticated tournament ADMINs", () =>
  fixture(async ({ database, handlers, request }) => {
    for (const userId of ["admin-a", "judge-a", "outsider"]) {
      const denied = await handlers.createTournament(
        request({ method: "POST", path: "/api/tournaments", userId, body: { name: `Unauthorized ${userId}`, rounds: 4, format: "4v4" } })
      );
      assert.equal(denied.status, 403);
      assert.deepEqual(await body(denied), { error: "FORBIDDEN" });
    }
    assert.equal(await database.tournament.count(), 2);
  }));

test("an authenticated Official ADMIN cannot create a tournament by calling the API directly", () =>
  fixture(async ({ database, handlers, request }) => {
    const names = [
      "TRIALTAB_APPLICATION_MODE",
      "TRIALTAB_DATA_PARTITION",
      "NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE",
      "NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN",
      "NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN",
      "NUMT_PUBLIC_APP_ORIGIN",
    ] as const;
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    Object.assign(process.env, {
      TRIALTAB_APPLICATION_MODE: "official",
      TRIALTAB_DATA_PARTITION: "official",
      NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
      NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: origin,
      NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.numt.example",
      NUMT_PUBLIC_APP_ORIGIN: origin,
    });
    try {
      const { resolveApplicationModeConfiguration } = await import("../lib/application-mode");
      assert.equal(resolveApplicationModeConfiguration().mode, "official");
      const before = await database.tournament.findMany({ orderBy: { id: "asc" } });

      // Control: the same Session, CSRF token and origin are accepted for a permitted mutation,
      // so the refusals below are the provisioning policy, not an authentication failure.
      const control = await handlers.createTeam(
        request({ method: "POST", path: "/api/teams", userId: "admin-a", body: { tournamentId: "tournament-a", teamNumber: "998" } })
      );
      assert.equal(control.status, 200);

      // A real Session with a valid CSRF token, exact origin and an ADMIN membership.
      for (const payload of [
        { name: "Bypass", rounds: 4, format: "4v4" },
        { name: "Bypass", rounds: 4, format: "6v6", rankingFormulaVersion: "legacy_v1" },
        { id: "numt-2026-fall", name: "NUMT 2026 Fall", rounds: 4, format: "4v4" },
      ]) {
        const denied = await handlers.createTournament(
          request({ method: "POST", path: "/api/tournaments", userId: "admin-a", body: payload })
        );
        assert.equal(denied.status, 403);
        assert.deepEqual(await body(denied), { error: "FORBIDDEN" });
      }
      assert.deepEqual(await database.tournament.findMany({ orderBy: { id: "asc" } }), before);
    } finally {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }

    // The route delegates to this handler, which gates tournament creation
    // behind the fail-closed platform-admin allowlist and never trusts a
    // client-supplied rankingFormulaVersion.
    const route = readFileSync("app/api/tournaments/route.ts", "utf8");
    assert.match(route, /export async function POST[\s\S]*handleTournamentCreation\(request\)/u);
    const source = readFileSync("lib/authorization/critical-admin-mutations.ts", "utf8");
    const start = source.indexOf("async function createTournament(");
    const handler = source.slice(start, source.indexOf("async function updateTournament(", start));
    assert.match(handler, /isPlatformAdminUser\(/u);
    assert.match(handler, /if \(!allowed\) \{\s*return response\(\{ error: "FORBIDDEN" \}, 403\);\s*\}/u);
    assert.match(handler, /rankingFormulaVersion:\s*"opponent_adjusted_v2"/u);
  }));

test("authentication infrastructure failure returns bounded 503 before transaction", async () => {
  let transactionStarted = false;
  const handlers = createCriticalAdminMutationHandlers({
    database: {
      async $transaction() {
        transactionStarted = true;
        throw new Error("must not run");
      },
    } as unknown as PrismaClient,
    async authenticateMutation() {
      throw new AuthorizationError("SERVICE_UNAVAILABLE");
    },
    now: () => now,
  });
  const response = await handlers.createTeam(
    new Request(`${origin}/api/teams`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tournamentId: "tournament-a", teamNumber: "999" }),
    })
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await body(response), { error: "SERVICE_UNAVAILABLE" });
  assert.equal(transactionStarted, false);
});

test("authorization storage failure returns bounded 503 and never reaches mutation", async () => {
  let mutated = false;
  const handlers = createCriticalAdminMutationHandlers({
    database: {
      async $transaction(operation: (transaction: unknown) => Promise<unknown>) {
        return operation({
          tournamentMembership: {
            async findUnique() {
              throw new Error("sensitive storage details");
            },
          },
          team: {
            async create() {
              mutated = true;
              throw new Error("must not run");
            },
          },
        });
      },
    } as unknown as PrismaClient,
    async authenticateMutation() {
      return { userId: "admin-a", sessionId: "session-a" };
    },
    now: () => now,
  });
  const response = await handlers.createTeam(
    new Request(`${origin}/api/teams`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tournamentId: "tournament-a", teamNumber: "999" }),
    })
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await body(response), { error: "SERVICE_UNAVAILABLE" });
  assert.equal(mutated, false);
});

test("production routes delegate mutations while reads remain separate and debug reset is retired", async () => {
  const routes = [
    "app/api/tournaments/route.ts",
    "app/api/teams/route.ts",
    "app/api/team-members/route.ts",
    "app/api/pairings/route.ts",
    "app/api/ballots/route.ts",
    "app/api/championship/route.ts",
  ];
  for (const path of routes) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /critical-admin-mutations\.server/);
    assert.match(source, /export async function GET|export const GET/);
    assert.doesNotMatch(source, /localStorage|activeTournamentId|numtAccount|accessCode/);
  }
  const ballotRoute = readFileSync("app/api/ballots/route.ts", "utf8");
  assert.match(ballotRoute, /export async function PUT/);
  const resetModule = await import("../app/api/dev/reset-simulation/route");
  const response = await resetModule.DELETE();
  assert.equal(response.status, 404);
  assert.deepEqual(await body(response), { error: "NOT_FOUND" });
  const resetSource = readFileSync("app/api/dev/reset-simulation/route.ts", "utf8");
  assert.doesNotMatch(resetSource, /prisma|deleteMany|SIMULATION/);
  const boundarySource = readFileSync(
    "lib/authorization/critical-admin-mutations.ts",
    "utf8"
  );
  assert.doesNotMatch(
    boundarySource,
    /localStorage|activeTournamentId|numtAccount|UserAccount|accessCode|ActivationCredential|AdminBootstrapGrant/
  );
});

test("production mutation route exports enforce the shared authentication boundary", async () => {
  const temporary = createDisposableTestDatabase("numt-critical-admin-routes-");
  deployCommittedMigrations(process.cwd(), temporary);
  const previousEnvironment = {
    databaseUrl: process.env.DATABASE_URL,
    nodeEnvironment: process.env.NODE_ENV,
    publicOrigin: process.env.NUMT_PUBLIC_APP_ORIGIN,
  };
  const mutableEnvironment = process.env as Record<
    string,
    string | undefined
  >;

  mutableEnvironment.DATABASE_URL = temporary.databaseUrl;
  mutableEnvironment.NODE_ENV = "test";
  mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN = origin;
  registerModuleHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "server-only") {
        return {
          shortCircuit: true,
          url: pathToFileURL(
            resolve("node_modules/next/dist/compiled/server-only/empty.js")
          ).href,
        };
      }
      return nextResolve(specifier, context);
    },
  });

  try {
    const [
      tournamentRoute,
      teamRoute,
      teamMemberRoute,
      pairingRoute,
      ballotRoute,
      championshipRoute,
      resetRoute,
    ] = await Promise.all([
      import("../app/api/tournaments/route"),
      import("../app/api/teams/route"),
      import("../app/api/team-members/route"),
      import("../app/api/pairings/route"),
      import("../app/api/ballots/route"),
      import("../app/api/championship/route"),
      import("../app/api/dev/reset-simulation/route"),
    ]);

    const unauthenticatedRequest = (
      path: string,
      method: "POST" | "PUT",
      payload: unknown
    ) =>
      new Request(`${origin}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          origin,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify(payload),
      });

    const responses = await Promise.all([
      tournamentRoute.POST(
        unauthenticatedRequest("/api/tournaments", "POST", {
          name: "Denied",
          rounds: 4,
        })
      ),
      teamRoute.POST(
        unauthenticatedRequest("/api/teams", "POST", {
          tournamentId: "missing",
          teamNumber: "999",
        })
      ),
      teamMemberRoute.POST(
        unauthenticatedRequest("/api/team-members", "POST", {
          teamId: "missing",
          name: "Denied",
        })
      ),
      pairingRoute.POST(
        unauthenticatedRequest("/api/pairings", "POST", {
          tournamentId: "missing",
          roundNumber: 1,
          prosecutionId: "missing-p",
          defenseId: "missing-d",
        })
      ),
      ballotRoute.POST(
        unauthenticatedRequest("/api/ballots", "POST", {
          pairingId: "missing",
          judgeName: "Denied",
          scores: [],
        })
      ),
      ballotRoute.PUT(
        unauthenticatedRequest("/api/ballots", "PUT", {
          ballotId: "missing",
          expectedRevisionNumber: 0,
          reason: "Denied",
        })
      ),
      championshipRoute.PUT(
        unauthenticatedRequest("/api/championship", "PUT", {
          pairingId: "missing",
          judgeName: "Denied",
          scores: [],
        })
      ),
    ]);

    responses.forEach((response) => assert.equal(response.status, 401));
    assert.equal((await resetRoute.DELETE()).status, 404);

    const { prisma } = await import("../lib/prisma");
    assert.equal(await prisma.tournament.count(), 0);
    assert.equal(await prisma.team.count(), 0);
    assert.equal(await prisma.teamMember.count(), 0);
    assert.equal(await prisma.pairing.count(), 0);
    assert.equal(await prisma.ballot.count(), 0);
    await prisma.$disconnect();
  } finally {
    if (previousEnvironment.databaseUrl === undefined) {
      delete mutableEnvironment.DATABASE_URL;
    } else {
      mutableEnvironment.DATABASE_URL = previousEnvironment.databaseUrl;
    }
    if (previousEnvironment.nodeEnvironment === undefined) {
      delete mutableEnvironment.NODE_ENV;
    } else {
      mutableEnvironment.NODE_ENV = previousEnvironment.nodeEnvironment;
    }
    if (previousEnvironment.publicOrigin === undefined) {
      delete mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN;
    } else {
      mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN =
        previousEnvironment.publicOrigin;
    }
    temporary.cleanup();
  }
});
