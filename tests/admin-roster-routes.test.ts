import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { roundRosterVersion } from "../lib/authorization/round-roster-version";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

type ModuleResolution = { shortCircuit?: boolean; url: string };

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

// The Official Roster page's save body: every role slot is sent, unassigned
// slots carry an empty memberId.
function officialRosterBody(assigned: Partial<Record<string, string>>) {
  const slots: Array<[string, number | null]> = [
    ["opening", null],
    ["witness", 1],
    ["direct_attorney", 1],
    ["cross_attorney", 1],
    ["witness", 2],
    ["direct_attorney", 2],
    ["cross_attorney", 2],
    ["closing", null],
  ];
  return {
    pairingId: "pairing-a",
    teamId: "team-a1",
    side: "P",
    assignments: slots.map(([role, witnessSlot]) => ({
      memberId: assigned[`${role}:${witnessSlot ?? "none"}`] ?? "",
      side: "P",
      role,
      witnessSlot,
    })),
  };
}

test("Official Roster ADMIN saves require the Session CSRF token and replace atomically", async () => {
  const temporary = createDisposableTestDatabase("numt-admin-roster-routes-");
  deployCommittedMigrations(process.cwd(), temporary);
  const previousEnvironment = {
    databaseUrl: process.env.DATABASE_URL,
    nodeEnvironment: process.env.NODE_ENV,
    publicOrigin: process.env.NUMT_PUBLIC_APP_ORIGIN,
    csrfKeys: process.env.NUMT_AUTH_CSRF_HMAC_KEYS,
    csrfVersion: process.env.NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION,
  };
  const mutableEnvironment = process.env as Record<string, string | undefined>;
  const csrfKey = Buffer.alloc(32, 83).toString("base64");
  mutableEnvironment.DATABASE_URL = temporary.databaseUrl;
  mutableEnvironment.NODE_ENV = "test";
  mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN = "https://numt.example";
  mutableEnvironment.NUMT_AUTH_CSRF_HMAC_KEYS = `test:${csrfKey}`;
  mutableEnvironment.NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION = "test";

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
      if (specifier === "next/headers") {
        return {
          shortCircuit: true,
          url: pathToFileURL(resolve("tests/next-headers-test-stub.ts")).href,
        };
      }
      return nextResolve(specifier, context);
    },
  });

  try {
    const rosters = await import("../app/api/rosters/route");
    const { prisma } = await import("../lib/prisma");
    await prisma.tournament.createMany({
      data: [
        { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
        { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
      ],
    });
    await prisma.user.createMany({
      data: [{ id: "admin-a" }, { id: "admin-b" }, { id: "judge-a" }, { id: "outsider" }],
    });
    await prisma.tournamentMembership.createMany({
      data: [
        { id: "membership-admin-a", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
        { id: "membership-admin-b", userId: "admin-b", tournamentId: "tournament-b", role: "ADMIN" },
        { id: "membership-judge-a", userId: "judge-a", tournamentId: "tournament-a", role: "JUDGE" },
      ],
    });
    await backfillFixtureRoleGrants(prisma);
    await prisma.team.createMany({
      data: [
        { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
        { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
        { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201" },
        { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202" },
      ],
    });
    await prisma.teamMember.createMany({
      data: [
        { id: "member-1", teamId: "team-a1", name: "Fixture Student One" },
        { id: "member-2", teamId: "team-a1", name: "Fixture Student Two" },
        { id: "member-opponent", teamId: "team-a2", name: "Fixture Opponent" },
        { id: "member-b1", teamId: "team-b1", name: "Fixture Foreign Student" },
      ],
    });
    await prisma.pairing.createMany({
      data: [
        { id: "pairing-a", tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-a1", defenseId: "team-a2" },
        { id: "pairing-b", tournamentId: "tournament-b", roundNumber: 1, prosecutionId: "team-b1", defenseId: "team-b2" },
      ],
    });
    await prisma.roundRoleAssignment.create({
      data: { id: "roster-existing", pairingId: "pairing-a", teamId: "team-a1", memberId: "member-1", side: "P", role: "opening" },
    });

    const sessions = createSessionLifecycleService({ database: prisma });
    const sessionMap = new Map<string, Awaited<ReturnType<typeof sessions.createForUser>>>();
    for (const userId of ["admin-a", "admin-b", "judge-a", "outsider"]) {
      sessionMap.set(userId, await sessions.createForUser({ userId, now: new Date() }));
    }
    const sessionConfiguration = parseSessionSecurityConfiguration({
      applicationOrigin: "https://numt.example",
      environment: "test",
    });
    const csrfKeyring = parseCsrfKeyring({ activeKeyVersion: "test", encodedKeys: `test:${csrfKey}` });

    type Csrf = "valid" | "missing" | "garbage" | "other-session";
    const initialVersion = roundRosterVersion([
      { memberId: "member-1", role: "opening", witnessSlot: null },
    ]);
    function rosterPost(
      userId: string,
      body: unknown,
      csrf: Csrf = "valid",
      rosterVersion = initialVersion
    ) {
      const session = sessionMap.get(userId);
      assert.ok(session);
      const headers = new Headers({
        cookie: `${sessionConfiguration.cookieName}=${session.token}`,
        origin: "https://numt.example",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      });
      if (csrf === "valid") {
        headers.set("x-numt-csrf", createSessionCsrfToken(session.session.id, csrfKeyring));
      } else if (csrf === "garbage") {
        headers.set("x-numt-csrf", "not-a-valid-csrf-token");
      } else if (csrf === "other-session") {
        const other = sessionMap.get(userId === "admin-a" ? "admin-b" : "admin-a");
        assert.ok(other);
        headers.set("x-numt-csrf", createSessionCsrfToken(other.session.id, csrfKeyring));
      }
      headers.set("if-match", rosterVersion);
      return rosters.POST(
        new Request("https://numt.example/api/rosters", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        })
      );
    }
    const persisted = () =>
      prisma.roundRoleAssignment.findMany({
        where: { pairingId: "pairing-a", teamId: "team-a1", side: "P" },
        select: { memberId: true, role: true, witnessSlot: true },
        orderBy: [{ role: "asc" }, { witnessSlot: "asc" }],
      });
    const original = await persisted();
    assert.deepEqual(original, [{ memberId: "member-1", role: "opening", witnessSlot: null }]);

    const pageBody = officialRosterBody({
      "opening:none": "member-1",
      "witness:1": "member-2",
      "closing:none": "member-2",
    });

    // The defect: the page's request without x-numt-csrf is rejected before any write.
    for (const csrf of ["missing", "garbage", "other-session"] as const) {
      const rejected = await rosterPost("admin-a", pageBody, csrf);
      assert.equal(rejected.status, 403, `${csrf} CSRF must be rejected`);
      assert.deepEqual(await persisted(), original, `${csrf} CSRF must not write`);
    }

    // Unauthorized actors, even with a valid token, change nothing.
    const judge = await rosterPost("judge-a", pageBody);
    assert.equal(judge.status, 403);
    assert.equal((await rosterPost("outsider", pageBody)).status, 404);
    assert.equal((await rosterPost("admin-b", pageBody)).status, 404);
    assert.deepEqual(await persisted(), original);

    // Invalid roster data is rejected without replacing the saved roster.
    const invalidBodies = [
      { ...pageBody, side: "X" },
      { ...pageBody, assignments: [{ memberId: "member-1", side: "P", role: "opening", witnessSlot: 3 }] },
      { ...pageBody, assignments: [{ memberId: "member-1", side: "D", role: "opening", witnessSlot: null }] },
      {
        ...pageBody,
        assignments: [
          { memberId: "member-1", side: "P", role: "opening", witnessSlot: null },
          { memberId: "member-2", side: "P", role: "opening", witnessSlot: null },
        ],
      },
    ];
    for (const body of invalidBodies) {
      assert.equal((await rosterPost("admin-a", body)).status, 400);
    }
    const foreignMember = officialRosterBody({ "opening:none": "member-opponent" });
    assert.equal((await rosterPost("admin-a", foreignMember)).status, 404);
    assert.deepEqual(await persisted(), original);

    // No cross-tournament mutation: another tournament's pairing, team or
    // member is never accepted under tournament A, even by a valid ADMIN.
    const crossTournament = [
      { ...pageBody, pairingId: "pairing-b" },
      { ...pageBody, teamId: "team-b1" },
      officialRosterBody({ "opening:none": "member-b1" }),
    ];
    for (const body of crossTournament) {
      assert.equal((await rosterPost("admin-a", body)).status, 404);
    }
    assert.equal(
      await prisma.roundRoleAssignment.count({ where: { pairingId: "pairing-b" } }),
      0
    );
    assert.deepEqual(await persisted(), original);

    // The otherwise identical request with the Session CSRF token succeeds.
    const saved = await rosterPost("admin-a", pageBody);
    assert.equal(saved.status, 200);
    const savedVersion = saved.headers.get("etag");
    assert.ok(savedVersion);
    const expected = [
      { memberId: "member-2", role: "closing", witnessSlot: null },
      { memberId: "member-1", role: "opening", witnessSlot: null },
      { memberId: "member-2", role: "witness", witnessSlot: 1 },
    ];
    assert.equal(((await saved.json()) as unknown[]).length, 3);
    assert.deepEqual(await persisted(), expected);

    // Retrying the same save replaces rather than duplicates.
    const retried = await rosterPost(
      "admin-a",
      pageBody,
      "valid",
      savedVersion
    );
    assert.equal(retried.status, 200);
    assert.deepEqual(await persisted(), expected);

    // A legitimate correction replaces the side's roster; clearing a slot removes it.
    const corrected = officialRosterBody({
      "opening:none": "member-2",
      "direct_attorney:2": "member-1",
    });
    const correctedResponse = await rosterPost(
      "admin-a",
      corrected,
      "valid",
      retried.headers.get("etag") ?? "missing"
    );
    assert.equal(correctedResponse.status, 200);
    assert.deepEqual(await persisted(), [
      { memberId: "member-1", role: "direct_attorney", witnessSlot: 2 },
      { memberId: "member-2", role: "opening", witnessSlot: null },
    ]);

    await prisma.$disconnect();
  } finally {
    for (const [key, value] of Object.entries({
      DATABASE_URL: previousEnvironment.databaseUrl,
      NODE_ENV: previousEnvironment.nodeEnvironment,
      NUMT_PUBLIC_APP_ORIGIN: previousEnvironment.publicOrigin,
      NUMT_AUTH_CSRF_HMAC_KEYS: previousEnvironment.csrfKeys,
      NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION: previousEnvironment.csrfVersion,
    })) {
      if (value === undefined) delete mutableEnvironment[key];
      else mutableEnvironment[key] = value;
    }
    temporary.cleanup();
  }
});
