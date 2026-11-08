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
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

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
      { id: "judge-user-a2" },
      { id: "participant-a" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      { id: "membership-admin-a", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
      { id: "membership-admin-b", userId: "admin-b", tournamentId: "tournament-b", role: "ADMIN" },
      { id: "membership-judge-a", userId: "judge-user-a", tournamentId: "tournament-a", role: "JUDGE" },
      { id: "membership-judge-a2", userId: "judge-user-a2", tournamentId: "tournament-a", role: "JUDGE" },
      { id: "membership-participant-a", userId: "participant-a", tournamentId: "tournament-a", role: "PARTICIPANT" },
    ],
  });
  await backfillFixtureRoleGrants(database);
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
      { id: "pairing-a3", tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-a2", defenseId: "team-a1", room: "A103" },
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
      { id: "assignment-a", pairingId: "pairing-a1", judgeId: "judge-a", position: "PRESIDING" },
      { id: "assignment-b", pairingId: "pairing-b1", judgeId: "judge-b", position: "SCORING" },
    ],
  });
  await database.tournamentIdentity.createMany({
    data: [
      {
        id: "identity-a",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-a",
        claimedByUserId: "judge-user-a",
        claimedAt: now,
      },
      {
        id: "identity-a2",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-a2",
        claimedByUserId: "judge-user-a2",
        claimedAt: now,
      },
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
    method: "GET" | "POST" | "PATCH" | "DELETE",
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
        position: "PRESIDING",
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
        body: { judgeId: "judge-a", pairingId: "pairing-a2", position: "SCORING" },
      })
    );
    assert.equal(created.status, 201);
    const createdBody = (await json(created)) as Record<string, unknown>;
    assert.equal(createdBody.judgeId, "judge-a");
    assert.equal(createdBody.pairingId, "pairing-a2");
    assert.equal(createdBody.position, "SCORING");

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

test("assignment creation requires a distinct Presiding or Scoring position", () =>
  fixture(async ({ database, handlers, request }) => {
    for (const position of [undefined, "assigned", "PRESIDING_JUDGE"]) {
      const response = await handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: {
            judgeId: "judge-a2",
            pairingId: "pairing-a2",
            position,
          },
        })
      );
      assert.equal(response.status, 400);
    }
    assert.equal(
      await database.judgeAssignment.count({
        where: { judgeId: "judge-a2", pairingId: "pairing-a2" },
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
              body: { judgeId: "judge-a2", pairingId: "pairing-a2", position: "PRESIDING" },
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
          body: { judgeId: "judge-b", pairingId: "pairing-a2", position: "PRESIDING" },
        })
      ),
      await handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: { judgeId: "judge-a2", pairingId: "pairing-b1", position: "SCORING" },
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
        body: { judgeId: "judge-a", pairingId: "pairing-a1", position: "PRESIDING" },
      })
    );
    assert.equal(duplicate.status, 409);

    const responses = await Promise.all([
      handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: { judgeId: "judge-a2", pairingId: "pairing-a2", position: "PRESIDING" },
        })
      ),
      handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: { judgeId: "judge-a2", pairingId: "pairing-a2", position: "PRESIDING" },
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

test("each Pairing position accepts only one active Judge, including concurrent attempts", () =>
  fixture(async ({ database, handlers, request }) => {
    const occupied = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a2",
          pairingId: "pairing-a1",
          position: "PRESIDING",
        },
      })
    );
    assert.equal(occupied.status, 409);

    const responses = await Promise.all([
      handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: {
            judgeId: "judge-a",
            pairingId: "pairing-a2",
            position: "SCORING",
          },
        })
      ),
      handlers.createAssignment(
        request("POST", {
          userId: "admin-a",
          body: {
            judgeId: "judge-a2",
            pairingId: "pairing-a2",
            position: "SCORING",
          },
        })
      ),
    ]);
    assert.deepEqual(
      responses.map(({ status }) => status).sort(),
      [201, 409]
    );
    assert.equal(
      await database.judgeAssignment.count({
        where: { pairingId: "pairing-a2", position: "SCORING" },
      }),
      1
    );
  }));

