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


test("an assigned ADMIN + JUDGE submits a Ballot; ADMIN-only and unassigned Judges are refused", async () => {
  const temporary = createDisposableTestDatabase("numt-dual-role-ballot-");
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
  const csrfKey = Buffer.alloc(32, 94).toString("base64");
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
          url: pathToFileURL(resolve("node_modules/next/dist/compiled/server-only/empty.js")).href,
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
    const { createAuthorizationPolicyService } = await import("../lib/authorization/authorization-policy");
    await prisma.tournament.create({
      data: { id: "t1", name: "NUMT 2026 Fall", rounds: 4, format: "4v4" },
    });
    await prisma.team.createMany({
      data: [
        { id: "team-1", tournamentId: "t1", teamNumber: "101" },
        { id: "team-2", tournamentId: "t1", teamNumber: "102" },
      ],
    });
    await prisma.pairing.createMany({
      data: [
        { id: "pairing-assigned", tournamentId: "t1", roundNumber: 1, prosecutionId: "team-1", defenseId: "team-2" },
        { id: "pairing-other", tournamentId: "t1", roundNumber: 2, prosecutionId: "team-2", defenseId: "team-1" },
      ],
    });
    await prisma.judge.createMany({
      data: [
        { id: "judge-dual", tournamentId: "t1", name: "Dual Role Judge", accessCode: "legacy-dual" },
        { id: "judge-unassigned", tournamentId: "t1", name: "Unassigned Judge", accessCode: "legacy-unassigned" },
      ],
    });
    await prisma.user.createMany({
      data: [{ id: "user-dual" }, { id: "user-admin" }, { id: "user-unassigned" }],
    });
    await prisma.tournamentMembership.createMany({
      data: [
        { id: "m-dual", userId: "user-dual", tournamentId: "t1", role: "ADMIN" },
        { id: "m-admin", userId: "user-admin", tournamentId: "t1", role: "ADMIN" },
        { id: "m-unassigned", userId: "user-unassigned", tournamentId: "t1", role: "JUDGE" },
      ],
    });
    await backfillFixtureRoleGrants(prisma);
    // The dual-role account holds ADMIN and JUDGE grants on one membership.
    await prisma.tournamentRoleGrant.create({ data: { membershipId: "m-dual", role: "JUDGE" } });
    await prisma.tournamentIdentity.createMany({
      data: [
        { id: "identity-dual", tournamentId: "t1", type: "JUDGE", claimedByUserId: "user-dual", judgeId: "judge-dual", claimedAt: now },
        { id: "identity-unassigned", tournamentId: "t1", type: "JUDGE", claimedByUserId: "user-unassigned", judgeId: "judge-unassigned", claimedAt: now },
      ],
    });
    await prisma.judgeAssignment.create({
      data: { id: "assignment-dual", pairingId: "pairing-assigned", judgeId: "judge-dual", position: "PRESIDING", status: "assigned" },
    });
    const grantsBefore = await prisma.tournamentRoleGrant.findMany({
      orderBy: [{ membershipId: "asc" }, { role: "asc" }],
      select: { membershipId: true, role: true },
    });

    const sessions = createSessionLifecycleService({ database: prisma });
    const dual = await sessions.createForUser({ userId: "user-dual", now });
    const adminOnly = await sessions.createForUser({ userId: "user-admin", now });
    const unassigned = await sessions.createForUser({ userId: "user-unassigned", now });
    const sessionConfiguration = parseSessionSecurityConfiguration({ applicationOrigin: origin, environment: "test" });
    const csrfKeyring = parseCsrfKeyring({ activeKeyVersion: "test", encodedKeys: `test:${csrfKey}` });
    const mutation = (session: typeof dual) =>
      new Headers({
        cookie: `${sessionConfiguration.cookieName}=${session.token}`,
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "x-numt-csrf": createSessionCsrfToken(session.session.id, csrfKeyring),
      });
    const create = (session: typeof dual, pairingId: string) =>
      route.POST(
        new Request(`${origin}/api/judge/ballots`, {
          method: "POST",
          headers: mutation(session),
          body: JSON.stringify({ pairingId, scores: completeScores(), awardNominations: [] }),
        })
      );
    const submit = (ballotId: string, expectedRevisionNumber: number) =>
      route.PATCH(
        new Request(`${origin}/api/judge/ballots`, {
          method: "PATCH",
          headers: mutation(dual),
          body: JSON.stringify({ action: "SUBMIT", ballotId, expectedRevisionNumber, scores: completeScores(), awardNominations: [] }),
        })
      );

    // ADMIN-only never gains Judge access; an unassigned Judge cannot score a pairing.
    assert.equal((await create(adminOnly, "pairing-assigned")).status, 403);
    assert.equal((await create(unassigned, "pairing-assigned")).status, 403);
    // Even the dual-role account cannot score a pairing it is not assigned to.
    assert.equal((await create(dual, "pairing-other")).status, 403);
    assert.equal(await prisma.ballot.count(), 0);

    // The assigned ADMIN + JUDGE drafts and submits through the Judge Portal API.
    const created = await create(dual, "pairing-assigned");
    assert.equal(created.status, 201);
    const draft = (await created.json()) as { ballot: { id: string; judgeName: string }; revisionNumber: number };
    assert.equal(draft.ballot.judgeName, "Dual Role Judge");
    const submitted = await submit(draft.ballot.id, draft.revisionNumber);
    assert.equal(submitted.status, 200);
    const result = (await submitted.json()) as { ballot: { lifecycleStatus: string; submitted: boolean } };
    assert.equal(result.ballot.lifecycleStatus, "SUBMITTED");
    assert.equal(result.ballot.submitted, true);

    const stored = await prisma.ballot.findUniqueOrThrow({
      where: { id: draft.ballot.id },
      include: { revisions: { orderBy: { revisionNumber: "asc" } } },
    });
    assert.equal(stored.provenance, "JUDGE_ONLINE");
    assert.equal(stored.lifecycleStatus, "SUBMITTED");
    assert.ok(stored.revisions.every(({ actorRole }) => actorRole === "JUDGE"));
    const revisionCount = stored.revisions.length;

    // A duplicate submission is refused and adds no revision.
    const duplicate = await submit(draft.ballot.id, draft.revisionNumber);
    assert.notEqual(duplicate.status, 200);
    assert.equal(
      await prisma.ballotRevision.count({ where: { ballotId: draft.ballot.id } }),
      revisionCount
    );

    // Judging changed no role: ADMIN and JUDGE grants are exactly as before.
    assert.deepEqual(
      await prisma.tournamentRoleGrant.findMany({
        orderBy: [{ membershipId: "asc" }, { role: "asc" }],
        select: { membershipId: true, role: true },
      }),
      grantsBefore
    );
    const policy = createAuthorizationPolicyService({ database: prisma });
    await policy.requireTournamentAdmin({ userId: "user-dual", tournamentId: "t1" });
    await assert.rejects(policy.requireTournamentAdmin({ userId: "user-unassigned", tournamentId: "t1" }));
  } finally {
    const { prisma } = await import("../lib/prisma").catch(() => ({ prisma: null }));
    await prisma?.$disconnect();
    const restore = (key: keyof typeof previousEnvironment, environmentKey: string) => {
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
