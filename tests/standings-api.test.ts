import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";

import type { PrismaClient } from "../app/generated/prisma/client";
import { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";

import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
  type TestSqliteDatabase,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
type PrismaClientForTest = {
  $disconnect(): Promise<void>;
  tournament: {
    findUnique: (...args: unknown[]) => Promise<unknown>;
  };
};

function replaceFindUnique(
  prisma: PrismaClientForTest,
  implementation: PrismaClientForTest["tournament"]["findUnique"]
) {
  const original = prisma.tournament.findUnique;
  prisma.tournament.findUnique = implementation;

  return () => {
    prisma.tournament.findUnique = original;
  };
}

function insertTeam(
  database: TestSqliteDatabase,
  id: string,
  tournamentId: string,
  teamNumber: string
) {
  database
    .prepare(
      "INSERT INTO Team (id, tournamentId, teamNumber) VALUES (?, ?, ?)"
    )
    .run(id, tournamentId, teamNumber);
}

function insertPairing(
  database: TestSqliteDatabase,
  values: {
    id: string;
    tournamentId: string;
    roundNumber: number;
    prosecutionId: string;
    defenseId: string;
  }
) {
  database
    .prepare(
      `INSERT INTO Pairing (
        id, tournamentId, roundNumber, prosecutionId, defenseId,
        prosecutionAllLossPenalty, defenseAllLossPenalty, isChampionship
      ) VALUES (?, ?, ?, ?, ?, false, false, false)`
    )
    .run(
      values.id,
      values.tournamentId,
      values.roundNumber,
      values.prosecutionId,
      values.defenseId
    );
}

function insertBallot(
  database: TestSqliteDatabase,
  values: {
    id: string;
    pairingId: string;
    prosecutionTotal: number | null;
    defenseTotal: number | null;
  }
) {
  database
    .prepare(
      `INSERT INTO Ballot (
        id, pairingId, judgeName, prosecutionTotal, defenseTotal,
        lifecycleStatus, submitted
      ) VALUES (?, ?, 'Judge', ?, ?, 'SUBMITTED', true)`
    )
    .run(
      values.id,
      values.pairingId,
      values.prosecutionTotal,
      values.defenseTotal
    );
}

function insertAdminMembership(
  database: TestSqliteDatabase,
  tournamentId: string
) {
  const now = new Date().toISOString();
  const membershipId = `membership-${tournamentId}`;
  database
    .prepare(
      `INSERT INTO TournamentMembership (
        id, userId, tournamentId, role, createdAt, updatedAt
      ) VALUES (?, 'admin', ?, 'ADMIN', ?, ?)`
    )
    .run(membershipId, tournamentId, now, now);
  database
    .prepare(
      `INSERT INTO TournamentRoleGrant (
        id, membershipId, role, createdAt
      ) VALUES (?, ?, 'ADMIN', ?)`
    )
    .run(`fixture:${membershipId}:ADMIN`, membershipId, now);
}

test("standings APIs are isolated, versioned, precise, and fail safely", async (t) => {
  const testDatabase = createDisposableTestDatabase(
    "numt-standings-api-",
    repositoryRoot
  );
  const previousDatabaseUrl = process.env.DATABASE_URL;
  let database: TestSqliteDatabase | undefined;
  let prisma: PrismaClientForTest | undefined;

  try {
    const deployment = deployCommittedMigrations(repositoryRoot, testDatabase);
    assert.equal(deployment.status, 0);
    assert.equal(deployment.signal, null);
    assert.match(deployment.cliPath, /prisma[/\\]build[/\\]index\.js$/);
    assert.ok(relative(repositoryRoot, testDatabase.databasePath).startsWith(".."));

    process.env.DATABASE_URL = testDatabase.databaseUrl;
    database = testDatabase.openDatabase();

    const prismaModule = await import("../lib/prisma");
    prisma = prismaModule.prisma as unknown as PrismaClientForTest;
    const handlers = createProtectedTournamentReadHandlers({
      database: prismaModule.prisma as unknown as PrismaClient,
      async authenticateRead() {
        return { userId: "admin", sessionId: "test-session" };
      },
    });
    const getTournaments = handlers.listTournaments;
    const getStandings = handlers.getStandings;
    const exportStandings = handlers.exportStandings;

    const rowTimestamp = new Date().toISOString();
    database
      .prepare("INSERT INTO User (id, createdAt, updatedAt) VALUES ('admin', ?, ?)")
      .run(rowTimestamp, rowTimestamp);

    database
      .prepare(
        `INSERT INTO Tournament (
          id, name, rounds, format, rankingFormulaVersion
        ) VALUES (?, ?, ?, ?, ?)`
      )
      .run("future", "Future", 4, "4v4", "opponent_adjusted_v2");
    insertAdminMembership(database, "future");
    const tournament = { id: "future" };
    const tournamentResponse = await getTournaments(
      new Request("http://localhost/api/tournaments")
    );
    const tournaments = await tournamentResponse.json();
    const createdTournament = tournaments.find(
      (entry: { id: string }) => entry.id === tournament.id
    );
    assert.equal(tournamentResponse.status, 200);
    assert.equal(
      createdTournament.rankingFormulaVersion,
      "opponent_adjusted_v2"
    );
    assert.equal("formula" in createdTournament, false);

    database
      .prepare(
        `INSERT INTO Tournament (
          id, name, rounds, format, rankingFormulaVersion
        ) VALUES (?, ?, ?, ?, ?)`
      )
      .run("exact-ties", "Exact Ties", 4, "4v4", "opponent_adjusted_v2");
    insertAdminMembership(database, "exact-ties");
    insertTeam(database, "tie-10", "exact-ties", "10");
    insertTeam(database, "tie-2", "exact-ties", "2");

    const tiedStandingsResponse = await getStandings(
      new Request("http://localhost/api/standings?tournamentId=exact-ties")
    );
    assert.equal(tiedStandingsResponse.status, 200);
    const tiedStandings = (await tiedStandingsResponse.json()) as {
      standings: Array<{ rank: number; teamNumber: string }>;
    };
    assert.deepEqual(
      tiedStandings.standings.map(({ rank }) => rank),
      [1, 1]
    );

    const tiedExportResponse = await exportStandings(
      new Request("http://localhost/api/export/standings?tournamentId=exact-ties")
    );
    assert.equal(tiedExportResponse.status, 200);
    const tiedCsvRows = (await tiedExportResponse.text()).trim().split("\n");
    assert.equal(tiedCsvRows.length, 3);
    assert.ok(tiedCsvRows.slice(1).every((row) => row.startsWith('"1",')));

    insertTeam(database, "A", tournament.id, "1");
    insertTeam(database, "B", tournament.id, "2");
    insertPairing(database, {
      id: "pairing",
      tournamentId: tournament.id,
      roundNumber: 1,
      prosecutionId: "A",
      defenseId: "B",
    });
    insertBallot(database, {
      id: "malformed-api-ballot",
      pairingId: "pairing",
      prosecutionTotal: null,
      defenseTotal: 50,
    });

    await t.test("malformed ballots retain the detailed 422 response", async () => {
      for (const route of [getStandings, exportStandings]) {
        const response = await route(
          new Request(
            `http://localhost/api/standings?tournamentId=${tournament.id}`
          )
        );
        const data = await response.json();

        assert.equal(response.status, 422);
        assert.equal(data.code, "MALFORMED_SUBMITTED_BALLOT");
        assert.equal(data.ballotId, "malformed-api-ballot");
        assert.match(data.error, /malformed-api-ballot/);
      }
    });

    database
      .prepare("UPDATE Pairing SET isChampionship = true WHERE id = ?")
      .run("pairing");

    const championshipResponse = await getStandings(
      new Request(
        `http://localhost/api/standings?tournamentId=${tournament.id}`
      )
    );
    const championshipData = await championshipResponse.json();

    assert.equal(championshipResponse.status, 200);
    assert.equal(championshipData.standings.length, 2);
    assert.ok(
      championshipData.standings.every(
        (standing: { rawWins: number }) => standing.rawWins === 0
      )
    );

    insertPairing(database, {
      id: "precision-pairing",
      tournamentId: tournament.id,
      roundNumber: 2,
      prosecutionId: "A",
      defenseId: "B",
    });
    insertBallot(database, {
      id: "precision-ballot",
      pairingId: "precision-pairing",
      prosecutionTotal: 60,
      defenseTotal: 40,
    });

    const v2ExportResponse = await exportStandings(
      new Request(
        `http://localhost/api/export/standings?tournamentId=${tournament.id}`
      )
    );
    const v2Csv = await v2ExportResponse.text();

    assert.equal(v2ExportResponse.status, 200);
    assert.ok(
      v2Csv.includes(
        '"1","1","","opponent_adjusted_v2","1","1","0","0","0.3333333333333333","20","106.66666666666667","2"'
      )
    );

    database
      .prepare(
        `INSERT INTO Tournament (
          id, name, rounds, format, rankingFormulaVersion
        ) VALUES (?, ?, ?, ?, ?)`
      )
      .run("legacy-csv", "Legacy CSV", 4, "4v4", "legacy_v1");
    insertAdminMembership(database, "legacy-csv");
    insertTeam(database, "legacy-A", "legacy-csv", "1");
    insertTeam(database, "legacy-B", "legacy-csv", "2");
    insertPairing(database, {
      id: "legacy-pairing",
      tournamentId: "legacy-csv",
      roundNumber: 1,
      prosecutionId: "legacy-A",
      defenseId: "legacy-B",
    });
    insertBallot(database, {
      id: "legacy-ballot",
      pairingId: "legacy-pairing",
      prosecutionTotal: 60,
      defenseTotal: 50,
    });

    const legacyExportResponse = await exportStandings(
      new Request(
        "http://localhost/api/export/standings?tournamentId=legacy-csv"
      )
    );
    assert.equal(legacyExportResponse.status, 409);
    assert.deepEqual(await legacyExportResponse.json(), {
      error:
        "This tournament uses a retired ranking configuration and is read-only until an authorized conversion is completed.",
      code: "RANKING_POLICY_BLOCKED",
    });

    await t.test("typed unsupported formulas fail closed without disclosure", async (t) => {
      const corruptedVersion = "corrupted-private-version";
      const log = t.mock.method(console, "error", () => {});
      database!
        .prepare(
          `INSERT INTO Tournament (
            id, name, rounds, format, rankingFormulaVersion
          ) VALUES ('unsupported', 'Unsupported', 4, '4v4', 'legacy_v1')`
        )
        .run();
      insertAdminMembership(database!, "unsupported");
      const restoreFindUnique = replaceFindUnique(prisma!, async () =>
        ({
          id: "unsupported",
          name: "Unsupported",
          rounds: 4,
          format: "4v4",
          rankingFormulaVersion: corruptedVersion,
          teams: [],
          pairings: [],
        }) as never
      );

      try {
        const standingsResponse = await getStandings(
          new Request("http://localhost/api/standings?tournamentId=unsupported")
        );
        const exportResponse = await exportStandings(
          new Request(
            "http://localhost/api/export/standings?tournamentId=unsupported"
          )
        );
        const standingsText = await standingsResponse.text();
        const exportText = await exportResponse.text();

        assert.equal(standingsResponse.status, 409);
        assert.equal(exportResponse.status, 409);
        assert.deepEqual(JSON.parse(standingsText), {
          error:
            "This tournament uses a retired ranking configuration and is read-only until an authorized conversion is completed.",
          code: "RANKING_POLICY_BLOCKED",
        });
        assert.deepEqual(JSON.parse(exportText), {
          error:
            "This tournament uses a retired ranking configuration and is read-only until an authorized conversion is completed.",
          code: "RANKING_POLICY_BLOCKED",
        });
        assert.doesNotMatch(standingsText, new RegExp(corruptedVersion));
        assert.doesNotMatch(exportText, new RegExp(corruptedVersion));
        assert.doesNotMatch(standingsText, /standings\s*:/i);
        assert.doesNotMatch(exportText, /^"rank"/);
        assert.equal(log.mock.calls.length, 0);
      } finally {
        restoreFindUnique();
      }
    });

    await t.test("unexpected failures return bounded generic JSON", async (t) => {
      const internalMessage =
        "private /filesystem/path query SELECT secret FROM Tournament";
      const internalError = new Error(internalMessage);
      const log = t.mock.method(console, "error", () => {});
      database!
        .prepare(
          `INSERT INTO Tournament (
            id, name, rounds, format, rankingFormulaVersion
          ) VALUES ('internal', 'Internal', 4, '4v4', 'legacy_v1')`
        )
        .run();
      insertAdminMembership(database!, "internal");
      const restoreFindUnique = replaceFindUnique(prisma!, async () => {
        throw internalError;
      });

      try {
        const standingsResponse = await getStandings(
          new Request("http://localhost/api/standings?tournamentId=internal")
        );
        const exportResponse = await exportStandings(
          new Request(
            "http://localhost/api/export/standings?tournamentId=internal"
          )
        );
        const standingsText = await standingsResponse.text();
        const exportText = await exportResponse.text();

        assert.equal(standingsResponse.status, 503);
        assert.equal(exportResponse.status, 503);
        assert.deepEqual(JSON.parse(standingsText), {
          error: "SERVICE_UNAVAILABLE",
        });
        assert.deepEqual(JSON.parse(exportText), {
          error: "SERVICE_UNAVAILABLE",
        });
        assert.doesNotMatch(standingsText, new RegExp(internalMessage));
        assert.doesNotMatch(exportText, new RegExp(internalMessage));
        assert.doesNotMatch(standingsText, /standings\s*:/i);
        assert.doesNotMatch(exportText, /^"rank"/);
        assert.equal(log.mock.calls.length, 0);
      } finally {
        restoreFindUnique();
      }
    });

    database
      .prepare(
        "UPDATE Tournament SET rankingFormulaVersion = ? WHERE id = ?"
      )
      .run("unknown-stored-version", "legacy-csv");

    await t.test("corrupted stored enum data is never exposed", async (t) => {
      t.mock.method(console, "error", () => {});

      const tournamentsResponse = await getTournaments(
        new Request("http://localhost/api/tournaments")
      );
      const standingsResponse = await getStandings(
        new Request(
          "http://localhost/api/standings?tournamentId=legacy-csv"
        )
      );
      const exportResponse = await exportStandings(
        new Request(
          "http://localhost/api/export/standings?tournamentId=legacy-csv"
        )
      );
      const standingsText = await standingsResponse.text();
      const exportText = await exportResponse.text();

      assert.equal(tournamentsResponse.status, 503);
      assert.equal(standingsResponse.status, 503);
      assert.equal(exportResponse.status, 503);
      assert.deepEqual(JSON.parse(standingsText), {
        error: "SERVICE_UNAVAILABLE",
      });
      assert.deepEqual(JSON.parse(exportText), {
        error: "SERVICE_UNAVAILABLE",
      });
      assert.doesNotMatch(standingsText, /unknown-stored-version/);
      assert.doesNotMatch(exportText, /unknown-stored-version/);
    });
  } finally {
    if (prisma) await prisma.$disconnect();
    if (database?.open) database.close();

    if (previousDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }

    testDatabase.cleanup();
  }

  assert.equal(existsSync(testDatabase.directory), false);
});