test("a membership-revoked historical assignment does not reserve its position", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "membership_revoked" },
    });

    const created = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a2",
          pairingId: "pairing-a1",
          position: "PRESIDING",
        },
      })
    );
    assert.equal(created.status, 201);
    const createdBody = (await json(created)) as Record<string, unknown>;
    assert.equal(createdBody.judgeId, "judge-a2");
    assert.equal(createdBody.pairingId, "pairing-a1");
    assert.equal(createdBody.position, "PRESIDING");
    assert.equal(createdBody.status, "assigned");

    // The historical record is preserved, not deleted or implicitly restored.
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "assignment-a" },
        })
      ).status,
      "membership_revoked"
    );

    // Exactly one authoritative owner occupies the position.
    const authoritative = await database.judgeAssignment.findMany({
      where: {
        pairingId: "pairing-a1",
        position: "PRESIDING",
        status: { in: ["assigned", "submitted"] },
      },
    });
    assert.deepEqual(
      authoritative.map(({ judgeId }) => judgeId),
      ["judge-a2"]
    );

    // The historical assignment cannot be reactivated over its replacement.
    assert.equal(
      (
        await handlers.reactivateAssignment(
          request("PATCH", {
            userId: "admin-a",
            body: { assignmentId: "assignment-a" },
          })
        )
      ).status,
      409
    );
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "assignment-a" },
        })
      ).status,
      "membership_revoked"
    );
  }));

test("a submitted assignment still reserves its position", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "submitted" },
    });
    const created = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a2",
          pairingId: "pairing-a1",
          position: "PRESIDING",
        },
      })
    );
    assert.equal(created.status, 409);
    assert.equal(
      await database.judgeAssignment.count({
        where: { pairingId: "pairing-a1", position: "PRESIDING" },
      }),
      1
    );
  }));

test("a membership-revoked assignment still blocks the same Judge in the same round", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "membership_revoked" },
    });
    const created = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a",
          pairingId: "pairing-a3",
          position: "SCORING",
        },
      })
    );
    assert.equal(created.status, 409);
    assert.equal(
      await database.judgeAssignment.count({
        where: { judgeId: "judge-a", pairingId: "pairing-a3" },
      }),
      0
    );
  }));

test("a Judge cannot be assigned to two Pairings in the same round", () =>
  fixture(async ({ database, handlers, request }) => {
    const response = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a",
          pairingId: "pairing-a3",
          position: "SCORING",
        },
      })
    );

    assert.equal(response.status, 409);
    assert.equal(
      await database.judgeAssignment.count({
        where: { judgeId: "judge-a", pairingId: "pairing-a3" },
      }),
      0
    );
  }));

test("a final and a preliminary round with the same number do not conflict", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.tournament.update({ where: { id: "tournament-a" }, data: { rounds: 5 } });
    await database.pairing.createMany({
      data: [
        { id: "pairing-a5", tournamentId: "tournament-a", roundNumber: 5, prosecutionId: "team-a1", defenseId: "team-a2", room: "A105" },
        { id: "championship-a", tournamentId: "tournament-a", roundNumber: 5, prosecutionId: "team-a2", defenseId: "team-a1", room: "Final", isChampionship: true },
      ],
    });
    const assign = (pairingId: string) =>
      handlers.createAssignment(
        request("POST", { userId: "admin-a", body: { judgeId: "judge-a", pairingId, position: "PRESIDING" } })
      );
    assert.equal((await assign("pairing-a5")).status, 201);
    assert.equal((await assign("championship-a")).status, 201);
    assert.equal(
      await database.judgeAssignment.count({
        where: { judgeId: "judge-a", pairingId: { in: ["pairing-a5", "championship-a"] } },
      }),
      2
    );
  }));

