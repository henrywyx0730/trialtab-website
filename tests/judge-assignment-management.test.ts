import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { AuthorizationError } from "../lib/authorization/authorization";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const origin = "https://numt.example";
const now = new Date("2030-01-02T03:04:05.000Z");
const configuration = parseSessionSecurityConfiguration({
  applicationOrigin: origin,
  environment: "test",
});
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 91).toString("base64")}`,
});

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-judge-assignment-service-");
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
      { id: "admin-a" },
      { id: "admin-b" },
      { id: "judge-user-a" },
      { id: "participant-a" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      { id: "membership-admin-a", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
      { id: "membership-admin-b", userId: "admin-b", tournamentId: "tournament-b", role: "ADMIN" },
      { id: "membership-judge-a", userId: "judge-user-a", tournamentId: "tournament-a", role: "JUDGE" },
      { id: "membership-participant-a", userId: "participant-a", tournamentId: "tournament-a", role: "PARTICIPANT" },
    ],
  });
  await database.team.createMany({
    data: [
      { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
      { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202" },
    ],
  });
  await database.pairing.createMany({
    data: [
      { id: "pairing-a1", tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-a1", defenseId: "team-a2", room: "A101" },
      { id: "pairing-a2", tournamentId: "tournament-a", roundNumber: 2, prosecutionId: "team-a2", defenseId: "team-a1", room: "A102" },
      { id: "pairing-b1", tournamentId: "tournament-b", roundNumber: 1, prosecutionId: "team-b1", defenseId: "team-b2", room: "B201" },
    ],
  });
  await database.judge.createMany({
    data: [
      { id: "judge-a", tournamentId: "tournament-a", name: "Judge A", email: "private-a@example.test", accessCode: "legacy-a", notes: "private notes" },
      { id: "judge-a2", tournamentId: "tournament-a", name: "Judge A2", accessCode: "legacy-a2" },
      { id: "judge-b", tournamentId: "tournament-b", name: "Judge B", email: "private-b@example.test", accessCode: "legacy-b" },
    ],
  });
  await database.judgeAssignment.createMany({
    data: [
      { id: "assignment-a", pairingId: "pairing-a1", judgeId: "judge-a" },
      { id: "assignment-b", pairingId: "pairing-b1", judgeId: "judge-b" },
    ],
  });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<
    string,
    Awaited<ReturnType<typeof sessions.createForUser>>
  >();
  for (const userId of ["admin-a", "admin-b", "judge-user-a", "participant-a"]) {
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
  const { createJudgeAssignmentManagementHandlers } = await import(
    "../lib/authorization/judge-assignment-management"
  );
  const handlers = createJudgeAssignmentManagementHandlers({
    database,
    authenticateRead: authorization.authenticateRead,
    authenticateMutation: authorization.authenticateMutation,
    now: () => now,
  });

  function headers(userId?: string, mutation = false) {
    const headers = new Headers();
    if (!userId) return headers;
    const session = issued.get(userId);
    assert.ok(session);
    headers.set("cookie", `${configuration.cookieName}=${session.token}`);
    if (mutation) {
      headers.set("origin", origin);
      headers.set("sec-fetch-site", "same-origin");
      headers.set("content-type", "application/json");
      headers.set(
        "x-numt-csrf",
        createSessionCsrfToken(session.session.id, csrfKeyring)
      );
    }
    return headers;
  }

  function request(
    method: "GET" | "POST" | "DELETE",
    options: {
      userId?: string;
      tournamentId?: string;
      body?: unknown;
      csrf?: string;
      requestOrigin?: string;
      fetchSite?: string;
      contentType?: string;
    } = {}
  ) {
    const url = new URL(`${origin}/api/judge-assignments`);
    if (options.tournamentId) url.searchParams.set("tournamentId", options.tournamentId);
    const requestHeaders = headers(options.userId, method !== "GET");
    if (options.csrf) requestHeaders.set("x-numt-csrf", options.csrf);
    if (options.requestOrigin) requestHeaders.set("origin", options.requestOrigin);
    if (options.fetchSite) requestHeaders.set("sec-fetch-site", options.fetchSite);
    if (options.contentType) requestHeaders.set("content-type", options.contentType);
    return new Request(url, {
      method,
      headers: requestHeaders,
      body: method === "GET" ? undefined : JSON.stringify(options.body ?? {}),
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

async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown> | unknown[]>;
}

test("ADMIN lists only minimized assignments in the exact tournament", () =>
  fixture(async ({ handlers, request }) => {
    const response = await handlers.listAssignments(
      request("GET", { userId: "admin-a", tournamentId: "tournament-a" })
    );
    assert.equal(response.status, 200);
    const body = (await json(response)) as Array<Record<string, unknown>>;
    assert.deepEqual(body, [
      {
        id: "assignment-a",
        judgeId: "judge-a",
        judgeName: "Judge A",
        pairingId: "pairing-a1",
        roundNumber: 1,
        room: "A101",
        status: "assigned",
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(body),
      /private|legacy|accessCode|email|notes|tournament-b|assignment-b/i
    );
  }));

test("ADMIN creates and deletes exact-tournament assignments", () =>
  fixture(async ({ database, handlers, request }) => {
    const created = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: { judgeId: "judge-a", pairingId: "pairing-a2" },
      })
    );
    assert.equal(created.status, 201);
    const createdBody = (await json(created)) as Record<string, unknown>;
    assert.equal(createdBody.judgeId, "judge-a");
    assert.equal(createdBody.pairingId, "pairing-a2");

    const deleted = await handlers.deleteAssignment(
      request("DELETE", {
        userId: "admin-a",
        body: { assignmentId: createdBody.id },
      })
    );
    assert.equal(deleted.status, 200);
    assert.deepEqual(await json(deleted), { deleted: true });
    assert.equal(
      await database.judgeAssignment.count({
        where: { id: String(createdBody.id) },
      }),
      0
    );
  }));

test("assignment management denies wrong roles and cross-tournament substitutions", () =>
  fixture(async ({ database, handlers, request }) => {
    for (const userId of ["judge-user-a", "participant-a"]) {
      assert.equal(
        (
          await handlers.listAssignments(
            request("GET", { userId, tournamentId: "tournament-a" })
          )
        ).status,
        403
      );
      assert.equal(
        (
          await handlers.createAssignment(
            request("POST", {
              userId,
              body: { judgeId: "judge-a2", pairingId: "pairing-a2" },
            })
          )
        ).status,
        403
      );
    }
    assert.equal(
      (
        await handlers.listAssignments(
          request("GET", { tournamentId: "tournament-a" })
        )
      ).status,
      401
    );
    assert.equal(
      (
        await handlers.listAssignments(
          request("GET", { userId: "admin-a", tournamentId: "tournament-b" })
        )
      ).status,
      403
    );
    const attempts = [
      await handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: { judgeId: "judge-b", pairingId: "pairing-a2" },
        })
      ),
      await handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: { judgeId: "judge-a2", pairingId: "pairing-b1" },
        })
      ),
      await handlers.deleteAssignment(
        request("DELETE", {
          userId: "admin-a",
          body: { assignmentId: "assignment-b" },
        })
      ),
    ];
    assert.ok(attempts.every((response) => response.status === 404));
    assert.equal(await database.judgeAssignment.count(), 2);
  }));

test("duplicate and concurrent assignment creation produce one authority row", () =>
  fixture(async ({ database, handlers, request }) => {
    const duplicate = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: { judgeId: "judge-a", pairingId: "pairing-a1" },
      })
    );
    assert.equal(duplicate.status, 409);

    const responses = await Promise.all([
      handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: { judgeId: "judge-a2", pairingId: "pairing-a2" },
        })
      ),
      handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: { judgeId: "judge-a2", pairingId: "pairing-a2" },
        })
      ),
    ]);
    assert.deepEqual(
      responses.map(({ status }) => status).sort(),
      [201, 409]
    );
    assert.equal(
      await database.judgeAssignment.count({
        where: { judgeId: "judge-a2", pairingId: "pairing-a2" },
      }),
      1
    );
  }));

test("ADMIN mutations require modern Session, CSRF, trusted origin, metadata, and JSON", () =>
  fixture(async ({ database, handlers, request }) => {
    const body = { judgeId: "judge-a2", pairingId: "pairing-a2" };
    const attempts = [
      request("POST", { body }),
      request("POST", { userId: "admin-a", csrf: "invalid", body }),
      request("POST", { userId: "admin-a", requestOrigin: "https://attacker.example", body }),
      request("POST", { userId: "admin-a", fetchSite: "cross-site", body }),
      request("POST", { userId: "admin-a", contentType: "text/plain", body }),
    ];
    const statuses = [];
    for (const attempt of attempts) {
      statuses.push((await handlers.createAssignment(attempt)).status);
    }
    assert.deepEqual(statuses, [401, 403, 403, 403, 403]);
    const malformed = new Request(`${origin}/api/judge-assignments`, {
      method: "POST",
      headers: headersForMalformedRequest(),
      body: "{",
    });
    assert.equal((await handlers.createAssignment(malformed)).status, 400);
    const oversized = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: { ...body, padding: "x".repeat(40_000) },
      })
    );
    assert.equal(oversized.status, 413);
    assert.equal(
      await database.judgeAssignment.count({
        where: { judgeId: "judge-a2", pairingId: "pairing-a2" },
      }),
      0
    );

    function headersForMalformedRequest() {
      return request("POST", { userId: "admin-a", body }).headers;
    }
  }));

test("storage and authentication infrastructure failures remain bounded", async () => {
  const { createJudgeAssignmentManagementHandlers } = await import(
    "../lib/authorization/judge-assignment-management"
  );
  const unavailable = createJudgeAssignmentManagementHandlers({
    database: {
      async $transaction() {
        throw new Error("private database failure");
      },
    } as never,
    async authenticateRead() {
      throw new AuthorizationError("SERVICE_UNAVAILABLE");
    },
    async authenticateMutation() {
      throw new AuthorizationError("SERVICE_UNAVAILABLE");
    },
  });
  assert.equal(
    (
      await unavailable.listAssignments(
        new Request(`${origin}/api/judge-assignments?tournamentId=tournament-a`)
      )
    ).status,
    503
  );
  assert.equal(
    (
      await unavailable.createAssignment(
        new Request(`${origin}/api/judge-assignments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ judgeId: "judge-a", pairingId: "pairing-a1" }),
        })
      )
    ).status,
    503
  );
});
