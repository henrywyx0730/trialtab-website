import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import type { PrismaClient } from "../app/generated/prisma/client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { roundRosterVersion } from "../lib/authorization/round-roster-version";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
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
  encodedKeys: `test:${Buffer.alloc(32, 81).toString("base64")}`,
});

type RequestOptions = {
  userId?: string;
  body?: unknown;
  csrf?: "VALID" | "INVALID" | "MISSING";
  requestOrigin?: string;
  fetchSite?: string;
  contentType?: string;
  rosterVersion?: string;
};

const initialRosterVersion = roundRosterVersion([
  { memberId: "member-a1-one", role: "opening", witnessSlot: null },
]);

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-participant-roster-");
  deployCommittedMigrations(process.cwd(), temporary);
  const { PrismaClient } = await import("../app/generated/prisma/client");
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
      { id: "tournament-b", name: "Tournament B", rounds: 4, format: "6v6" },
    ],
  });
  await database.user.createMany({
    data: [
      { id: "admin-a" },
      { id: "admin-b" },
      { id: "participant-a" },
      { id: "participant-a-second" },
      { id: "participant-b" },
      { id: "judge-a" },
      { id: "outsider" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      { id: "membership-admin-a", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
      { id: "membership-admin-b", userId: "admin-b", tournamentId: "tournament-b", role: "ADMIN" },
      { id: "membership-participant-a", userId: "participant-a", tournamentId: "tournament-a", role: "PARTICIPANT" },
      { id: "membership-participant-a-second", userId: "participant-a-second", tournamentId: "tournament-a", role: "PARTICIPANT" },
      { id: "membership-participant-b", userId: "participant-b", tournamentId: "tournament-b", role: "PARTICIPANT" },
      { id: "membership-judge-a", userId: "judge-a", tournamentId: "tournament-a", role: "JUDGE" },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
      { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
      { id: "team-a3", tournamentId: "tournament-a", teamNumber: "103" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202" },
    ],
  });
  await database.teamMember.createMany({
    data: [
      { id: "member-a1-one", teamId: "team-a1", name: "A One" },
      { id: "member-a1-two", teamId: "team-a1", name: "A Two" },
      { id: "member-a2", teamId: "team-a2", name: "Opponent" },
      { id: "member-a3", teamId: "team-a3", name: "Other" },
      { id: "member-b1", teamId: "team-b1", name: "Foreign" },
    ],
  });
  await database.tournamentIdentity.createMany({
    data: [
      { id: "identity-a", tournamentId: "tournament-a", type: "PARTICIPANT", claimedByUserId: "participant-a", teamMemberId: "member-a1-one", claimedAt: now },
      { id: "identity-a-second", tournamentId: "tournament-a", type: "PARTICIPANT", claimedByUserId: "participant-a-second", teamMemberId: "member-a1-two", claimedAt: now },
      { id: "identity-b", tournamentId: "tournament-b", type: "PARTICIPANT", claimedByUserId: "participant-b", teamMemberId: "member-b1", claimedAt: now },
    ],
  });
  await database.pairing.createMany({
    data: [
      { id: "pairing-a", tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-a1", defenseId: "team-a2" },
      { id: "pairing-other-a", tournamentId: "tournament-a", roundNumber: 2, prosecutionId: "team-a2", defenseId: "team-a3" },
      { id: "pairing-b", tournamentId: "tournament-b", roundNumber: 1, prosecutionId: "team-b1", defenseId: "team-b2" },
    ],
  });
  await database.roundRoleAssignment.createMany({
    data: [
      { id: "old-a", pairingId: "pairing-a", teamId: "team-a1", memberId: "member-a1-one", side: "P", role: "opening" },
      { id: "opponent-a", pairingId: "pairing-a", teamId: "team-a2", memberId: "member-a2", side: "D", role: "opening" },
    ],
  });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<string, Awaited<ReturnType<typeof sessions.createForUser>>>();
  for (const userId of [
    "admin-a",
    "admin-b",
    "participant-a",
    "participant-a-second",
    "participant-b",
    "judge-a",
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
  const { createRosterMutationHandlers } = await import(
    "../lib/authorization/roster-mutations"
  );
  const handlers = createRosterMutationHandlers({
    database,
    authenticateMutation: authorization.authenticateMutation,
    now: () => now,
  });

  function request(options: RequestOptions) {
    const headers = new Headers({
      origin: options.requestOrigin ?? origin,
      "sec-fetch-site": options.fetchSite ?? "same-origin",
      "content-type": options.contentType ?? "application/json",
      "if-match": options.rosterVersion ?? initialRosterVersion,
    });
    if (options.userId) {
      const session = issued.get(options.userId);
      assert.ok(session);
      headers.set("cookie", `${configuration.cookieName}=${session.token}`);
      if (options.csrf !== "MISSING") {
        headers.set(
          "x-numt-csrf",
          options.csrf === "INVALID"
            ? "invalid"
            : createSessionCsrfToken(session.session.id, csrfKeyring)
        );
      }
    }
    return new Request(`${origin}/api/rosters`, {
      method: "POST",
      headers,
      body: JSON.stringify(options.body ?? validBody()),
    });
  }

  return { database, handlers, request, temporary };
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

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    pairingId: "pairing-a",
    teamId: "team-a1",
    side: "P",
    assignments: [
      { memberId: "member-a1-one", side: "P", role: "opening", witnessSlot: null },
      { memberId: "member-a1-two", side: "P", role: "witness", witnessSlot: 1 },
    ],
    ...overrides,
  };
}

async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown> | unknown[]>;
}

async function currentRoster(database: PrismaClient) {
  return database.roundRoleAssignment.findMany({
    where: { pairingId: "pairing-a" },
    orderBy: { id: "asc" },
  });
}

test("roster writes require modern Session, CSRF, trusted Origin, Fetch Metadata, and JSON", () =>
  fixture(async ({ database, handlers, request }) => {
    const attempts = [
      request({}),
      request({ userId: "participant-a", csrf: "MISSING" }),
      request({ userId: "participant-a", csrf: "INVALID" }),
      request({ userId: "participant-a", requestOrigin: "https://attacker.example" }),
      request({ userId: "participant-a", fetchSite: "cross-site" }),
      request({ userId: "participant-a", contentType: "text/plain" }),
    ];
    const statuses = [];
    for (const attempt of attempts) statuses.push((await handlers.saveRoster(attempt)).status);
    assert.deepEqual(statuses, [401, 403, 403, 403, 403, 403]);
    const oversized = await handlers.saveRoster(
      request({
        userId: "participant-a",
        body: { ...validBody(), padding: "x".repeat(40_000) },
      })
    );
    assert.equal(oversized.status, 413);
    assert.deepEqual((await currentRoster(database)).map(({ id }) => id), ["old-a", "opponent-a"]);
  }));

test("participants cannot replace a Round roster even for their own Team", () =>
  fixture(async ({ database, handlers, request }) => {
    for (const userId of ["participant-a", "participant-a-second"]) {
      const response = await handlers.saveRoster(request({ userId }));
      assert.equal(response.status, 403);
    }
    assert.deepEqual((await currentRoster(database)).map(({ id }) => id), [
      "old-a",
      "opponent-a",
    ]);
  }));

test("a stale roster version is rejected without overwriting the newer selection", () =>
  fixture(async ({ database, handlers, request }) => {
    const first = await handlers.saveRoster(
      request({ userId: "admin-a", rosterVersion: initialRosterVersion })
    );
    assert.equal(first.status, 200);

    const stale = await handlers.saveRoster(
      request({
        userId: "admin-a",
        rosterVersion: initialRosterVersion,
        body: validBody({
          assignments: [
            {
              memberId: "member-a1-two",
              side: "P",
              role: "opening",
              witnessSlot: null,
            },
          ],
        }),
      })
    );
    assert.equal(stale.status, 409);
    assert.deepEqual(await json(stale), { error: "CONCURRENT_MODIFICATION" });
    assert.deepEqual(
      (await currentRoster(database))
        .filter(({ teamId, side }) => teamId === "team-a1" && side === "P")
        .map(({ memberId, role, witnessSlot }) => ({ memberId, role, witnessSlot }))
        .sort((a, b) => a.role.localeCompare(b.role)),
      [
        { memberId: "member-a1-one", role: "opening", witnessSlot: null },
        { memberId: "member-a1-two", role: "witness", witnessSlot: 1 },
      ]
    );
  }));

test("6v6 rosters accept the third witness, directing, and crossing slots", () =>
  fixture(async ({ database, handlers, request }) => {
    const response = await handlers.saveRoster(
      request({
        userId: "admin-b",
        rosterVersion: roundRosterVersion([]),
        body: {
          pairingId: "pairing-b",
          teamId: "team-b1",
          side: "P",
          assignments: [
            { memberId: "member-b1", side: "P", role: "witness", witnessSlot: 3 },
            { memberId: "member-b1", side: "P", role: "direct_attorney", witnessSlot: 3 },
            { memberId: "member-b1", side: "P", role: "cross_attorney", witnessSlot: 3 },
          ],
        },
      })
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      await database.roundRoleAssignment.findMany({
        where: { pairingId: "pairing-b", teamId: "team-b1", side: "P" },
        select: { memberId: true, role: true, witnessSlot: true },
        orderBy: { role: "asc" },
      }),
      [
        { memberId: "member-b1", role: "cross_attorney", witnessSlot: 3 },
        { memberId: "member-b1", role: "direct_attorney", witnessSlot: 3 },
        { memberId: "member-b1", role: "witness", witnessSlot: 3 },
      ]
    );
  }));

test("ADMIN selections remain independent across rounds and pairings", () =>
  fixture(async ({ database, handlers, request }) => {
    const response = await handlers.saveRoster(
      request({
        userId: "admin-a",
        rosterVersion: roundRosterVersion([]),
        body: {
          pairingId: "pairing-other-a",
          teamId: "team-a2",
          side: "P",
          assignments: [
            {
              memberId: "member-a2",
              side: "P",
              role: "opening",
              witnessSlot: null,
            },
          ],
        },
      })
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      await database.roundRoleAssignment.findMany({
        where: { pairingId: "pairing-other-a" },
        select: { teamId: true, memberId: true, side: true, role: true },
      }),
      [
        {
          teamId: "team-a2",
          memberId: "member-a2",
          side: "P",
          role: "opening",
        },
      ]
    );
    assert.deepEqual((await currentRoster(database)).map(({ id }) => id), [
      "old-a",
      "opponent-a",
    ]);
  }));

test("participant roster writes deny same-tournament horizontal and cross-tournament IDOR", () =>
  fixture(async ({ database, handlers, request }) => {
    const attempts = [
      validBody({ teamId: "team-a2", side: "D", assignments: [{ memberId: "member-a2", side: "D", role: "opening", witnessSlot: null }] }),
      validBody({ pairingId: "pairing-other-a" }),
      validBody({ pairingId: "pairing-b", teamId: "team-b1" }),
      validBody({
        side: "D",
        assignments: [
          {
            memberId: "member-a1-one",
            side: "D",
            role: "opening",
            witnessSlot: null,
          },
        ],
      }),
      validBody({ assignments: [{ memberId: "member-a2", side: "P", role: "opening", witnessSlot: null }] }),
      validBody({ assignments: [{ memberId: "missing", side: "P", role: "opening", witnessSlot: null }] }),
    ];
    for (const body of attempts) {
      const response = await handlers.saveRoster(
        request({ userId: "participant-a", body })
      );
      assert.ok([403, 404].includes(response.status));
      assert.doesNotMatch(await response.text(), /team-a2|team-b1|member-a2|member-b1/);
    }
    for (const userId of ["judge-a", "outsider", "participant-b"]) {
      const response = await handlers.saveRoster(request({ userId }));
      assert.ok([403, 404].includes(response.status));
    }
    assert.deepEqual((await currentRoster(database)).map(({ id }) => id), ["old-a", "opponent-a"]);
  }));

test("ADMIN roster override remains independent of participant identity but enforces relationships", () =>
  fixture(async ({ database, handlers, request }) => {
    const allowed = await handlers.saveRoster(request({ userId: "admin-a" }));
    assert.equal(allowed.status, 200);

    for (const body of [
      validBody({ teamId: "team-a2", side: "P" }),
      validBody({ assignments: [{ memberId: "member-a2", side: "P", role: "opening", witnessSlot: null }] }),
      validBody({ pairingId: "pairing-b", teamId: "team-b1" }),
    ]) {
      const denied = await handlers.saveRoster(request({ userId: "admin-a", body }));
      assert.equal(denied.status, 404);
    }
    assert.equal(
      await database.tournamentIdentity.count({ where: { claimedByUserId: "admin-a" } }),
      0
    );
  }));

test("participant membership and identity changes never grant roster mutation authority", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.tournamentRoleGrant.delete({
      where: { membershipId_role: { membershipId: "membership-participant-a", role: "PARTICIPANT" } },
    });
    await database.tournamentRoleGrant.create({
      data: { membershipId: "membership-participant-a", role: "JUDGE" },
    });
    assert.equal((await handlers.saveRoster(request({ userId: "participant-a" }))).status, 403);

    await database.tournamentRoleGrant.delete({
      where: { membershipId_role: { membershipId: "membership-participant-a", role: "JUDGE" } },
    });
    await database.tournamentRoleGrant.create({
      data: { membershipId: "membership-participant-a", role: "PARTICIPANT" },
    });
    await database.tournamentIdentity.update({
      where: { id: "identity-a" },
      data: { claimedByUserId: null, claimedAt: null },
    });
    assert.equal((await handlers.saveRoster(request({ userId: "participant-a" }))).status, 403);

    await database.tournamentIdentity.update({
      where: { id: "identity-a" },
      data: { claimedByUserId: "participant-a", claimedAt: now },
    });
    await database.teamMember.update({
      where: { id: "member-a1-two" },
      data: { teamId: "team-a2" },
    });
    assert.equal((await handlers.saveRoster(request({ userId: "participant-a" }))).status, 403);

    await database.teamMember.update({
      where: { id: "member-a1-two" },
      data: { teamId: "team-a1" },
    });
    await database.pairing.update({
      where: { id: "pairing-a" },
      data: { prosecutionId: "team-a3" },
    });
    assert.equal((await handlers.saveRoster(request({ userId: "participant-a" }))).status, 403);

    await database.pairing.update({
      where: { id: "pairing-a" },
      data: { prosecutionId: "team-a1", defenseId: "team-b1" },
    });
    assert.equal((await handlers.saveRoster(request({ userId: "participant-a" }))).status, 403);
  }));

test("malformed and duplicate roster assignments are rejected before replacement", () =>
  fixture(async ({ database, handlers, request }) => {
    const malformed = [
      validBody({ side: "X" }),
      validBody({ assignments: "not-an-array" }),
      validBody({ assignments: [{ memberId: "member-a1-one", side: "D", role: "opening", witnessSlot: null }] }),
      validBody({ assignments: [{ memberId: "member-a1-one", side: "P", role: "witness", witnessSlot: 3 }] }),
      validBody({ assignments: [
        { memberId: "member-a1-one", side: "P", role: "opening", witnessSlot: null },
        { memberId: "member-a1-two", side: "P", role: "opening", witnessSlot: null },
      ] }),
    ];
    for (const body of malformed) {
      const response = await handlers.saveRoster(request({ userId: "admin-a", body }));
      assert.equal(response.status, 400);
    }
    assert.deepEqual((await currentRoster(database)).map(({ id }) => id), ["old-a", "opponent-a"]);
  }));

test("a replacement failure rolls back deletion and returns a bounded error", () =>
  fixture(async ({ database, handlers, request }) => {
    const originalTransaction = database.$transaction.bind(database);
    database.$transaction = (async (operation: (tx: object) => Promise<unknown>) =>
      originalTransaction(async (tx) => {
        const transaction = new Proxy(tx, {
          get(target, property, receiver) {
            if (property !== "roundRoleAssignment") {
              return Reflect.get(target, property, receiver);
            }
            return new Proxy(tx.roundRoleAssignment, {
              get(delegate, method, delegateReceiver) {
                if (method === "createMany") {
                  return async () => {
                    throw new Error("injected replacement failure");
                  };
                }
                return Reflect.get(delegate, method, delegateReceiver);
              },
            });
          },
        });
        return operation(transaction);
      })) as typeof database.$transaction;

    const response = await handlers.saveRoster(request({ userId: "admin-a" }));
    assert.equal(response.status, 503);
    assert.deepEqual((await currentRoster(database)).map(({ id }) => id), ["old-a", "opponent-a"]);
  }));

test("ADMIN authorization storage failure fails closed before roster mutation", () =>
  fixture(async ({ database, handlers, request }) => {
    const originalTransaction = database.$transaction.bind(database);
    database.$transaction = (async (operation: (tx: object) => Promise<unknown>) =>
      originalTransaction(async (tx) => {
        const transaction = new Proxy(tx, {
          get(target, property, receiver) {
            if (property !== "tournamentMembership") {
              return Reflect.get(target, property, receiver);
            }
            return new Proxy(tx.tournamentMembership, {
              get(delegate, method, delegateReceiver) {
                if (method === "findUnique") {
                  return async () => {
                    throw new Error("private identity storage failure");
                  };
                }
                return Reflect.get(delegate, method, delegateReceiver);
              },
            });
          },
        });
        return operation(transaction);
      })) as typeof database.$transaction;

    const response = await handlers.saveRoster(request({ userId: "admin-a" }));
    assert.equal(response.status, 503);
    assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
    assert.deepEqual((await currentRoster(database)).map(({ id }) => id), ["old-a", "opponent-a"]);
  }));

test("pairing, TeamMember, and roster delegate failures never become empty-success writes", () =>
  fixture(async ({ database, handlers, request }) => {
    const originalTransaction = database.$transaction.bind(database);
    const failures: Array<["pairing" | "teamMember" | "roundRoleAssignment", string]> = [
      ["pairing", "findUnique"],
      ["teamMember", "count"],
      ["roundRoleAssignment", "deleteMany"],
      ["roundRoleAssignment", "findMany"],
    ];

    for (const [delegateName, methodName] of failures) {
      database.$transaction = (async (operation: (tx: object) => Promise<unknown>) =>
        originalTransaction(async (tx) => {
          const transaction = new Proxy(tx, {
            get(target, property, receiver) {
              if (property !== delegateName) {
                return Reflect.get(target, property, receiver);
              }
              return new Proxy(tx[delegateName], {
                get(delegate, method, delegateReceiver) {
                  if (method === methodName) {
                    return async () => {
                      throw new Error("private storage failure");
                    };
                  }
                  return Reflect.get(delegate, method, delegateReceiver);
                },
              });
            },
          });
          return operation(transaction);
        })) as typeof database.$transaction;

      const response = await handlers.saveRoster(
        request({ userId: "admin-a" })
      );
      assert.equal(response.status, 503);
      assert.deepEqual(await json(response), { error: "SERVICE_UNAVAILABLE" });
      database.$transaction = originalTransaction as typeof database.$transaction;
    }
  }));