test("assignment creation requires a claimed active Judge membership", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.tournamentMembership.delete({
      where: { id: "membership-judge-a2" },
    });
    const revoked = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a2",
          pairingId: "pairing-a2",
          position: "SCORING",
        },
      })
    );
    assert.equal(revoked.status, 409);

    await database.tournamentMembership.create({
      data: {
        id: "membership-judge-a2-restored",
        userId: "judge-user-a2",
        tournamentId: "tournament-a",
        role: "JUDGE",
        roleGrants: { create: { role: "JUDGE" } },
      },
    });
    await database.user.update({
      where: { id: "judge-user-a2" },
      data: { status: "DISABLED", disabledAt: now },
    });
    const disabled = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a2",
          pairingId: "pairing-a2",
          position: "SCORING",
        },
      })
    );
    assert.equal(disabled.status, 409);
  }));

test("assignments with any Ballot cannot be removed or silently reassigned", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.ballot.create({
      data: {
        id: "ballot-a",
        pairingId: "pairing-a1",
        judgeAssignmentId: "assignment-a",
        judgeName: "Judge A",
        provenance: "JUDGE_ONLINE",
        lifecycleStatus: "DRAFT",
        submitted: false,
      },
    });

    const response = await handlers.deleteAssignment(
      request("DELETE", {
        userId: "admin-a",
        body: { assignmentId: "assignment-a" },
      })
    );
    assert.equal(response.status, 409);
    assert.ok(
      await database.judgeAssignment.findUnique({
        where: { id: "assignment-a" },
      })
    );
    assert.ok(await database.ballot.findUnique({ where: { id: "ballot-a" } }));
  }));

test("a membership-revoked assignment can be removed only before Ballot activity", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "membership_revoked" },
    });
    const removed = await handlers.deleteAssignment(
      request("DELETE", {
        userId: "admin-a",
        body: { assignmentId: "assignment-a" },
      })
    );
    assert.equal(removed.status, 200);
    assert.equal(
      await database.judgeAssignment.count({ where: { id: "assignment-a" } }),
      0
    );
  }));

test("ADMIN explicitly reactivates a restored Judge assignment without changing its Draft", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.ballot.create({
      data: {
        id: "ballot-reactivate",
        pairingId: "pairing-a1",
        judgeAssignmentId: "assignment-a",
        judgeName: "Judge A",
        provenance: "JUDGE_ONLINE",
        lifecycleStatus: "DRAFT",
        submitted: false,
        scores: {
          create: {
            side: "P",
            category: "opening",
            value: 9,
            comment: "Preserve this Draft comment",
          },
        },
        revisions: {
          create: {
            revisionNumber: 1,
            actorUserId: "judge-user-a",
            actorRole: "JUDGE",
            action: "DRAFT_SAVED",
            lifecycleStatus: "DRAFT",
            snapshotJson: '{"preserved":true}',
          },
        },
      },
    });
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "membership_revoked" },
    });
    await database.tournamentMembership.delete({
      where: { id: "membership-judge-a" },
    });

    const withoutMembership = await handlers.reactivateAssignment(
      request("PATCH", {
        userId: "admin-a",
        body: { assignmentId: "assignment-a" },
      })
    );
    assert.equal(withoutMembership.status, 409);

    await database.tournamentMembership.create({
      data: {
        id: "membership-judge-a-restored",
        userId: "judge-user-a",
        tournamentId: "tournament-a",
        role: "JUDGE",
        roleGrants: { create: { role: "JUDGE" } },
      },
    });
    const reactivated = await handlers.reactivateAssignment(
      request("PATCH", {
        userId: "admin-a",
        body: { assignmentId: "assignment-a" },
      })
    );

    assert.equal(reactivated.status, 200);
    assert.deepEqual(await json(reactivated), { reactivated: true });
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "assignment-a" },
        })
      ).status,
      "assigned"
    );
    const preserved = await database.ballot.findUniqueOrThrow({
      where: { id: "ballot-reactivate" },
      include: { scores: true, revisions: true },
    });
    assert.equal(preserved.lifecycleStatus, "DRAFT");
    assert.equal(preserved.scores[0].comment, "Preserve this Draft comment");
    assert.equal(preserved.revisions[0].snapshotJson, '{"preserved":true}');
  }));

