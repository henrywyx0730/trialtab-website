import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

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

test("production Judge Pairing route uses the modern relational authority chain", async () => {
  const temporary = createDisposableTestDatabase("numt-judge-pairing-route-");
  deployCommittedMigrations(process.cwd(), temporary);
  const previousEnvironment = {
    databaseUrl: process.env.DATABASE_URL,
    nodeEnvironment: process.env.NODE_ENV,
    publicOrigin: process.env.NUMT_PUBLIC_APP_ORIGIN,
  };
  const mutableEnvironment = process.env as Record<string, string | undefined>;
  const origin = "https://numt.example";
  mutableEnvironment.DATABASE_URL = temporary.databaseUrl;
  mutableEnvironment.NODE_ENV = "test";
  mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN = origin;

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
      return nextResolve(specifier, context);
    },
  });

  try {
    const route = await import("../app/api/judge/pairings/route");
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
    await prisma.pairing.create({
      data: {
        id: "pairing-a",
        tournamentId: "tournament-a",
        roundNumber: 1,
        prosecutionId: "team-a1",
        defenseId: "team-a2",
        room: "A101",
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
      data: [{ id: "judge-user-a" }, { id: "admin-a" }],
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
          id: "membership-admin-a",
          userId: "admin-a",
          tournamentId: "tournament-a",
          role: "ADMIN",
        },
      ],
    });
    await backfillFixtureRoleGrants(prisma);
    await prisma.tournamentIdentity.create({
      data: {
        id: "identity-judge-a",
        tournamentId: "tournament-a",
        type: "JUDGE",
        claimedByUserId: "judge-user-a",
        judgeId: "judge-a",
        claimedAt: new Date("2030-01-02T03:04:05.000Z"),
      },
    });
    await prisma.judgeAssignment.create({
      data: {
        id: "assignment-a",
        pairingId: "pairing-a",
        judgeId: "judge-a",
        status: "assigned",
      },
    });

    const sessions = createSessionLifecycleService({ database: prisma });
    const judgeSession = await sessions.createForUser({
      userId: "judge-user-a",
      now: new Date("2030-01-02T03:04:05.000Z"),
    });
    const adminSession = await sessions.createForUser({
      userId: "admin-a",
      now: new Date("2030-01-02T03:04:05.000Z"),
    });
    const sessionConfiguration = parseSessionSecurityConfiguration({
      applicationOrigin: origin,
      environment: "test",
    });
    const headers = (token: string) => ({
      cookie: `${sessionConfiguration.cookieName}=${token}`,
    });

    assert.equal(route.runtime, "nodejs");
    const response = await route.GET(
      new Request(`${origin}/api/judge/pairings?tournamentId=tournament-a`, {
        headers: headers(judgeSession.token),
      })
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      ((await response.json()) as Array<{ id: string }>).map(({ id }) => id),
      ["pairing-a"]
    );

    const adminDenied = await route.GET(
      new Request(`${origin}/api/judge/pairings?tournamentId=tournament-a`, {
        headers: headers(adminSession.token),
      })
    );
    assert.equal(adminDenied.status, 403);
    assert.equal(
      (
        await route.GET(
          new Request(`${origin}/api/judge/pairings?tournamentId=tournament-a`)
        )
      ).status,
      401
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
    temporary.cleanup();
  }
});
