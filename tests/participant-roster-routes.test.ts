import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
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

test("production participant Team and roster routes enforce relational scope", async () => {
  const temporary = createDisposableTestDatabase("numt-participant-routes-");
  deployCommittedMigrations(process.cwd(), temporary);
  const previousEnvironment = {
    databaseUrl: process.env.DATABASE_URL,
    nodeEnvironment: process.env.NODE_ENV,
    publicOrigin: process.env.NUMT_PUBLIC_APP_ORIGIN,
    csrfKeys: process.env.NUMT_AUTH_CSRF_HMAC_KEYS,
    csrfVersion: process.env.NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION,
  };
  const mutableEnvironment = process.env as Record<string, string | undefined>;
  const csrfKey = Buffer.alloc(32, 82).toString("base64");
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
    const [teams, teamMembers, pairings, rosters] = await Promise.all([
      import("../app/api/teams/route"),
      import("../app/api/team-members/route"),
      import("../app/api/pairings/route"),
      import("../app/api/rosters/route"),
    ]);
    const { prisma } = await import("../lib/prisma");
    await prisma.tournament.createMany({
      data: [
        { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
        { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
      ],
    });
    await prisma.user.createMany({
      data: [
        { id: "admin-a" },
        { id: "participant-a" },
        { id: "participant-a2" },
        { id: "participant-b" },
        { id: "judge-a" },
        { id: "outsider" },
      ],
    });
    await prisma.tournamentMembership.createMany({
      data: [
        { id: "membership-admin-a", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
        { id: "membership-participant-a", userId: "participant-a", tournamentId: "tournament-a", role: "PARTICIPANT" },
        { id: "membership-participant-a2", userId: "participant-a2", tournamentId: "tournament-a", role: "PARTICIPANT" },
        { id: "membership-participant-b", userId: "participant-b", tournamentId: "tournament-b", role: "PARTICIPANT" },
        { id: "membership-judge-a", userId: "judge-a", tournamentId: "tournament-a", role: "JUDGE" },
      ],
    });
    await backfillFixtureRoleGrants(prisma);
    await prisma.team.createMany({
      data: [
        { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101", name: "Alpha" },
        { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102", name: "Beta" },
        { id: "team-a3", tournamentId: "tournament-a", teamNumber: "103", name: "Other" },
        { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201", name: "Foreign" },
        { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202", name: "Foreign Two" },
      ],
    });
    await prisma.teamMember.createMany({
      data: [
        { id: "member-a1", teamId: "team-a1", name: "Participant A" },
        { id: "member-a1-second", teamId: "team-a1", name: "Teammate" },
        { id: "member-a2", teamId: "team-a2", name: "Opponent" },
        { id: "member-b1", teamId: "team-b1", name: "Foreign Member" },
      ],
    });
    await prisma.tournamentIdentity.createMany({
      data: [
        { id: "identity-a", tournamentId: "tournament-a", type: "PARTICIPANT", claimedByUserId: "participant-a", teamMemberId: "member-a1", claimedAt: new Date() },
        { id: "identity-a2", tournamentId: "tournament-a", type: "PARTICIPANT", claimedByUserId: "participant-a2", teamMemberId: "member-a2", claimedAt: new Date() },
        { id: "identity-b", tournamentId: "tournament-b", type: "PARTICIPANT", claimedByUserId: "participant-b", teamMemberId: "member-b1", claimedAt: new Date() },
      ],
    });
    await prisma.pairing.createMany({
      data: [
        { id: "pairing-a", tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-a1", defenseId: "team-a2", room: "A101", presidingJudgeName: "Private Judge" },
        { id: "pairing-other-a", tournamentId: "tournament-a", roundNumber: 2, prosecutionId: "team-a2", defenseId: "team-a3", room: "A102" },
        { id: "pairing-b", tournamentId: "tournament-b", roundNumber: 1, prosecutionId: "team-b1", defenseId: "team-b2", room: "B201" },
      ],
    });
    await prisma.roundRoleAssignment.createMany({
      data: [
        { id: "roster-a", pairingId: "pairing-a", teamId: "team-a1", memberId: "member-a1", side: "P", role: "opening" },
        { id: "roster-opponent", pairingId: "pairing-a", teamId: "team-a2", memberId: "member-a2", side: "D", role: "opening" },
      ],
    });

    const sessions = createSessionLifecycleService({ database: prisma });
    const sessionMap = new Map<
      string,
      Awaited<ReturnType<typeof sessions.createForUser>>
    >();
    for (const userId of [
      "admin-a",
      "participant-a",
      "participant-a2",
      "participant-b",
      "judge-a",
      "outsider",
    ]) {
      sessionMap.set(userId, await sessions.createForUser({ userId, now: new Date() }));
    }
    const sessionConfiguration = parseSessionSecurityConfiguration({
      applicationOrigin: "https://numt.example",
      environment: "test",
    });
    const csrfKeyring = parseCsrfKeyring({
      activeKeyVersion: "test",
      encodedKeys: `test:${csrfKey}`,
    });

    function headers(userId?: string, mutation = false) {
      const result = new Headers();
      if (!userId) return result;
      const session = sessionMap.get(userId);
      assert.ok(session);
      result.set(
        "cookie",
        `${sessionConfiguration.cookieName}=${session.token}`
      );
      if (mutation) {
        result.set("origin", "https://numt.example");
        result.set("sec-fetch-site", "same-origin");
        result.set("content-type", "application/json");
        result.set(
          "x-numt-csrf",
          createSessionCsrfToken(session.session.id, csrfKeyring)
        );
      }
      return result;
    }

    const participantReads = await Promise.all([
      teams.GET(new Request("https://numt.example/api/teams?tournamentId=tournament-a", { headers: headers("participant-a") })),
      teamMembers.GET(new Request("https://numt.example/api/team-members?teamId=team-a1", { headers: headers("participant-a") })),
      pairings.GET(new Request("https://numt.example/api/pairings?tournamentId=tournament-a", { headers: headers("participant-a") })),
      rosters.GET(new Request("https://numt.example/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P", { headers: headers("participant-a") })),
    ]);
    participantReads.forEach((response) => assert.equal(response.status, 200));
    const participantTeams = (await participantReads[0].json()) as Array<Record<string, unknown>>;
    const participantMembers = (await participantReads[1].json()) as Array<Record<string, unknown>>;
    const participantPairings = (await participantReads[2].json()) as Array<Record<string, unknown>>;
    const participantRoster = (await participantReads[3].json()) as Array<Record<string, unknown>>;
    const prosecutionRosterVersion = participantReads[3].headers.get("etag");
    assert.ok(prosecutionRosterVersion);
    assert.deepEqual(participantTeams.map(({ id }) => id), ["team-a1"]);
    assert.deepEqual(participantMembers.map(({ id }) => id), ["member-a1", "member-a1-second"]);
    assert.deepEqual(participantPairings.map(({ id }) => id), ["pairing-a"]);
    assert.deepEqual(participantRoster, [
      { memberId: "member-a1", role: "opening", witnessSlot: null },
    ]);
    assert.doesNotMatch(
      JSON.stringify({ participantTeams, participantMembers, participantPairings, participantRoster }),
      /team-a3|pairing-other-a|Private Judge|roster-opponent|Foreign Member/
    );

    const deniedReads = [
      await teamMembers.GET(new Request("https://numt.example/api/team-members?teamId=team-a2", { headers: headers("participant-a") })),
      await teamMembers.GET(new Request("https://numt.example/api/team-members?teamId=team-a1", { headers: headers("participant-a2") })),
      await pairings.GET(new Request("https://numt.example/api/pairings?tournamentId=tournament-b", { headers: headers("participant-a") })),
      await rosters.GET(new Request("https://numt.example/api/rosters?pairingId=pairing-a&teamId=team-a2&side=D", { headers: headers("participant-a") })),
      await rosters.GET(new Request("https://numt.example/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P", { headers: headers("participant-a2") })),
      await teams.GET(new Request("https://numt.example/api/teams?tournamentId=tournament-a", { headers: headers("participant-b") })),
      await teams.GET(new Request("https://numt.example/api/teams?tournamentId=tournament-a", { headers: headers("judge-a") })),
      await teams.GET(new Request("https://numt.example/api/teams?tournamentId=tournament-a", { headers: headers("outsider") })),
      await teams.GET(new Request("https://numt.example/api/teams?tournamentId=tournament-a")),
    ];
    assert.ok(deniedReads.every((response) => [401, 403, 404].includes(response.status)));

    const adminTeams = await teams.GET(
      new Request("https://numt.example/api/teams?tournamentId=tournament-a", {
        headers: headers("admin-a"),
      })
    );
    assert.equal(adminTeams.status, 200);
    assert.deepEqual(
      ((await adminTeams.json()) as Array<Record<string, unknown>>).map(({ id }) => id),
      ["team-a1", "team-a2", "team-a3"]
    );
    const adminReads = await Promise.all([
      teamMembers.GET(new Request("https://numt.example/api/team-members?teamId=team-a2", { headers: headers("admin-a") })),
      pairings.GET(new Request("https://numt.example/api/pairings?tournamentId=tournament-a", { headers: headers("admin-a") })),
      rosters.GET(new Request("https://numt.example/api/rosters?pairingId=pairing-a&teamId=team-a2&side=D", { headers: headers("admin-a") })),
    ]);
    adminReads.forEach((response) => assert.equal(response.status, 200));
    const defenseRosterVersion = adminReads[2].headers.get("etag");
    assert.ok(defenseRosterVersion);

    function rosterPost(
      userId: string | undefined,
      body: unknown,
      includeCsrf = true,
      rosterVersion: string = prosecutionRosterVersion ?? "missing"
    ) {
      const requestHeaders = headers(userId, includeCsrf);
      if (!includeCsrf) {
        requestHeaders.set("origin", "https://numt.example");
        requestHeaders.set("sec-fetch-site", "same-origin");
        requestHeaders.set("content-type", "application/json");
      }
      requestHeaders.set("if-match", rosterVersion);
      return rosters.POST(
        new Request("https://numt.example/api/rosters", {
          method: "POST",
          headers: requestHeaders,
          body: JSON.stringify(body),
        })
      );
    }
    const participantBody = {
      pairingId: "pairing-a",
      teamId: "team-a1",
      side: "P",
      assignments: [
        { memberId: "member-a1-second", side: "P", role: "opening", witnessSlot: null },
      ],
    };
    assert.equal((await rosterPost(undefined, participantBody, false)).status, 401);
    assert.equal((await rosterPost("participant-a", participantBody, false)).status, 403);
    const judgeSession = sessionMap.get("judge-a");
    assert.ok(judgeSession);
    assert.equal(
      (await sessions.resolveToken({
        token: judgeSession.token,
        now: new Date(),
        refresh: false,
      })).kind,
      "VALID"
    );
    const judgeWrite = await rosterPost("judge-a", participantBody);
    assert.equal(judgeWrite.status, 403, await judgeWrite.clone().text());
    assert.equal((await rosterPost("participant-b", participantBody)).status, 404);
    assert.equal(
      (await rosterPost("participant-a", { ...participantBody, teamId: "team-a2", side: "D", assignments: [{ memberId: "member-a2", side: "D", role: "opening", witnessSlot: null }] })).status,
      403
    );
    const participantSaved = await rosterPost("participant-a", participantBody);
    assert.equal(participantSaved.status, 403);
    const defenseBody = { ...participantBody, teamId: "team-a2", side: "D", assignments: [{ memberId: "member-a2", side: "D", role: "opening", witnessSlot: null }] };
    const defenseSaved = await rosterPost(
      "participant-a2",
      defenseBody,
      true,
      defenseRosterVersion
    );
    assert.equal(defenseSaved.status, 403);
    assert.equal(
      (
        await rosterPost(
          "admin-a",
          defenseBody,
          true,
          defenseRosterVersion
        )
      ).status,
      200
    );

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