test("reactivation requires exact ADMIN scope, CSRF, and trusted Origin", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "membership_revoked" },
    });

    const attempts = [
      request("PATCH", {
        userId: "judge-user-a",
        body: { assignmentId: "assignment-a" },
      }),
      request("PATCH", {
        userId: "admin-b",
        body: { assignmentId: "assignment-a" },
      }),
      request("PATCH", {
        userId: "admin-a",
        csrf: "invalid",
        body: { assignmentId: "assignment-a" },
      }),
      request("PATCH", {
        userId: "admin-a",
        requestOrigin: "https://attacker.example",
        body: { assignmentId: "assignment-a" },
      }),
    ];
    const statuses = [];
    for (const attempt of attempts) {
      statuses.push((await handlers.reactivateAssignment(attempt)).status);
    }
    assert.deepEqual(statuses, [403, 404, 403, 403]);
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "assignment-a" },
        })
      ).status,
      "membership_revoked"
    );
  }));

test("reactivation rejects submitted, superseded, and concurrent assignment changes", () =>
  fixture(async ({ database, handlers, request }) => {
    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "membership_revoked" },
    });
    const concurrent = await Promise.all([
      handlers.reactivateAssignment(
        request("PATCH", {
          userId: "admin-a",
          body: { assignmentId: "assignment-a" },
        })
      ),
      handlers.reactivateAssignment(
        request("PATCH", {
          userId: "admin-a",
          body: { assignmentId: "assignment-a" },
        })
      ),
    ]);
    assert.deepEqual(
      concurrent.map(({ status }) => status).sort(),
      [200, 409]
    );

    await database.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "membership_revoked" },
    });
    await database.judgeAssignment.create({
      data: {
        id: "assignment-superseding",
        pairingId: "pairing-a1",
        judgeId: "judge-a2",
        position: "PRESIDING",
        status: "assigned",
      },
    });
    assert.equal(
      (
        await handlers.reactivateAssignment(
          request("PATCH", {
            userId: "admin-a",
            body: { assignmentId: "assignment-a" },
          })
        )
      ).status,
      409
    );
    assert.equal(
      (
        await database.judgeAssignment.findUniqueOrThrow({
          where: { id: "assignment-a" },
        })
      ).status,
      "membership_revoked"
    );
    await database.judgeAssignment.delete({
      where: { id: "assignment-superseding" },
    });

    await database.ballot.create({
      data: {
        id: "submitted-ballot",
        pairingId: "pairing-a1",
        judgeAssignmentId: "assignment-a",
        judgeName: "Judge A",
        provenance: "JUDGE_ONLINE",
        lifecycleStatus: "SUBMITTED",
        submitted: true,
      },
    });
    assert.equal(
      (
        await handlers.reactivateAssignment(
          request("PATCH", {
            userId: "admin-a",
            body: { assignmentId: "assignment-a" },
          })
        )
      ).status,
      409
    );
  }));

