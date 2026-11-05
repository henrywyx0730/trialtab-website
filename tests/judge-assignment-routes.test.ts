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

test("production JudgeAssignment route enforces ADMIN scope and modern mutation security", async () => {
  const temporary = createDisposableTestDatabase("numt-judge-assignment-routes-");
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
  const csrfKey = Buffer.alloc(32, 92).toString("base64");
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
    const route = await import("../app/api/judge-assignments/route");
    const { prisma } = await import("../lib/prisma");
    await prisma.tournament.create({
      data: { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
    });
    await prisma.team.createMany({
      data: [
        { id: "team-a1", tournamentId: "tournament-a", teamNumber: "101" },
        { id: "team-a2", tournamentId: "tournament-a", teamNumber: "102" },
      ],
    });
    await prisma.pairing.create({
      data: {
        id: "pairing-a",
        tournamentId: "tournament-a",
        roundNumber: 1,
        prosecutionId: "team-a1",
        defenseId: "team-a2",
      },
    });
    await prisma.judge.create({
      data: {
        id: "judge-a",
        tournamentId: "tournament-a",
        name: "Judge A",
        accessCode: "legacy-code",
      },
    });
    await prisma.user.createMany({
      data: [{ id: "admin-a" }, { id: "judge-user-a" }],
    });
    await prisma.tournamentMembership.createMany({
      data: [
        { id: "membership-admin-a", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
        { id: "membership-judge-a", userId: "judge-user-a", tournamentId: "tournament-a", role: "JUDGE" },
      ],
    });
    await backfillFixtureRoleGrants(prisma);
    await prisma.tournamentIdentity.create({
      data: {
        id: "judge-identity-a",
        tournamentId: "tournament-a",
        type: "JUDGE",
        judgeId: "judge-a",
        claimedByUserId: "judge-user-a",
        claimedAt: now,
      },
    });

    const sessions = createSessionLifecycleService({ database: prisma });
    const adminSession = await sessions.createForUser({ userId: "admin-a", now });
    const judgeSession = await sessions.createForUser({ userId: "judge-user-a", now });
    const sessionConfiguration = parseSessionSecurityConfiguration({
      applicationOrigin: origin,
      environment: "test",
    });
    const csrfKeyring = parseCsrfKeyring({
      activeKeyVersion: "test",
      encodedKeys: `test:${csrfKey}`,
    });

    function headers(
      session: typeof adminSession,
      mutation = false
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
          createSessionCsrfToken(session.session.id, csrfKeyring)
        );
      }
      return headers;
    }

    const created = await route.POST(
      new Request(`${origin}/api/judge-assignments`, {
        method: "POST",
        headers: headers(adminSession, true),
        body: JSON.stringify({
          judgeId: "judge-a",
          pairingId: "pairing-a",
          position: "PRESIDING",
        }),
      })
    );
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { id: string };

    const list = await route.GET(
      new Request(
        `${origin}/api/judge-assignments?tournamentId=tournament-a`,
        { headers: headers(adminSession) }
      )
    );
    assert.equal(list.status, 200);
    assert.deepEqual(
      ((await list.json()) as Array<{ id: string }>).map(({ id }) => id),
      [createdBody.id]
    );

    const denied = await route.POST(
      new Request(`${origin}/api/judge-assignments`, {
        method: "POST",
        headers: headers(judgeSession, true),
        body: JSON.stringify({
          judgeId: "judge-a",
          pairingId: "pairing-a",
          position: "PRESIDING",
        }),
      })
    );
    assert.equal(denied.status, 403);

    await prisma.judgeAssignment.update({
      where: { id: createdBody.id },
      data: { status: "membership_revoked" },
    });
    const reactivated = await route.PATCH(
      new Request(`${origin}/api/judge-assignments`, {
        method: "PATCH",
        headers: headers(adminSession, true),
        body: JSON.stringify({ assignmentId: createdBody.id }),
      })
    );
    assert.equal(reactivated.status, 200);
    assert.equal(
      (
        await prisma.judgeAssignment.findUniqueOrThrow({
          where: { id: createdBody.id },
        })
      ).status,
      "assigned"
    );

    const deleted = await route.DELETE(
      new Request(`${origin}/api/judge-assignments`, {
        method: "DELETE",
        headers: headers(adminSession, true),
        body: JSON.stringify({ assignmentId: createdBody.id }),
      })
    );
    assert.equal(deleted.status, 200);
  } finally {
    const { prisma } = await import("../lib/prisma").catch(() => ({ prisma: null }));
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
