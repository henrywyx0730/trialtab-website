import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { loadAdminDashboard } from "../lib/authorization/admin-dashboard-client";
import { AuthorizationError } from "../lib/authorization/authorization";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";
import { homepageTournamentDestinations, type HomepageTournament } from "../lib/identity/homepage-client";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

// ADMIN-only, JUDGE-only, and ADMIN + JUDGE accounts in one tournament. Navigation decisions are
// derived from the server's live role grants, and both portals still authorize on the server.
async function withFixture(
  run: (context: {
    database: PrismaClient;
    rolesFor: (userId: string) => Promise<readonly string[]>;
    listFor: (userId: string) => Promise<unknown>;
  }) => Promise<void>
) {
  const temporary = createDisposableTestDatabase("numt-dual-role-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });
  try {
    await database.tournament.create({ data: { id: "t1", name: "NUMT 2026 Fall", rounds: 4, format: "6v6" } });
    await database.user.createMany({ data: [{ id: "admin-only" }, { id: "judge-only" }, { id: "admin-judge" }] });
    const grants: Record<string, ("ADMIN" | "JUDGE")[]> = {
      "admin-only": ["ADMIN"],
      "judge-only": ["JUDGE"],
      "admin-judge": ["ADMIN", "JUDGE"],
    };
    for (const [userId, roles] of Object.entries(grants)) {
      await database.tournamentMembership.create({
        data: {
          id: `m-${userId}`,
          userId,
          tournamentId: "t1",
          role: roles[0],
          roleGrants: { create: roles.map((role) => ({ role })) },
        },
      });
    }
    for (const userId of ["judge-only", "admin-judge"]) {
      await database.judge.create({ data: { id: `j-${userId}`, tournamentId: "t1", name: userId, accessCode: `legacy-${userId}` } });
      await database.tournamentIdentity.create({
        data: { tournamentId: "t1", type: "JUDGE", judgeId: `j-${userId}`, claimedByUserId: userId, claimedAt: new Date() },
      });
    }

    let currentUser = "";
    const handlers = createProtectedTournamentReadHandlers({
      database,
      authenticateRead: async () => ({ userId: currentUser, sessionId: `session-${currentUser}` }),
    });
    const listFor = async (userId: string) => {
      currentUser = userId;
      const response = await handlers.listTournaments(new Request("https://trialtab.test/api/tournaments"));
      assert.equal(response.status, 200);
      return response.json();
    };
    const rolesFor = async (userId: string) =>
      ((await listFor(userId)) as { roles: string[] }[])[0]!.roles;
    await run({ database, rolesFor, listFor });
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
}

// Feeds the real server list response to the browser dashboard loader.
async function dashboardFor(list: unknown) {
  const responses = [
    Response.json({ authenticated: true, user: { id: "user" }, csrfToken: "token" }),
    Response.json(list),
  ];
  return loadAdminDashboard(async () => responses.shift()!);
}

test("the server reports each account's exact live role grants", () =>
  withFixture(async ({ rolesFor }) => {
    assert.deepEqual(await rolesFor("admin-only"), ["ADMIN"]);
    assert.deepEqual(await rolesFor("judge-only"), ["JUDGE"]);
    assert.deepEqual(await rolesFor("admin-judge"), ["ADMIN", "JUDGE"]);
  }));

test("Modern dashboard: ADMIN + JUDGE gets the Judge Portal link, ADMIN-only does not, Judge-only gets no dashboard", () =>
  withFixture(async ({ listFor }) => {
    const adminOnly = await dashboardFor(await listFor("admin-only"));
    assert.equal(adminOnly.kind, "AUTHORIZED");
    assert.equal(adminOnly.kind === "AUTHORIZED" && adminOnly.tournaments[0]!.judge, false);

    const dual = await dashboardFor(await listFor("admin-judge"));
    assert.equal(dual.kind, "AUTHORIZED");
    assert.equal(dual.kind === "AUTHORIZED" && dual.tournaments[0]!.judge, true);

    const judgeOnly = await dashboardFor(await listFor("judge-only"));
    assert.equal(judgeOnly.kind, "FORBIDDEN");
  }));

test("home destinations: Judge-only sees only the Judge Portal, ADMIN-only only management, dual both", () =>
  withFixture(async ({ listFor }) => {
    const destinations = async (userId: string) =>
      homepageTournamentDestinations(((await listFor(userId)) as HomepageTournament[])[0]!).map(({ label }) => label);
    assert.deepEqual(await destinations("admin-only"), ["Manage tournament"]);
    assert.deepEqual(await destinations("judge-only"), ["Open Judge Portal"]);
    assert.deepEqual(await destinations("admin-judge"), ["Manage tournament", "Open Judge Portal"]);
  }));

test("server authorization: each portal requires its own grant, and dual-role keeps both", () =>
  withFixture(async ({ database }) => {
    const policy = createAuthorizationPolicyService({ database });
    const forbidden = async (operation: Promise<unknown>) =>
      assert.rejects(operation, (error: unknown) => error instanceof AuthorizationError && error.code === "FORBIDDEN");

    await policy.requireTournamentAdmin({ userId: "admin-only", tournamentId: "t1" });
    await forbidden(policy.requireTournamentJudge({ userId: "admin-only", tournamentId: "t1" }));

    await policy.requireTournamentJudge({ userId: "judge-only", tournamentId: "t1" });
    await forbidden(policy.requireTournamentAdmin({ userId: "judge-only", tournamentId: "t1" }));

    await policy.requireTournamentAdmin({ userId: "admin-judge", tournamentId: "t1" });
    const judge = await policy.requireTournamentJudge({ userId: "admin-judge", tournamentId: "t1" });
    assert.equal(judge.userId, "admin-judge");

    // Revoking the JUDGE grant removes Judge Portal access (and the link) on the next request.
    await database.tournamentRoleGrant.deleteMany({ where: { membershipId: "m-admin-judge", role: "JUDGE" } });
    await forbidden(policy.requireTournamentJudge({ userId: "admin-judge", tournamentId: "t1" }));
    await policy.requireTournamentAdmin({ userId: "admin-judge", tournamentId: "t1" });
  }));
