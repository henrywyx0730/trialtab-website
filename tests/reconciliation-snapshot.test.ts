import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "../app/generated/prisma/client";
import { AuthorizationError } from "../lib/authorization/authorization";
import { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";
import { expectedScoreKeys } from "../lib/ballots/ballot-lifecycle";
import { compareReconciliationSnapshots } from "../lib/reconciliation/compare";
import {
  deriveCommentFingerprintKey,
  loadReconciliationSnapshot,
} from "../lib/reconciliation/snapshot-builder";
import {
  parseReconciliationSnapshot,
  reconciliationScoreKeys,
  type ReconciliationFormat,
} from "../lib/reconciliation/snapshot-format";
import { createReconciliationSnapshotHandler } from "../lib/reconciliation/snapshot-http";

import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
  type TestSqliteDatabase,
} from "./database-test-utils";

const repositoryRoot = process.cwd();
const passphrase = "correct horse battery staple";
const officialSource = {
  mode: "official",
  dataPartition: "official",
  origin: "https://trialtab.org",
} as const;
const fixedNow = new Date("2026-10-29T18:00:00.000Z");

type BallotSeed = {
  id: string;
  judgeName: string;
  lifecycleStatus?: "DRAFT" | "SUBMITTED" | "REOPENED";
  values: (key: string) => number;
  comments?: Record<string, string>;
  generalComments?: string;
  assignment?: { judgeId: string; position: "PRESIDING" | "SCORING" };
};

function seedUser(database: TestSqliteDatabase, id: string) {
  const now = new Date().toISOString();
  database
    .prepare("INSERT INTO User (id, createdAt, updatedAt) VALUES (?, ?, ?)")
    .run(id, now, now);
}

