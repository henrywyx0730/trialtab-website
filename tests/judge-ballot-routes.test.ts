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

function completeScores() {
  const scores: Array<{
    side: "P" | "D";
    category: string;
    slot: number | null;
    value: number;
  }> = [
    { side: "P", category: "opening", slot: null, value: 8 },
    { side: "D", category: "opening", slot: null, value: 7 },
    { side: "P", category: "closing", slot: null, value: 9 },
    { side: "D", category: "closing", slot: null, value: 8 },
  ];
  for (let slot = 1; slot <= 2; slot += 1) {
    scores.push(
      { side: "P", category: "direct_exam", slot, value: 8 },
      { side: "P", category: "witness_direct", slot, value: 8 },
      { side: "P", category: "witness_cross", slot, value: 7 },
      { side: "D", category: "cross_exam", slot, value: 7 },
      { side: "D", category: "direct_exam", slot, value: 8 },
      { side: "D", category: "witness_direct", slot, value: 8 },
      { side: "D", category: "witness_cross", slot, value: 7 },
      { side: "P", category: "cross_exam", slot, value: 7 }
    );
  }
  return scores;
}

function scoreValueMap(
  scores: ReadonlyArray<{
    side: string;
    category: string;
    slot: number | null;
    value: number | null;
  }>
) {
  return new Map(
    scores.map(({ side, category, slot, value }) => [
      `${side}:${category}:${slot ?? "none"}`,
      value,
    ])
  );
}

