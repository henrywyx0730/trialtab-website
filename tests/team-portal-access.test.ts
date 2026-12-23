import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";
import { createRosterMutationHandlers } from "../lib/authorization/roster-mutations";
import { createTeamAccessHandlers } from "../lib/authorization/team-access";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const ORIGIN = "https://trialtab.example";
const NOW = new Date("2030-05-01T12:00:00.000Z");

test("Admin grants/revokes Team Access; participant can save own Round Roster only", async () => {
  const temporary = createDisposableTestDatabase("numt-team-access-");
  deployCommittedMigrations(process.cwd(), temporary);
  const adapter = new PrismaBetterSqlite3({ url: temporary.databaseUrl });
  const database = new PrismaClient({ adapter });

  try {
    const csrfKey = Buffer.alloc(32, 77).toString("base64");
    const sessionConfig = parseSessionSecurityConfiguration({
      applicationOrigin: ORIGIN,
      environment: "test",
    });
    const csrfKeyring = parseCsrfKeyring({
      encodedKeys: `k1:${csrfKey}`,
      activeKeyVersion: "k1",
    });
    const sessionLifecycle = createSessionLifecycleService({ database });
    const sessionRequest = createSessionRequestService({
      lifecycleService: sessionLifecycle,
      getConfiguration: () => sessionConfig,
      getCsrfKeyring: () => csrfKeyring,
      async renewCookie() {},
    });
    const authService = createAuthenticatedAuthorizationService({
      policy: createAuthorizationPolicyService({ database }),
      resolveAuthenticatedRequest: sessionRequest.resolveAuthenticatedRequest,
      validateAuthenticatedRequestMutation:
        sessionRequest.validateAuthenticatedRequestMutation,
    });

    const teamAccessHandlers = createTeamAccessHandlers({
      database,
      authenticateRead: authService.authenticateRead,
      authenticateMutation: authService.authenticateMutation,
      now: () => NOW,
    });
    const readHandlers = createProtectedTournamentReadHandlers({
      database,
      authenticateRead: authService.authenticateRead,
      now: () => NOW,
    });
    const rosterHandlers = createRosterMutationHandlers({
      database,
      authenticateMutation: authService.authenticateMutation,
      now: () => NOW,
    });

    const adminUser = await database.user.create({
      data: {
        status: "ACTIVE",
        emails: {
          create: {
            displayEmail: "admin@trialtab.example",
            normalizedEmail: "admin@trialtab.example",
            isPrimary: true,
            verifiedAt: NOW,
          },
        },
      },
    });
    const tournament = await database.tournament.create({
      data: {
        name: "NUMT 2027 Winter",
        rounds: 4,
        format: "4v4",
      },
    });
    await database.tournamentMembership.create({
      data: {
        userId: adminUser.id,
        tournamentId: tournament.id,
        role: "ADMIN",
      },
    });
    await backfillFixtureRoleGrants(database);

    const team1 = await database.team.create({
      data: { tournamentId: tournament.id, teamNumber: "101", name: null },
    });
    const team2 = await database.team.create({
      data: { tournamentId: tournament.id, teamNumber: "102", name: null },
    });
    const m1 = await database.teamMember.create({
      data: { teamId: team1.id, name: "Alice Chen" },
    });
    const m2 = await database.teamMember.create({
      data: { teamId: team2.id, name: "Bob Lin" },
    });
    const pairing = await database.pairing.create({
      data: {
        tournamentId: tournament.id,
        roundNumber: 1,
        prosecutionId: team1.id,
        defenseId: team2.id,
        room: "Room 10",
      },
    });

    async function makeSessionHeaders(userId: string) {
      const issued = await sessionLifecycle.createForUser({
        userId,
        now: NOW,
      });
      const csrfToken = createSessionCsrfToken(issued.session.id, csrfKeyring);
      return {
        cookie: `${sessionConfig.cookieName}=${issued.token}`,
        csrfToken,
      };
    }

    const adminSession = await makeSessionHeaders(adminUser.id);

    const req = (
      session: { cookie: string; csrfToken: string },
      method: string,
      path: string,
      body?: unknown,
      extraHeaders?: Record<string, string>
    ) =>
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          cookie: session.cookie,
          ...(method !== "GET"
            ? {
                origin: ORIGIN,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
                "x-numt-csrf": session.csrfToken,
              }
            : {}),
          ...extraHeaders,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // 1. Admin grants captain access for Team 101 (new user auto-created).
    const addRes = await teamAccessHandlers.addTeamAccess(
      req(adminSession, "POST", "/api/teams/access", {
        tournamentId: tournament.id,
        teamId: team1.id,
        email: "captain101@school.edu",
        displayName: "Alice Chen",
      })
    );
    assert.equal(addRes.status, 200);
    const addedBody = (await addRes.json()) as {
      accounts: Array<{ userId: string; email: string; teamMemberId: string }>;
    };
    assert.equal(addedBody.accounts.length, 1);
    assert.equal(addedBody.accounts[0].email, "captain101@school.edu");
    assert.equal(addedBody.accounts[0].teamMemberId, m1.id);
    const captainUserId = addedBody.accounts[0].userId;

    // 2. Same user cannot also be assigned to Team 102 in the same tournament.
    const conflictRes = await teamAccessHandlers.addTeamAccess(
      req(adminSession, "POST", "/api/teams/access", {
        tournamentId: tournament.id,
        teamId: team2.id,
        email: "captain101@school.edu",
      })
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(((await conflictRes.json()) as { error: string }).error, "ALREADY_ASSIGNED_OTHER_TEAM");

    // 3. Participant cannot call admin /api/teams/access endpoints.
    const captainSession = await makeSessionHeaders(captainUserId);
    const forbiddenList = await teamAccessHandlers.listTeamAccess(
      req(
        captainSession,
        "GET",
        `/api/teams/access?tournamentId=${tournament.id}&teamId=${team1.id}`
      )
    );
    assert.equal(forbiddenList.status, 403);

    // 4. Participant reads their own Round Roster ETag and saves it cleanly.
    const readOwnRes = await readHandlers.getRoster(
      req(
        captainSession,
        "GET",
        `/api/rosters?pairingId=${pairing.id}&teamId=${team1.id}&side=P`
      )
    );
    assert.equal(readOwnRes.status, 200);
    const etag = readOwnRes.headers.get("etag");
    assert.ok(etag);

    const saveOwnRes = await rosterHandlers.saveRoster(
      req(
        captainSession,
        "POST",
        "/api/rosters",
        {
          pairingId: pairing.id,
          teamId: team1.id,
          side: "P",
          assignments: [
            { memberId: m1.id, side: "P", role: "opening", witnessSlot: null },
          ],
        },
        { "If-Match": etag }
      )
    );
    assert.equal(saveOwnRes.status, 200);
    const savedRows = (await saveOwnRes.json()) as Array<{ memberId: string; role: string }>;
    assert.deepEqual(savedRows, [{ memberId: m1.id, role: "opening", witnessSlot: null }]);

    // 5. Participant cannot save the opposing team's roster.
    const saveOtherRes = await rosterHandlers.saveRoster(
      req(
        captainSession,
        "POST",
        "/api/rosters",
        {
          pairingId: pairing.id,
          teamId: team2.id,
          side: "D",
          assignments: [
            { memberId: m2.id, side: "D", role: "opening", witnessSlot: null },
          ],
        },
        { "If-Match": etag }
      )
    );
    assert.equal(saveOtherRes.status, 404);

    // 6. Admin revokes access cleanly without deleting TournamentIdentity.
    const removeRes = await teamAccessHandlers.removeTeamAccess(
      req(adminSession, "DELETE", "/api/teams/access", {
        tournamentId: tournament.id,
        teamId: team1.id,
        userId: captainUserId,
      })
    );
    assert.equal(removeRes.status, 200);
    assert.equal(((await removeRes.json()) as { accounts: unknown[] }).accounts.length, 0);

    const postRevoke = await readHandlers.getRoster(
      req(
        captainSession,
        "GET",
        `/api/rosters?pairingId=${pairing.id}&teamId=${team1.id}&side=P`
      )
    );
    assert.equal(postRevoke.status, 403);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});
