import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createCriticalAdminMutationHandlers } from "../lib/authorization/critical-admin-mutations";
import { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";
import { createTournamentAdminHandlers } from "../lib/authorization/tournament-admins";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import {
  isPlatformAdminUser,
  parsePlatformAdminEmails,
} from "../lib/identity/platform-admin";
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

test("parsePlatformAdminEmails normalizes valid addresses and fails closed when empty", () => {
  assert.equal(parsePlatformAdminEmails(undefined).size, 0);
  assert.equal(parsePlatformAdminEmails("   ").size, 0);
  const parsed = parsePlatformAdminEmails(" Owner@Example.com , second@example.com ; not-an-email ");
  assert.deepEqual([...parsed].sort(), ["owner@example.com", "second@example.com"]);
});

test("only allowlisted platform owner can create tournaments; tournament admins can update status", async () => {
  const temporary = createDisposableTestDatabase("numt-tournament-lifecycle-");
  deployCommittedMigrations(process.cwd(), temporary);
  const adapter = new PrismaBetterSqlite3({ url: temporary.databaseUrl });
  const database = new PrismaClient({ adapter });

  try {
    const csrfKey = Buffer.alloc(32, 91).toString("base64");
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

    const envWithOwner = {
      TRIALTAB_PLATFORM_ADMIN_EMAILS: "owner@trialtab.example",
    };

    const mutationHandlers = createCriticalAdminMutationHandlers({
      database,
      authenticateMutation: authService.authenticateMutation,
      now: () => NOW,
      environment: envWithOwner,
    });
    const mutationHandlersUnconfigured = createCriticalAdminMutationHandlers({
      database,
      authenticateMutation: authService.authenticateMutation,
      now: () => NOW,
      environment: {},
    });
    const readHandlers = createProtectedTournamentReadHandlers({
      database,
      authenticateRead: authService.authenticateRead,
      now: () => NOW,
    });

    const existingTournament = await database.tournament.create({
      data: {
        name: "NUMT 2026 Fall",
        rounds: 4,
        format: "4v4",
        status: "IN_PROGRESS",
      },
    });

    const ownerUser = await database.user.create({ data: { status: "ACTIVE" } });
    const otherAdminUser = await database.user.create({ data: { status: "ACTIVE" } });
    const judgeUser = await database.user.create({ data: { status: "ACTIVE" } });

    await database.userEmail.createMany({
      data: [
        {
          userId: ownerUser.id,
          displayEmail: "owner@trialtab.example",
          normalizedEmail: "owner@trialtab.example",
          verifiedAt: NOW,
          isPrimary: true,
        },
        {
          userId: otherAdminUser.id,
          displayEmail: "helper-admin@trialtab.example",
          normalizedEmail: "helper-admin@trialtab.example",
          verifiedAt: NOW,
          isPrimary: true,
        },
        {
          userId: judgeUser.id,
          displayEmail: "judge@trialtab.example",
          normalizedEmail: "judge@trialtab.example",
          verifiedAt: NOW,
          isPrimary: true,
        },
      ],
    });

    await database.tournamentMembership.createMany({
      data: [
        { userId: ownerUser.id, tournamentId: existingTournament.id, role: "ADMIN" },
        { userId: otherAdminUser.id, tournamentId: existingTournament.id, role: "ADMIN" },
        { userId: judgeUser.id, tournamentId: existingTournament.id, role: "JUDGE" },
      ],
    });
    await backfillFixtureRoleGrants(database);

    assert.equal(await isPlatformAdminUser(database, ownerUser.id, envWithOwner), true);
    assert.equal(await isPlatformAdminUser(database, otherAdminUser.id, envWithOwner), false);
    assert.equal(await isPlatformAdminUser(database, ownerUser.id, {}), false);

    const makeSession = async (userId: string) => {
      const created = await sessionLifecycle.createForUser({ userId, now: NOW });
      const csrfToken = createSessionCsrfToken(created.session.id, csrfKeyring);
      const cookie = `${sessionConfig.cookieName}=${created.token}`;
      return {
        get: (path: string) =>
          new Request(`${ORIGIN}${path}`, {
            method: "GET",
            headers: { cookie },
          }),
        mutate: (method: "POST" | "PATCH", path: string, body: unknown) =>
          new Request(`${ORIGIN}${path}`, {
            method,
            headers: {
              origin: ORIGIN,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              cookie,
              "x-numt-csrf": csrfToken,
            },
            body: JSON.stringify(body),
          }),
      };
    };

    const owner = await makeSession(ownerUser.id);
    const otherAdmin = await makeSession(otherAdminUser.id);
    const judge = await makeSession(judgeUser.id);

    // 1. Fail-closed when env var is unset.
    const unsetRes = await mutationHandlersUnconfigured.createTournament(
      owner.mutate("POST", "/api/tournaments", {
        name: "NUMT 2027 Spring",
        rounds: 4,
        format: "4v4",
      })
    );
    assert.equal(unsetRes.status, 403);

    // 2. Non-owner tournament ADMIN and Judge cannot create tournaments.
    const helperCreateRes = await mutationHandlers.createTournament(
      otherAdmin.mutate("POST", "/api/tournaments", {
        name: "Unauthorized Tournament",
        rounds: 4,
        format: "4v4",
      })
    );
    assert.equal(helperCreateRes.status, 403);

    const judgeCreateRes = await mutationHandlers.createTournament(
      judge.mutate("POST", "/api/tournaments", {
        name: "Judge Tournament",
        rounds: 4,
        format: "4v4",
      })
    );
    assert.equal(judgeCreateRes.status, 403);

    // 3. Allowlisted platform owner creates a new UPCOMING tournament and receives ADMIN access.
    const createRes = await mutationHandlers.createTournament(
      owner.mutate("POST", "/api/tournaments", {
        name: "NUMT 2027 Spring",
        rounds: 4,
        format: "4v4",
        status: "UPCOMING",
      })
    );
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      id: string;
      name: string;
      status: string;
      roles: string[];
    };
    assert.equal(created.name, "NUMT 2027 Spring");
    assert.equal(created.status, "UPCOMING");
    assert.deepEqual(created.roles, ["ADMIN"]);

    // 4. Tournament ADMIN (including helper-admin on 2026 Fall) can update status to PAST; Judge cannot.
    const judgePatch = await mutationHandlers.updateTournament(
      judge.mutate("PATCH", "/api/tournaments", {
        tournamentId: existingTournament.id,
        status: "PAST",
      })
    );
    assert.equal(judgePatch.status, 403);

    const adminPatch = await mutationHandlers.updateTournament(
      otherAdmin.mutate("PATCH", "/api/tournaments", {
        tournamentId: existingTournament.id,
        status: "PAST",
      })
    );
    assert.equal(adminPatch.status, 200);
    const patched = (await adminPatch.json()) as { status: string };
    assert.equal(patched.status, "PAST");

    // 5. GET /api/tournaments includes status and createdAt for every tournament.
    const listRes = await readHandlers.listTournaments(
      owner.get("/api/tournaments")
    );
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()) as Array<{
      id: string;
      status: string;
      createdAt: string;
    }>;
    assert.equal(list.length, 2);
    assert.equal(
      list.find((item) => item.id === existingTournament.id)?.status,
      "PAST"
    );
    assert.equal(
      list.find((item) => item.id === created.id)?.status,
      "UPCOMING"
    );
    assert.ok(list.every((item) => typeof item.createdAt === "string"));

    // 6. Platform owner can add/remove tournament Admins; non-owner tournament ADMIN gets 403.
    const adminMgmt = createTournamentAdminHandlers({
      database,
      authenticateRead: authService.authenticateRead,
      authenticateMutation: authService.authenticateMutation,
      now: () => NOW,
      environment: envWithOwner,
    });

    const nonOwnerAdd = await adminMgmt.addAdmin(
      otherAdmin.mutate("POST", "/api/tournaments/admins", {
        tournamentId: existingTournament.id,
        email: "teacher@example.com",
      })
    );
    assert.equal(nonOwnerAdd.status, 403);

    const ownerAdd = await adminMgmt.addAdmin(
      owner.mutate("POST", "/api/tournaments/admins", {
        tournamentId: created.id,
        email: "teacher@example.com",
      })
    );
    assert.equal(ownerAdd.status, 200);
    const addedBody = (await ownerAdd.json()) as {
      admins: Array<{ userId: string; displayEmail: string; isSelf: boolean }>;
    };
    const teacherEntry = addedBody.admins.find(
      (a) => a.displayEmail === "teacher@example.com"
    );
    assert.ok(teacherEntry);

    // Cannot remove self.
    const removeSelf = await adminMgmt.removeAdmin(
      new Request(`${ORIGIN}/api/tournaments/admins`, {
        method: "DELETE",
        headers: owner.mutate("POST", "/api/tournaments/admins", {}).headers,
        body: JSON.stringify({
          tournamentId: created.id,
          userId: ownerUser.id,
        }),
      })
    );
    assert.equal(removeSelf.status, 409);

    // Can remove teacher Admin.
    const removeTeacher = await adminMgmt.removeAdmin(
      new Request(`${ORIGIN}/api/tournaments/admins`, {
        method: "DELETE",
        headers: owner.mutate("POST", "/api/tournaments/admins", {}).headers,
        body: JSON.stringify({
          tournamentId: created.id,
          userId: teacherEntry.userId,
        }),
      })
    );
    assert.equal(removeTeacher.status, 200);
    const afterRemove = (await removeTeacher.json()) as {
      admins: Array<{ displayEmail: string }>;
    };
    assert.equal(
      afterRemove.admins.some((a) => a.displayEmail === "teacher@example.com"),
      false
    );
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});
