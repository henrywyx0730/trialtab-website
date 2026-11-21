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

type ModuleResolution = {
  shortCircuit?: boolean;
  url: string;
};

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

test("production protected GET routes enforce the shared modern Session boundary", async () => {
  const temporary = createDisposableTestDatabase("numt-protected-read-routes-");
  deployCommittedMigrations(process.cwd(), temporary);
  const previousEnvironment = {
    databaseUrl: process.env.DATABASE_URL,
    nodeEnvironment: process.env.NODE_ENV,
    publicOrigin: process.env.NUMT_PUBLIC_APP_ORIGIN,
  };
  const mutableEnvironment = process.env as Record<string, string | undefined>;
  mutableEnvironment.DATABASE_URL = temporary.databaseUrl;
  mutableEnvironment.NODE_ENV = "test";
  mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN = "https://numt.example";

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
    const [
      tournaments,
      teams,
      teamMembers,
      pairings,
      ballots,
      standings,
      awards,
      ballotExport,
      standingsExport,
      championship,
      rosters,
      ballotFeedback,
    ] = await Promise.all([
      import("../app/api/tournaments/route"),
      import("../app/api/teams/route"),
      import("../app/api/team-members/route"),
      import("../app/api/pairings/route"),
      import("../app/api/ballots/route"),
      import("../app/api/standings/route"),
      import("../app/api/awards/route"),
      import("../app/api/export/ballots/route"),
      import("../app/api/export/standings/route"),
      import("../app/api/championship/route"),
      import("../app/api/rosters/route"),
      import("../app/api/ballots/feedback/route"),
    ]);

    const requests: Array<Promise<Response>> = [
      tournaments.GET(new Request("https://numt.example/api/tournaments")),
      teams.GET(
        new Request(
          "https://numt.example/api/teams?tournamentId=tournament-a"
        )
      ),
      teamMembers.GET(
        new Request("https://numt.example/api/team-members?teamId=team-a")
      ),
      pairings.GET(
        new Request(
          "https://numt.example/api/pairings?tournamentId=tournament-a"
        )
      ),
      ballots.GET(
        new Request(
          "https://numt.example/api/ballots?tournamentId=tournament-a"
        )
      ),
      standings.GET(
        new Request(
          "https://numt.example/api/standings?tournamentId=tournament-a"
        )
      ),
      awards.GET(
        new Request(
          "https://numt.example/api/awards?tournamentId=tournament-a"
        )
      ),
      ballotExport.GET(
        new Request(
          "https://numt.example/api/export/ballots?tournamentId=tournament-a"
        )
      ),
      standingsExport.GET(
        new Request(
          "https://numt.example/api/export/standings?tournamentId=tournament-a"
        )
      ),
      championship.GET(
        new Request(
          "https://numt.example/api/championship?tournamentId=tournament-a"
        )
      ),
      rosters.GET(
        new Request(
          "https://numt.example/api/rosters?pairingId=pairing-a&teamId=team-a&side=P"
        )
      ),
      ballotFeedback.GET(
        new Request("https://numt.example/api/ballots/feedback?id=ballot-a")
      ),
    ];

    for (const response of await Promise.all(requests)) {
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.deepEqual(await response.json(), {
        error: "AUTHENTICATION_REQUIRED",
      });
    }

    const { prisma } = await import("../lib/prisma");
    await prisma.tournament.create({
      data: {
        id: "tournament-a",
        name: "Tournament A",
        rounds: 4,
        format: "4v4",
      },
    });
    await prisma.user.createMany({
      data: [
        { id: "judge-a" },
        { id: "participant-a" },
        { id: "outsider" },
      ],
    });
    await prisma.tournamentMembership.createMany({
      data: [
        {
          id: "membership-judge-a",
          userId: "judge-a",
          tournamentId: "tournament-a",
          role: "JUDGE",
        },
        {
          id: "membership-participant-a",
          userId: "participant-a",
          tournamentId: "tournament-a",
          role: "PARTICIPANT",
        },
      ],
    });
    await backfillFixtureRoleGrants(prisma);
    await prisma.team.createMany({
      data: [
        {
          id: "team-a1",
          tournamentId: "tournament-a",
          teamNumber: "101",
        },
        {
          id: "team-a2",
          tournamentId: "tournament-a",
          teamNumber: "102",
        },
      ],
    });
    await prisma.teamMember.create({
      data: { id: "member-a", teamId: "team-a1", name: "Member A" },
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
          id: "championship-a",
          tournamentId: "tournament-a",
          roundNumber: 5,
          prosecutionId: "team-a1",
          defenseId: "team-a2",
          isChampionship: true,
        },
      ],
    });
    await prisma.ballot.create({
      data: { id: "ballot-a", pairingId: "pairing-a", judgeName: "Judge A" },
    });

    const configuration = parseSessionSecurityConfiguration({
      applicationOrigin: "https://numt.example",
      environment: "test",
    });
    const sessions = createSessionLifecycleService({ database: prisma });
    for (const userId of ["judge-a", "participant-a", "outsider"]) {
      const session = await sessions.createForUser({ userId, now: new Date() });
      const headers = {
        cookie: `${configuration.cookieName}=${session.token}`,
      };
      const denied = await Promise.all([
        teams.GET(
          new Request(
            "https://numt.example/api/teams?tournamentId=tournament-a",
            { headers }
          )
        ),
        teamMembers.GET(
          new Request(
            "https://numt.example/api/team-members?teamId=team-a1",
            { headers }
          )
        ),
        pairings.GET(
          new Request(
            "https://numt.example/api/pairings?tournamentId=tournament-a",
            { headers }
          )
        ),
        ballots.GET(
          new Request("https://numt.example/api/ballots?id=ballot-a", {
            headers,
          })
        ),
        standings.GET(
          new Request(
            "https://numt.example/api/standings?tournamentId=tournament-a",
            { headers }
          )
        ),
        awards.GET(
          new Request(
            "https://numt.example/api/awards?tournamentId=tournament-a",
            { headers }
          )
        ),
        ballotExport.GET(
          new Request(
            "https://numt.example/api/export/ballots?tournamentId=tournament-a",
            { headers }
          )
        ),
        standingsExport.GET(
          new Request(
            "https://numt.example/api/export/standings?tournamentId=tournament-a",
            { headers }
          )
        ),
        championship.GET(
          new Request(
            "https://numt.example/api/championship?tournamentId=tournament-a",
            { headers }
          )
        ),
        rosters.GET(
          new Request(
            "https://numt.example/api/rosters?pairingId=pairing-a&teamId=team-a1&side=P",
            { headers }
          )
        ),
        ballotFeedback.GET(
          new Request("https://numt.example/api/ballots/feedback?id=ballot-a", {
            headers,
          })
        ),
      ]);
      for (const response of denied) {
        assert.ok([403, 404].includes(response.status));
        assert.equal(response.headers.get("cache-control"), "private, no-store");
        assert.doesNotMatch(
          await response.text(),
          /Tournament A|Member A|Judge A|ballot-a/
        );
      }
    }

    await prisma.$disconnect();
  } finally {
    if (previousEnvironment.databaseUrl === undefined) {
      delete mutableEnvironment.DATABASE_URL;
    } else {
      mutableEnvironment.DATABASE_URL = previousEnvironment.databaseUrl;
    }
    if (previousEnvironment.nodeEnvironment === undefined) {
      delete mutableEnvironment.NODE_ENV;
    } else {
      mutableEnvironment.NODE_ENV = previousEnvironment.nodeEnvironment;
    }
    if (previousEnvironment.publicOrigin === undefined) {
      delete mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN;
    } else {
      mutableEnvironment.NUMT_PUBLIC_APP_ORIGIN = previousEnvironment.publicOrigin;
    }
    temporary.cleanup();
  }
});
