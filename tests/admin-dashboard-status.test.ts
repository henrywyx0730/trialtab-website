import assert from "node:assert/strict";
import test from "node:test";

import type { AdminJudge } from "../lib/authorization/admin-judges-client";
import {
  loadAdminDashboardStatus,
  parseDashboardChampionship,
  summarizeBallots,
  summarizeChampionship,
  summarizeJudges,
  summarizePairings,
  summarizeTeams,
  type DashboardStatusLine,
} from "../lib/authorization/admin-dashboard-status";

const text = (line: DashboardStatusLine | undefined) =>
  line?.map((part) => part.text).join(" · ");

function judge(overrides: Partial<AdminJudge>): AdminJudge {
  return {
    id: "judge",
    name: "Judge",
    legacyContactEmail: null,
    identityContactEmail: null,
    verifiedAccountEmail: null,
    identityStatus: "CLAIMED",
    invitationStatus: "CLAIMED",
    accessStatus: "ACTIVE",
    assignments: [],
    ...overrides,
  };
}

test("team counts read as plain text", () => {
  assert.equal(text(summarizeTeams(0)), "No teams yet");
  assert.equal(text(summarizeTeams(1)), "1 team");
  assert.equal(text(summarizeTeams(10)), "10 teams");
});

test("Judge counts match the Judges page summary and hide zero parts", () => {
  assert.equal(text(summarizeJudges([])), "No Judges yet");
  const judges = [
    judge({ id: "a" }),
    judge({ id: "b" }),
    judge({ id: "c", accessStatus: "PENDING", invitationStatus: "DELIVERED" }),
    judge({ id: "d", accessStatus: "PENDING", invitationStatus: "EXPIRED" }),
  ];
  const line = summarizeJudges(judges);
  assert.equal(text(line), "2 active · 2 pending · 1 needs attention");
  assert.deepEqual(
    line.map((part) => Boolean(part.attention)),
    [false, false, true]
  );
  assert.equal(text(summarizeJudges([judge({ id: "a" })])), "1 active");
  // Only revoked Judges: none active, pending, or needing attention.
  assert.equal(
    text(summarizeJudges([judge({ id: "r", accessStatus: "REVOKED", invitationStatus: "REVOKED" })])),
    "1 Judge"
  );
});

test("pairings count distinct preliminary rounds", () => {
  assert.equal(text(summarizePairings([], 4)), "No pairings yet");
  const pairings = [
    { id: "p1", roundNumber: 1 },
    { id: "p2", roundNumber: 1 },
    { id: "p3", roundNumber: 3 },
  ];
  assert.equal(text(summarizePairings(pairings, 4)), "2 of 4 rounds paired");
  assert.equal(text(summarizePairings([{ id: "p", roundNumber: 1 }], 1)), "1 of 1 round paired");
});

test("Ballots use the Ballot Review counted rule and ignore championship Ballots", () => {
  const pairings = [
    { id: "r1", roundNumber: 1 },
    { id: "r2a", roundNumber: 2 },
    { id: "r2b", roundNumber: 2 },
  ];
  const submitted = (pairingId: string) => ({
    pairingId,
    lifecycleStatus: "SUBMITTED",
    submitted: true,
  });
  const ballots = [
    submitted("r1"),
    submitted("r1"),
    submitted("r2a"),
    { pairingId: "r2b", lifecycleStatus: "DRAFT", submitted: false },
    { pairingId: "r2b", lifecycleStatus: "REOPENED", submitted: false },
    // A SUBMITTED lifecycle without the submitted flag is not counted ("Review required").
    { pairingId: "r2b", lifecycleStatus: "SUBMITTED", submitted: false },
    // The championship pairing is never in the preliminary Pairings read.
    submitted("final"),
  ];
  const result = summarizeBallots(pairings, ballots);
  assert.equal(text(result.ballotReview), "Round 2: 1 submitted · 3 not counted");
  assert.equal(text(result.standings), "Based on 3 submitted Ballots");

  const clean = summarizeBallots(pairings, [submitted("r2a")]);
  assert.equal(text(clean.ballotReview), "Round 2: 1 submitted");
  assert.equal(text(clean.standings), "Based on 1 submitted Ballot");

  const none = summarizeBallots(pairings, [submitted("final")]);
  assert.equal(text(none.ballotReview), "No Ballots yet");
  assert.equal(text(none.standings), "No submitted Ballots yet");
});

test("the latest paired round is shown even before its Ballots arrive", () => {
  const pairings = [
    { id: "r1", roundNumber: 1 },
    { id: "r2", roundNumber: 2 },
  ];
  const result = summarizeBallots(pairings, [
    { pairingId: "r1", lifecycleStatus: "SUBMITTED", submitted: true },
  ]);
  assert.equal(text(result.ballotReview), "Round 2: 0 submitted");
  assert.equal(text(result.standings), "Based on 1 submitted Ballot");
});

test("championship shows the finalists and submitted Ballot count", () => {
  assert.equal(text(summarizeChampionship({ teams: [], pairing: null })), "Not set up yet");
  const parsed = parseDashboardChampionship({
    teams: [
      { id: "t3", teamNumber: "3", name: null },
      { id: "t6", teamNumber: "6", name: "Six" },
    ],
    pairing: { id: "final", prosecutionId: "t3", defenseId: "t6", ballots: [{}, {}] },
  });
  assert.ok(parsed);
  assert.equal(text(summarizeChampionship(parsed)), "Team 3 vs Team 6 · 2 Ballots");
  assert.equal(parseDashboardChampionship({ pairing: null }), null);
});

test("a failed read leaves only its own lines out", async () => {
  const calls: string[] = [];
  const implementation = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("/api/teams")) {
      return Response.json([{ id: "t1", teamNumber: "1", name: null, members: [] }]);
    }
    if (url.startsWith("/api/judges")) return Response.json({ error: "x" }, { status: 500 });
    if (url.startsWith("/api/pairings")) {
      return Response.json([
        {
          id: "r1",
          roundNumber: 1,
          prosecutionId: "t1",
          defenseId: "t2",
          room: null,
          presidingJudgeName: null,
          scoringJudgeNames: null,
          prosecutionTeam: { id: "t1", teamNumber: "1", name: null },
          defenseTeam: { id: "t2", teamNumber: "2", name: null },
        },
      ]);
    }
    if (url.startsWith("/api/ballots")) {
      return Response.json([{ pairingId: "r1", lifecycleStatus: "SUBMITTED", submitted: true }]);
    }
    if (url.startsWith("/api/championship")) throw new Error("network");
    throw new Error(`Unexpected ${url}`);
  }) as typeof fetch;

  const status = await loadAdminDashboardStatus({ id: "a&b", rounds: 4 }, implementation);
  assert.equal(text(status.teams), "1 team");
  assert.equal(status.judges, undefined);
  assert.equal(text(status.pairings), "1 of 4 rounds paired");
  assert.equal(text(status.ballotReview), "Round 1: 1 submitted");
  assert.equal(text(status.standings), "Based on 1 submitted Ballot");
  assert.equal(status.championship, undefined);
  assert.ok(calls.every((url) => url.includes("tournamentId=a%26b")), calls.join(", "));
});