test("ADMIN mutations require modern Session, CSRF, trusted origin, metadata, and JSON", () =>
  fixture(async ({ database, handlers, request }) => {
    const body = {
      judgeId: "judge-a2",
      pairingId: "pairing-a2",
      position: "PRESIDING",
    };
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
          body: JSON.stringify({
            judgeId: "judge-a",
            pairingId: "pairing-a1",
            position: "PRESIDING",
          }),
        })
      )
    ).status,
    503
  );

  let serializationAttempts = 0;
  const conflict = createJudgeAssignmentManagementHandlers({
    database: {
      async $transaction() {
        serializationAttempts += 1;
        throw Object.assign(new Error("serialization failure"), {
          code: "P2034",
        });
      },
    } as never,
    async authenticateRead() {
      return { userId: "admin-a", sessionId: "session-a" };
    },
    async authenticateMutation() {
      return { userId: "admin-a", sessionId: "session-a" };
    },
  });
  const conflicted = await conflict.reactivateAssignment(
    new Request(`${origin}/api/judge-assignments`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: "assignment-a" }),
    })
  );
  assert.equal(conflicted.status, 409);
  assert.deepEqual(await json(conflicted), { error: "ASSIGNMENT_CONFLICT" });
  assert.equal(serializationAttempts, 3);

  let timeoutAttempts = 0;
  const timedOut = createJudgeAssignmentManagementHandlers({
    database: {
      async $transaction() {
        timeoutAttempts += 1;
        throw Object.assign(new Error("transaction expired"), { code: "P2028" });
      },
    } as never,
    async authenticateRead() {
      return { userId: "admin-a", sessionId: "session-a" };
    },
    async authenticateMutation() {
      return { userId: "admin-a", sessionId: "session-a" };
    },
  });
  const timeoutResponse = await timedOut.createAssignment(
    new Request(`${origin}/api/judge-assignments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        judgeId: "judge-a",
        pairingId: "pairing-a1",
        position: "PRESIDING",
      }),
    })
  );
  assert.equal(timeoutResponse.status, 503);
  assert.deepEqual(await json(timeoutResponse), { error: "SERVICE_UNAVAILABLE" });
  assert.equal(timeoutAttempts, 1);
});

test("a nested commit conflict retries fresh assignment reads and returns 409", () =>
  fixture(async ({ database, request }) => {
    const { createJudgeAssignmentManagementHandlers } = await import(
      "../lib/authorization/judge-assignment-management"
    );
    const nestedFailure = Object.assign(new Error("generic adapter failure"), {
      code: "P2036",
      meta: {
        driverAdapterError: Object.assign(new Error("private driver failure"), {
          name: "DriverAdapterError",
          cause: {
            kind: "TransactionWriteConflict",
            originalCode: "40001",
            originalMessage: "private PostgreSQL detail",
          },
        }),
      },
    });
    let serializableAttempts = 0;
    const retryingDatabase = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== "$transaction") {
          return Reflect.get(target, property, receiver);
        }
        return async (
          operation: Parameters<typeof database.$transaction>[0],
          options?: { isolationLevel?: "Serializable" }
        ) => {
          if (options?.isolationLevel === "Serializable") {
            serializableAttempts += 1;
            if (serializableAttempts === 1) {
              await assert.rejects(
                database.$transaction(async (transaction) => {
                  await (operation as (value: typeof transaction) => Promise<unknown>)(
                    transaction
                  );
                  throw nestedFailure;
                }),
                nestedFailure
              );
              await database.judgeAssignment.create({
                data: {
                  id: "assignment-competing-winner",
                  judgeId: "judge-a",
                  pairingId: "pairing-a2",
                  position: "PRESIDING",
                },
              });
              throw nestedFailure;
            }
          }
          return database.$transaction(operation as never, options as never);
        };
      },
    });
    const handlers = createJudgeAssignmentManagementHandlers({
      database: retryingDatabase,
      async authenticateRead() {
        return { userId: "admin-a", sessionId: "session-a" };
      },
      async authenticateMutation() {
        return { userId: "admin-a", sessionId: "session-a" };
      },
    });

    const response = await handlers.createAssignment(
      request("POST", {
        userId: "admin-a",
        body: {
          judgeId: "judge-a2",
          pairingId: "pairing-a2",
          position: "PRESIDING",
        },
      })
    );

    assert.equal(response.status, 409);
    assert.deepEqual(await json(response), { error: "ASSIGNMENT_CONFLICT" });
    assert.equal(serializableAttempts, 2);
    assert.equal(
      await database.judgeAssignment.count({
        where: { pairingId: "pairing-a2", position: "PRESIDING" },
      }),
      1
    );
    assert.equal(
      await database.judgeAssignment.count({
        where: { judgeId: "judge-a2", pairingId: "pairing-a2" },
      }),
      0
    );
  }));