test("production Judge Ballot route enforces relational ownership and audited lifecycle", async () => {
  const temporary = createDisposableTestDatabase("numt-judge-ballot-routes-");
  deployCommittedMigrations(process.cwd(), temporary);
  const previousEnvironment = {
    databaseUrl: process.env.DATABASE_URL,
    nodeEnvironment: process.env.NODE_ENV,
    publicOrigin: process.env.NUMT_PUBLIC_APP_ORIGIN,
    csrfKeys: process.env.NUMT_AUTH_CSRF_HMAC_KEYS,
    csrfVersion: process.env.NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION,
  };
  const mutableEnvironment = process.env as Record<string, string | undefined>;
  const origin = "https://numt.example";
  const now = new Date("2030-01-02T03:04:05.000Z");
  const csrfKey = Buffer.alloc(32, 93).toString("base64");
  mutableEnvironment.DATABASE_URL = temporary.databaseUrl;
  mutableEnvironment.NODE_ENV = "test";
  mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN = origin;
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
    const route = await import("../app/api/judge/ballots/route");
    const { prisma } = await import("../lib/prisma");
    await prisma.tournament.create({
      data: {
        id: "tournament-a",
        name: "Tournament A",
        rounds: 4,
        format: "4v4",
      },
    });
    await prisma.team.createMany({
      data: [
        { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
        { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
      ],
    });
    await prisma.pairing.createMany({
      data: [
        {
          id: "pairing-a",
          tournamentId: "tournament-a",
          roundNumber: 1,
          prosecutionId: "team-a1",
          defenseId: "team-a2",
        },
        {
          id: "pairing-unassigned",
          tournamentId: "tournament-a",
          roundNumber: 2,
          prosecutionId: "team-a2",
          defenseId: "team-a1",
        },
      ],
    });
    await prisma.judge.createMany({
      data: [
        {
          id: "judge-a",
          tournamentId: "tournament-a",
          name: "Judge A",
          accessCode: "legacy-a",
        },
        {
          id: "judge-b",
          tournamentId: "tournament-a",
          name: "Judge B",
          accessCode: "legacy-b",
        },
      ],
    });
    await prisma.user.createMany({
      data: [
        { id: "judge-user-a" },
        { id: "judge-user-b" },
        { id: "admin-a" },
      ],
    });
    await prisma.tournamentMembership.createMany({
      data: [
        {
          id: "membership-judge-a",
          userId: "judge-user-a",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
        {
          id: "membership-judge-b",
          userId: "judge-user-b",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
        {
          id: "membership-admin-a",
          userId: "admin-a",
          tournamentId: "tournament-a",
          role: "ADMIN",
        },
      ],
    });
    await backfillFixtureRoleGrants(prisma);
    await prisma.tournamentIdentity.createMany({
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
          id: "identity-judge-b",
          tournamentId: "tournament-a",
          type: "JUDGE",
          claimedByUserId: "judge-user-b",
          judgeId: "judge-b",
          claimedAt: now,
        },
      ],
    });
    await prisma.judgeAssignment.createMany({
      data: [
        {
          id: "assignment-a",
          pairingId: "pairing-a",
          judgeId: "judge-a",
          position: "SCORING",
          status: "assigned",
        },
        {
          id: "assignment-b",
          pairingId: "pairing-a",
          judgeId: "judge-b",
          position: "PRESIDING",
          status: "assigned",
        },
      ],
    });

    const sessions = createSessionLifecycleService({ database: prisma });
    const judgeSessionA = await sessions.createForUser({
      userId: "judge-user-a",
      now,
    });
    const judgeSessionB = await sessions.createForUser({
      userId: "judge-user-b",
      now,
    });
    const adminSession = await sessions.createForUser({
      userId: "admin-a",
      now,
    });
    const sessionConfiguration = parseSessionSecurityConfiguration({
      applicationOrigin: origin,
      environment: "test",
    });
    const csrfKeyring = parseCsrfKeyring({
      activeKeyVersion: "test",
      encodedKeys: `test:${csrfKey}`,
    });

    function headers(
      session: typeof judgeSessionA,
      mutation = false,
      validCsrf = true
    ) {
      const headers = new Headers({
        cookie: `${sessionConfiguration.cookieName}=${session.token}`,
      });
      if (mutation) {
        headers.set("origin", origin);
        headers.set("sec-fetch-site", "same-origin");
        headers.set("content-type", "application/json");
        headers.set(
          "x-numt-csrf",
          validCsrf
            ? createSessionCsrfToken(session.session.id, csrfKeyring)
            : "invalid"
        );
      }
      return headers;
    }

    const unauthenticated = await route.GET(
      new Request(`${origin}/api/judge/ballots?pairingId=pairing-a`)
    );
    assert.equal(unauthenticated.status, 401);

    const adminDenied = await route.GET(
      new Request(`${origin}/api/judge/ballots?pairingId=pairing-a`, {
        headers: headers(adminSession),
      })
    );
    assert.equal(adminDenied.status, 403);

    const empty = await route.GET(
      new Request(`${origin}/api/judge/ballots?pairingId=pairing-a`, {
        headers: headers(judgeSessionA),
      })
    );
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { ballot: null });
    assert.equal(empty.headers.get("cache-control"), "private, no-store");

    const unassigned = await route.GET(
      new Request(
        `${origin}/api/judge/ballots?pairingId=pairing-unassigned`,
        { headers: headers(judgeSessionA) }
      )
    );
    assert.equal(unassigned.status, 403);

    const csrfDenied = await route.POST(
      new Request(`${origin}/api/judge/ballots`, {
        method: "POST",
        headers: headers(judgeSessionA, true, false),
        body: JSON.stringify({ pairingId: "pairing-a", scores: [] }),
      })
    );
    assert.equal(csrfDenied.status, 403);

    const foreignOriginHeaders = headers(judgeSessionA, true);
    foreignOriginHeaders.set("origin", "https://attacker.example");
    const foreignOriginDenied = await route.POST(
      new Request(`${origin}/api/judge/ballots`, {
        method: "POST",
        headers: foreignOriginHeaders,
        body: JSON.stringify({ pairingId: "pairing-a", scores: [] }),
      })
    );
    assert.equal(foreignOriginDenied.status, 403);
    assert.equal(await prisma.ballot.count(), 0);

    await prisma.user.update({
      where: { id: "judge-user-a" },
      data: { status: "DISABLED", disabledAt: now },
    });
    const disabledJudgeDenied = await route.GET(
      new Request(`${origin}/api/judge/ballots?pairingId=pairing-a`, {
        headers: headers(judgeSessionA),
      })
    );
    assert.equal(disabledJudgeDenied.status, 401);
    await prisma.user.update({
      where: { id: "judge-user-a" },
      data: { status: "ACTIVE", disabledAt: null },
    });

    const created = await route.POST(
      new Request(`${origin}/api/judge/ballots`, {
        method: "POST",
        headers: headers(judgeSessionA, true),
        body: JSON.stringify({
          pairingId: "pairing-a",
          judgeName: "Attacker supplied name",
          scores: completeScores().slice(0, 2),
          awardNominations: [],
        }),
      })
    );
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as {
      ballot: { id: string; judgeName: string; lifecycleStatus: string };
      revisionNumber: number;
    };
    assert.equal(createdBody.ballot.judgeName, "Judge A");
    assert.equal(createdBody.ballot.lifecycleStatus, "DRAFT");
    assert.equal(createdBody.revisionNumber, 1);

    const otherJudgeRead = await route.GET(
      new Request(`${origin}/api/judge/ballots?pairingId=pairing-a`, {
        headers: headers(judgeSessionB),
      })
    );
    assert.equal(otherJudgeRead.status, 200);
    assert.deepEqual(await otherJudgeRead.json(), { ballot: null });

    const otherJudgeWrite = await route.PATCH(
      new Request(`${origin}/api/judge/ballots`, {
        method: "PATCH",
        headers: headers(judgeSessionB, true),
        body: JSON.stringify({
          action: "SAVE",
          ballotId: createdBody.ballot.id,
          expectedRevisionNumber: 1,
          scores: completeScores(),
          awardNominations: [],
        }),
      })
    );
    assert.equal(otherJudgeWrite.status, 404);

    await prisma.tournamentRoleGrant.delete({
      where: {
        membershipId_role: { membershipId: "membership-judge-a", role: "JUDGE" },
      },
    });
    const changedRole = await route.GET(
      new Request(`${origin}/api/judge/ballots?pairingId=pairing-a`, {
        headers: headers(judgeSessionA),
      })
    );
    assert.equal(changedRole.status, 403);
    await prisma.tournamentRoleGrant.create({
      data: { membershipId: "membership-judge-a", role: "JUDGE" },
    });

    const saved = await route.PATCH(
      new Request(`${origin}/api/judge/ballots`, {
        method: "PATCH",
        headers: headers(judgeSessionA, true),
        body: JSON.stringify({
          action: "SAVE",
          ballotId: createdBody.ballot.id,
          expectedRevisionNumber: 1,
          judgeName: "Another spoofed name",
          scores: completeScores(),
          awardNominations: [],
        }),
      })
    );
    assert.equal(saved.status, 200);
    const savedBody = (await saved.json()) as {
      ballot: { judgeName: string };
      revisionNumber: number;
    };
    assert.equal(savedBody.ballot.judgeName, "Judge A");
    assert.equal(savedBody.revisionNumber, 2);

    const invalidSubmission = await route.PATCH(
      new Request(`${origin}/api/judge/ballots`, {
        method: "PATCH",
        headers: headers(judgeSessionA, true),
        body: JSON.stringify({
          action: "SUBMIT",
          ballotId: createdBody.ballot.id,
          expectedRevisionNumber: 2,
          scores: completeScores().slice(0, -1),
          awardNominations: [],
        }),
      })
    );
    assert.equal(invalidSubmission.status, 400);
    assert.deepEqual(await invalidSubmission.json(), {
      error: "INVALID_SCORING",
    });
    const afterInvalidSubmission = await prisma.ballot.findUniqueOrThrow({
      where: { id: createdBody.ballot.id },
      include: { scores: true, revisions: true },
    });
    assert.equal(afterInvalidSubmission.lifecycleStatus, "DRAFT");
    assert.equal(afterInvalidSubmission.submitted, false);
    assert.equal(afterInvalidSubmission.scores.length, 20);
    assert.deepEqual(
      scoreValueMap(afterInvalidSubmission.scores),
      scoreValueMap(completeScores())
    );
    assert.equal(afterInvalidSubmission.revisions.length, 2);

    const stale = await route.PATCH(
      new Request(`${origin}/api/judge/ballots`, {
        method: "PATCH",
        headers: headers(judgeSessionA, true),
        body: JSON.stringify({
          action: "SAVE",
          ballotId: createdBody.ballot.id,
          expectedRevisionNumber: 1,
          scores: completeScores(),
          awardNominations: [],
        }),
      })
    );
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: "CONCURRENT_MODIFICATION" });

    const submitted = await route.PATCH(
      new Request(`${origin}/api/judge/ballots`, {
        method: "PATCH",
        headers: headers(judgeSessionA, true),
        body: JSON.stringify({
          action: "SUBMIT",
          ballotId: createdBody.ballot.id,
          expectedRevisionNumber: 2,
          scores: completeScores(),
          awardNominations: [],
        }),
      })
    );
    assert.equal(submitted.status, 200);
    const submittedBody = (await submitted.json()) as {
      ballot: {
        lifecycleStatus: string;
        submitted: boolean;
        prosecutionTotal: number;
        defenseTotal: number;
        winnerTeamId: string;
        margin: number;
        scores: ReturnType<typeof completeScores>;
      };
      revisionNumber: number;
    };
    assert.equal(submittedBody.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(submittedBody.ballot.submitted, true);
    assert.equal(submittedBody.ballot.prosecutionTotal, 77);
    assert.equal(submittedBody.ballot.defenseTotal, 75);
    assert.equal(submittedBody.ballot.winnerTeamId, "team-a1");
    assert.equal(submittedBody.ballot.margin, 2);
    assert.equal(submittedBody.ballot.scores.length, 20);
    assert.equal(submittedBody.revisionNumber, 3);

    const repeated = await route.PATCH(
      new Request(`${origin}/api/judge/ballots`, {
        method: "PATCH",
        headers: headers(judgeSessionA, true),
        body: JSON.stringify({
          action: "SUBMIT",
          ballotId: createdBody.ballot.id,
          expectedRevisionNumber: 3,
          scores: completeScores(),
          awardNominations: [],
        }),
      })
    );
    assert.equal(repeated.status, 409);

    const storedSubmitted = await prisma.ballot.findUniqueOrThrow({
      where: { id: createdBody.ballot.id },
      include: { scores: true, revisions: true },
    });
    assert.equal(storedSubmitted.prosecutionTotal, 77);
    assert.equal(storedSubmitted.defenseTotal, 75);
    assert.equal(storedSubmitted.winnerTeamId, "team-a1");
    assert.equal(storedSubmitted.margin, 2);
    assert.equal(storedSubmitted.scores.length, 20);
    assert.deepEqual(
      scoreValueMap(storedSubmitted.scores),
      scoreValueMap(completeScores())
    );
    assert.equal(storedSubmitted.revisions.length, 3);

    await prisma.judgeAssignment.update({
      where: { id: "assignment-a" },
      data: { status: "cancelled" },
    });
    const revoked = await route.GET(
      new Request(`${origin}/api/judge/ballots?pairingId=pairing-a`, {
        headers: headers(judgeSessionA),
      })
    );
    assert.equal(revoked.status, 403);

    assert.equal(
      await prisma.ballot.count({
        where: {
          judgeAssignmentId: "assignment-a",
          pairingId: "pairing-a",
        },
      }),
      1
    );
    assert.equal(
      await prisma.ballotRevision.count({
        where: { ballotId: createdBody.ballot.id },
      }),
      3
    );
  } finally {
    const { prisma } = await import("../lib/prisma").catch(() => ({
      prisma: null,
    }));
    await prisma?.$disconnect();
    const restore = (
      key: keyof typeof previousEnvironment,
      environmentKey: string
    ) => {
      const value = previousEnvironment[key];
      if (value === undefined) delete mutableEnvironment[environmentKey];
      else mutableEnvironment[environmentKey] = value;
    };
    restore("databaseUrl", "DATABASE_URL");
    restore("nodeEnvironment", "NODE_ENV");
    restore("publicOrigin", "NUMT_PUBLIC_APP_ORIGIN");
    restore("csrfKeys", "NUMT_AUTH_CSRF_HMAC_KEYS");
    restore("csrfVersion", "NUMT_AUTH_CSRF_ACTIVE_KEY_VERSION");
    temporary.cleanup();
  }
});