function seedMembership(
  database: TestSqliteDatabase,
  userId: string,
  tournamentId: string,
  role: "ADMIN" | "JUDGE"
) {
  const now = new Date().toISOString();
  const membershipId = `membership-${userId}-${tournamentId}`;
  database
    .prepare(
      `INSERT INTO TournamentMembership (id, userId, tournamentId, role, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(membershipId, userId, tournamentId, role, now, now);
  database
    .prepare(
      `INSERT INTO TournamentRoleGrant (id, membershipId, role, createdAt)
       VALUES (?, ?, ?, ?)`
    )
    .run(`fixture:${membershipId}:${role}`, membershipId, role, now);
}

function seedTournament(
  database: TestSqliteDatabase,
  input: {
    id: string;
    format: ReconciliationFormat;
    rankingFormulaVersion?: "legacy_v1" | "opponent_adjusted_v2";
    teams: Array<[id: string, teamNumber: string, name: string]>;
  }
) {
  database
    .prepare(
      `INSERT INTO Tournament (id, name, rounds, format, rankingFormulaVersion)
       VALUES (?, ?, 4, ?, ?)`
    )
    .run(
      input.id,
      `Tournament ${input.id}`,
      input.format,
      input.rankingFormulaVersion ?? "opponent_adjusted_v2"
    );
  for (const [id, teamNumber, name] of input.teams) {
    database
      .prepare("INSERT INTO Team (id, tournamentId, teamNumber, name) VALUES (?, ?, ?, ?)")
      .run(id, input.id, teamNumber, name);
  }
}

function seedPairing(
  database: TestSqliteDatabase,
  input: {
    id: string;
    tournamentId: string;
    format: ReconciliationFormat;
    roundNumber: number;
    prosecutionId: string;
    defenseId: string;
    defenseAllLossPenalty?: boolean;
    ballots: BallotSeed[];
  }
) {
  database
    .prepare(
      `INSERT INTO Pairing (
        id, tournamentId, roundNumber, prosecutionId, defenseId,
        prosecutionAllLossPenalty, defenseAllLossPenalty, isChampionship
      ) VALUES (?, ?, ?, ?, ?, 0, ?, 0)`
    )
    .run(
      input.id,
      input.tournamentId,
      input.roundNumber,
      input.prosecutionId,
      input.defenseId,
      input.defenseAllLossPenalty ? 1 : 0
    );

  for (const ballot of input.ballots) {
    const keys = reconciliationScoreKeys(input.format);
    const total = (side: "P" | "D") =>
      keys
        .filter((key) => key.startsWith(`${side}:`))
        .reduce((sum, key) => sum + ballot.values(key), 0);
    const lifecycleStatus = ballot.lifecycleStatus ?? "SUBMITTED";
    const complete = lifecycleStatus === "SUBMITTED";
    const prosecutionTotal = total("P");
    const defenseTotal = total("D");
    const winnerTeamId =
      prosecutionTotal > defenseTotal
        ? input.prosecutionId
        : defenseTotal > prosecutionTotal
          ? input.defenseId
          : null;
    let assignmentId: string | null = null;
    if (ballot.assignment) {
      assignmentId = `assignment-${ballot.id}`;
      database
        .prepare(
          `INSERT INTO JudgeAssignment (id, pairingId, judgeId, position, status)
           VALUES (?, ?, ?, ?, 'assigned')`
        )
        .run(assignmentId, input.id, ballot.assignment.judgeId, ballot.assignment.position);
    }
    database
      .prepare(
        `INSERT INTO Ballot (
          id, pairingId, judgeAssignmentId, judgeName, prosecutionTotal, defenseTotal,
          winnerTeamId, margin, generalComments, provenance, lifecycleStatus, submitted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ballot.id,
        input.id,
        assignmentId,
        ballot.judgeName,
        complete ? prosecutionTotal : null,
        complete ? defenseTotal : null,
        complete ? winnerTeamId : null,
        complete ? Math.abs(prosecutionTotal - defenseTotal) : null,
        ballot.generalComments ?? null,
        ballot.assignment ? "JUDGE_ONLINE" : "ADMIN_PAPER",
        lifecycleStatus,
        complete ? 1 : 0
      );
    keys.forEach((key, index) => {
      const [side, category, slot] = key.split(":");
      database
        .prepare(
          `INSERT INTO Score (id, ballotId, side, category, slot, value, comment)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          `${ballot.id}-score-${index}`,
          ballot.id,
          side,
          category,
          slot === "none" ? null : Number(slot),
          ballot.values(key),
          ballot.comments?.[key] ?? null
        );
    });
  }
}

function databaseDigest(database: TestSqliteDatabase) {
  const tables = database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all() as Array<{ name: string }>;
  const hash = createHash("sha256");
  for (const { name } of tables) {
    hash.update(name);
    hash.update(JSON.stringify(database.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()));
  }
  return hash.digest("hex");
}

function snapshotRequest(body: unknown, userId: string | null) {
  const headers = new Headers({ "content-type": "application/json" });
  if (userId) headers.set("x-test-user", userId);
  return new Request("http://localhost/api/reconciliation/snapshot", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

test("reconciliation snapshots are portable, read-only, and exact-tournament authorized", async (t) => {
  const testDatabase = createDisposableTestDatabase("numt-reconciliation-", repositoryRoot);
  const previousDatabaseUrl = process.env.DATABASE_URL;
  let prisma: PrismaClient | undefined;

  try {
    const deployment = deployCommittedMigrations(repositoryRoot, testDatabase);
    assert.equal(deployment.status, 0);
    process.env.DATABASE_URL = testDatabase.databaseUrl;
    const database = testDatabase.openDatabase();
    prisma = (await import("../lib/prisma")).prisma as unknown as PrismaClient;

    for (const user of ["admin", "judge-user", "outsider"]) seedUser(database, user);
    seedTournament(database, {
      id: "t4",
      format: "4v4",
      teams: [
        ["team-101", "101", "Prosecution Academy"],
        ["team-202", "202", "Defense Institute"],
        ["team-303", "303", "Third School"],
      ],
    });
    database
      .prepare("INSERT INTO Judge (id, tournamentId, name, accessCode) VALUES ('judge-a', 't4', 'Avery Judge', 'code-a')")
      .run();
    seedPairing(database, {
      id: "pairing-r1",
      tournamentId: "t4",
      format: "4v4",
      roundNumber: 1,
      prosecutionId: "team-101",
      defenseId: "team-202",
      ballots: [
        {
          id: "ballot-online",
          judgeName: "Avery Judge",
          assignment: { judgeId: "judge-a", position: "PRESIDING" },
          values: (key) => (key.startsWith("P:") ? 8 : 7),
          comments: { "P:opening:none": "Confident opening, strong theme." },
          generalComments: "Private Judge remark",
        },
        {
          id: "ballot-paper",
          judgeName: "Blake Paper",
          values: () => 7,
        },
      ],
    });
    seedPairing(database, {
      id: "pairing-r2",
      tournamentId: "t4",
      format: "4v4",
      roundNumber: 2,
      prosecutionId: "team-303",
      defenseId: "team-101",
      defenseAllLossPenalty: true,
      ballots: [
        { id: "ballot-draft", judgeName: "Casey Draft", lifecycleStatus: "DRAFT", values: () => 6 },
      ],
    });
    seedTournament(database, {
      id: "t6",
      format: "6v6",
      teams: [
        ["team-6a", "601", "Six A"],
        ["team-6b", "602", "Six B"],
      ],
    });
    seedPairing(database, {
      id: "pairing-6",
      tournamentId: "t6",
      format: "6v6",
      roundNumber: 1,
      prosecutionId: "team-6a",
      defenseId: "team-6b",
      ballots: [{ id: "ballot-6", judgeName: "Six Judge", values: () => 9 }],
    });
    seedTournament(database, {
      id: "foreign",
      format: "4v4",
      teams: [["foreign-1", "901", "Foreign"]],
    });
    seedTournament(database, {
      id: "legacy",
      format: "4v4",
      rankingFormulaVersion: "legacy_v1",
      teams: [["legacy-1", "801", "Legacy"]],
    });
    seedMembership(database, "admin", "t4", "ADMIN");
    seedMembership(database, "admin", "t6", "ADMIN");
    seedMembership(database, "admin", "legacy", "ADMIN");
    seedMembership(database, "judge-user", "t4", "JUDGE");

    const key = deriveCommentFingerprintKey(passphrase);
    const load = (tournamentId: string, fingerprintKey = key) =>
      loadReconciliationSnapshot(prisma!, {
        tournamentId,
        fingerprintKey,
        source: officialSource,
        now: fixedNow,
      });

    await t.test("the snapshot omits database identifiers and comment text", async () => {
      const snapshot = await load("t4");
      const serialized = JSON.stringify(snapshot);
      for (const forbidden of [
        "t4",
        "team-101",
        "pairing-r1",
        "ballot-online",
        "judge-a",
        "assignment-ballot-online",
        "Confident opening",
        "Private Judge remark",
      ]) {
        assert.equal(serialized.includes(`"${forbidden}`), false, forbidden);
        assert.equal(serialized.includes(forbidden), forbidden === "t4", forbidden);
      }
      assert.equal(parseReconciliationSnapshot(JSON.parse(serialized)).ok, true);
      assert.deepEqual(snapshot.source, { ...officialSource, generatedAt: fixedNow.toISOString() });
      assert.deepEqual(
        snapshot.teams.map(({ teamNumber }) => teamNumber),
        ["101", "202", "303"]
      );

      const [roundOne, roundTwo] = snapshot.pairings;
      assert.equal(roundOne.prosecutionTeamNumber, "101");
      assert.equal(roundOne.defenseTeamNumber, "202");
      assert.equal(roundTwo.defenseAllLossPenalty, true);
      const online = roundOne.ballots.find(({ judgeName }) => judgeName === "Avery Judge")!;
      assert.equal(online.position, "PRESIDING");
      assert.equal(online.provenance, "JUDGE_ONLINE");
      assert.equal(online.winner, "P");
      assert.equal(online.margin, 10);
      assert.equal(online.prosecutionTotal, 80);
      assert.match(online.generalCommentFingerprint ?? "", /^[0-9a-f]{64}$/u);
      assert.match(online.scores[0].commentFingerprint ?? "", /^[0-9a-f]{64}$/u);
      assert.equal(online.scores[1].commentFingerprint, null);
      const paper = roundOne.ballots.find(({ judgeName }) => judgeName === "Blake Paper")!;
      assert.equal(paper.position, null);
      assert.equal(paper.winner, "TIE");
      assert.equal(paper.margin, 0);
      assert.equal(roundTwo.ballots[0].lifecycleStatus, "DRAFT");
      assert.equal(roundTwo.ballots[0].winner, null);
    });

    await t.test("4v4 and 6v6 snapshots carry every enforced score field in order", async () => {
      for (const [tournamentId, format, count] of [
        ["t4", "4v4", 20],
        ["t6", "6v6", 28],
      ] as const) {
        const snapshot = await load(tournamentId);
        const keys = snapshot.pairings[0].ballots[0].scores.map((score) => score.key);
        assert.equal(keys.length, count);
        assert.deepEqual(keys, reconciliationScoreKeys(format));
        assert.deepEqual(new Set(keys), expectedScoreKeys(format));
      }
    });

    await t.test("comment fingerprints are keyed by the comparison passphrase", async () => {
      const first = await load("t4");
      const second = await load("t4", deriveCommentFingerprintKey(passphrase));
      const other = await load("t4", deriveCommentFingerprintKey("a different passphrase"));
      const fingerprintOf = (snapshot: typeof first) =>
        snapshot.pairings[0].ballots.find(({ judgeName }) => judgeName === "Avery Judge")!
          .scores[0].commentFingerprint;
      assert.equal(first.commentFingerprints.keyCheck, second.commentFingerprints.keyCheck);
      assert.equal(fingerprintOf(first), fingerprintOf(second));
      assert.notEqual(first.commentFingerprints.keyCheck, other.commentFingerprints.keyCheck);
      assert.notEqual(fingerprintOf(first), fingerprintOf(other));
    });

    await t.test("snapshot standings equal the authoritative standings API", async () => {
      const snapshot = await load("t4");
      const reads = createProtectedTournamentReadHandlers({
        database: prisma!,
        async authenticateRead() {
          return { userId: "admin", sessionId: "test" };
        },
      });
      const response = await reads.getStandings(
        new Request("http://localhost/api/standings?tournamentId=t4")
      );
      assert.equal(response.status, 200);
      const authoritative = (await response.json()) as {
        standings: Array<Record<string, unknown>>;
      };
      assert.equal(snapshot.standings.status, "AVAILABLE");
      if (snapshot.standings.status !== "AVAILABLE") return;
      assert.deepEqual(
        snapshot.standings.rows,
        authoritative.standings.map((row) => ({
          rank: row.rank,
          teamNumber: row.teamNumber,
          rankingWins: row.rankingWins,
          rawWins: row.rawWins,
          rawLosses: row.rawLosses,
          allLossPenaltyCount: row.allLossPenaltyCount,
          PD: row.PD,
          OAP: row.OAP,
          S: row.S,
          opponents: row.opponents,
        }))
      );
    });

    const handler = createReconciliationSnapshotHandler({
      database: prisma,
      async authenticateMutation(request: Request) {
        const userId = request.headers.get("x-test-user");
        if (!userId) throw new AuthorizationError("AUTHENTICATION_REQUIRED");
        return { userId, sessionId: "test-session" };
      },
      source: () => officialSource,
      now: () => fixedNow,
    });

    await t.test("only a live ADMIN of the exact tournament receives a snapshot", async () => {
      const success = await handler(snapshotRequest({ tournamentId: "t4", passphrase }, "admin"));
      assert.equal(success.status, 200);
      assert.equal(success.headers.get("cache-control"), "private, no-store");
      const body = await success.json();
      assert.equal(parseReconciliationSnapshot(body).ok, true);

      const cases: Array<[unknown, string | null, number]> = [
        [{ tournamentId: "t4", passphrase }, null, 401],
        [{ tournamentId: "foreign", passphrase }, "admin", 403],
        [{ tournamentId: "t4", passphrase }, "judge-user", 403],
        [{ tournamentId: "t4", passphrase }, "outsider", 403],
        [{ tournamentId: "missing", passphrase }, "admin", 403],
        [{ tournamentId: "t4", passphrase: "too short" }, "admin", 400],
        [{ tournamentId: "t4" }, "admin", 400],
        [{ passphrase }, "admin", 400],
        [{ tournamentId: "legacy", passphrase }, "admin", 409],
      ];
      for (const [body, userId, status] of cases) {
        const response = await handler(snapshotRequest(body, userId));
        assert.equal(response.status, status, JSON.stringify({ body, userId }));
        const text = await response.text();
        assert.equal(text.includes("Confident opening"), false);
      }
    });

    await t.test("a revoked ADMIN membership is denied on the next request", async () => {
      seedUser(database, "revoked");
      seedMembership(database, "revoked", "t4", "ADMIN");
      assert.equal(
        (await handler(snapshotRequest({ tournamentId: "t4", passphrase }, "revoked"))).status,
        200
      );
      database.prepare("DELETE FROM TournamentMembership WHERE userId = 'revoked'").run();
      assert.equal(
        (await handler(snapshotRequest({ tournamentId: "t4", passphrase }, "revoked"))).status,
        403
      );
    });

    await t.test("exporting snapshots never writes to the database", async () => {
      const before = databaseDigest(database);
      for (const tournamentId of ["t4", "t6"]) {
        await load(tournamentId);
        await handler(snapshotRequest({ tournamentId, passphrase }, "admin"));
      }
      await handler(snapshotRequest({ tournamentId: "foreign", passphrase }, "admin"));
      assert.equal(databaseDigest(database), before);
    });

    await t.test("database-built snapshots verify calculations and separate scoring differences", async () => {
      const betaSource = { mode: "beta", dataPartition: "beta", origin: null } as const;
      const loadBeta = (tournamentId: string) =>
        loadReconciliationSnapshot(prisma!, { tournamentId, fingerprintKey: key, source: betaSource, now: fixedNow });
      const confirmed = { confirmed: true } as const;

      // Identical inputs: the browser-side opponent_adjusted_v2 recomputation
      // must reproduce exactly what the authoritative server exported.
      const official = await load("t6");
      const beta = await loadBeta("t6");
      const identical = compareReconciliationSnapshots(official, beta, confirmed);
      assert.equal(identical.correspondence.status, "CONSISTENT");
      assert.equal(identical.integrity.official.status, "VERIFIED");
      assert.equal(identical.integrity.beta.status, "VERIFIED");
      assert.equal(identical.agreement.status, "IDENTICAL");
      assert.equal(identical.standings.status, "IDENTICAL");

      const fourByFour = compareReconciliationSnapshots(await load("t4"), await loadBeta("t4"), confirmed);
      assert.equal(fourByFour.integrity.official.status, "VERIFIED", "counted Ballots and standings verify");
      assert.equal(fourByFour.agreement.status, "INCOMPLETE", "a Draft Ballot keeps agreement incomplete");
      const counted = (await load("t4")).pairings.flatMap((pairing) =>
        pairing.ballots.map((entry) => [entry.judgeName, entry.counted])
      );
      assert.deepEqual(
        counted.sort(),
        [["Avery Judge", true], ["Blake Paper", true], ["Casey Draft", false]].sort()
      );

      // An independent Beta re-entry by a different person, with one
      // legitimately different score, stored consistently by the lifecycle.
      database.prepare("UPDATE Ballot SET judgeName = 'Henry Wu' WHERE id = 'ballot-6'").run();
      database
        .prepare("UPDATE Score SET value = 4 WHERE ballotId = 'ballot-6' AND side = 'D' AND category = 'closing'")
        .run();
      database
        .prepare(
          "UPDATE Ballot SET defenseTotal = defenseTotal - 5, margin = 5, winnerTeamId = 'team-6a' WHERE id = 'ballot-6'"
        )
        .run();
      const independent = compareReconciliationSnapshots(official, await loadBeta("t6"), confirmed);
      const pair = independent.pairings[0].ballots[0];
      assert.equal(pair.basis, "ONLY_REMAINING");
      assert.deepEqual([pair.official?.judgeName, pair.beta?.judgeName], ["Six Judge", "Henry Wu"]);
      assert.equal(pair.category, "SCORING_DIFFERENCE");
      assert.equal(independent.integrity.beta.status, "VERIFIED");
      assert.equal(independent.counts.CALCULATION_MISMATCH, 0);
      assert.deepEqual(
        pair.fields.filter((entry) => entry.status === "SCORING_DIFFERENCE").map((entry) => [entry.label, entry.official, entry.beta]),
        [
          ["Defense · Closing Argument", "9", "4"],
          ["Defense total", "126", "121"],
          ["Winner", "TIE", "P"],
          ["Margin", "0", "5"],
          ["Point differential (P − D)", "0", "5"],
        ]
      );
      assert.equal(independent.standings.status, "SCORING_DIFFERENCES");

      // A stored total that does not follow from otherwise valid scores is a
      // deterministic calculation mismatch, not a scoring difference.
      database.prepare("UPDATE Ballot SET prosecutionTotal = prosecutionTotal + 1 WHERE id = 'ballot-6'").run();
      const corrupted = compareReconciliationSnapshots(official, await loadBeta("t6"), confirmed);
      assert.equal(corrupted.pairings[0].ballots[0].category, "CALCULATION_MISMATCH");
      assert.equal(corrupted.integrity.beta.status, "MISMATCH");
      assert.ok(corrupted.integrity.beta.issues.some((issue) => issue.code === "TOTAL_MISMATCH"));
      assert.equal(corrupted.integrity.official.status, "VERIFIED");
    });

    database.close();
  } finally {
    await prisma?.$disconnect();
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    testDatabase.cleanup();
  }
});
