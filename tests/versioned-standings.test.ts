import assert from "node:assert/strict";
import test from "node:test";

import {
  StandingsDataIntegrityError,
  UnsupportedRankingFormulaError,
  calculateStandings,
} from "../lib/standings";
import {
  opponentAdjustedScore,
  sortOpponentAdjustedStandings,
} from "../lib/standings/opponent-adjusted-v2";
import { getRankingFormulaMetadata } from "../lib/standings/metadata";
import { rankStandings } from "../lib/standings/ranking";

const unsupportedFormulaMessage = "Unsupported ranking formula configuration.";

type Team = {
  id: string;
  teamNumber: string;
  name: string | null;
};

type Ballot = {
  id: string;
  submitted: boolean;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
};

type Pairing = {
  id: string;
  prosecutionId: string;
  defenseId: string;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  ballots: Ballot[];
};

const team = (id: string, teamNumber: string): Team => ({
  id,
  teamNumber,
  name: id,
});

const ballot = (
  id: string,
  prosecutionTotal: number | null,
  defenseTotal: number | null,
  submitted = true
): Ballot => ({ id, prosecutionTotal, defenseTotal, submitted });

const pairing = (
  id: string,
  prosecutionId: string,
  defenseId: string,
  ballots: Ballot[],
  allLoss = false
): Pairing => ({
  id,
  prosecutionId,
  defenseId,
  prosecutionAllLossPenalty: allLoss,
  defenseAllLossPenalty: false,
  ballots,
});

function v2(teams: Team[], pairings: Pairing[]) {
  return calculateStandings("opponent_adjusted_v2", teams, pairings).standings;
}

function legacy(teams: Team[], pairings: Pairing[]) {
  return calculateStandings("legacy_v1", teams, pairings).standings;
}

function standing<T extends { teamId: string }>(standings: T[], teamId: string) {
  const value = standings.find((item) => item.teamId === teamId);
  assert.ok(value, `missing standing for ${teamId}`);
  return value;
}

test("unknown formula versions fail closed", () => {
  assert.throws(
    () => calculateStandings("unknown_version", [], []),
    (error) => {
      assert.ok(error instanceof UnsupportedRankingFormulaError);
      assert.equal(error.message, unsupportedFormulaMessage);
      assert.doesNotMatch(error.message, /unknown_version/);
      return true;
    }
  );
});

test("formula metadata rejects unknown runtime versions", () => {
  assert.throws(
    () => getRankingFormulaMetadata("unknown_version"),
    (error) => {
      assert.ok(error instanceof UnsupportedRankingFormulaError);
      assert.equal(error.message, unsupportedFormulaMessage);
      assert.doesNotMatch(error.message, /unknown_version/);
      return true;
    }
  );
});

test("v2 ignores unsubmitted ballots completely", () => {
  const standings = v2([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [ballot("draft", 100, 0, false)]),
  ]);

  assert.equal(standing(standings, "A").rawWins, 0);
  assert.equal(standing(standings, "A").rawLosses, 0);
  assert.equal(standing(standings, "A").PD, 0);
  assert.equal(standing(standings, "A").OAP, 0);
});

test("legacy v1 ignores unsubmitted ballots completely", () => {
  const standings = legacy([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [ballot("draft", 100, 0, false)]),
  ]);

  assert.equal(standing(standings, "A").rawWins, 0);
  assert.equal(standing(standings, "A").rawLosses, 0);
  assert.equal(standing(standings, "A").PD, 0);
});

test("v2 rejects submitted ballots with missing totals and identifies the ballot", () => {
  assert.throws(
    () =>
      v2([team("A", "1"), team("B", "2")], [
        pairing("ab", "A", "B", [ballot("malformed-ballot", null, 10)]),
      ]),
    (error) => {
      assert.ok(error instanceof StandingsDataIntegrityError);
      assert.equal(error.ballotId, "malformed-ballot");
      assert.match(error.message, /malformed-ballot/);
      return true;
    }
  );
});

test("v2 counts wins, ties, losses, judge ballots, and cumulative raw PD", () => {
  const standings = v2([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [
      ballot("a-win", 60, 50),
      ballot("tie", 55, 55),
      ballot("a-loss", 40, 45),
    ]),
  ]);

  const a = standing(standings, "A");
  const b = standing(standings, "B");
  assert.equal(a.rawWins, 1.5);
  assert.equal(a.rawLosses, 1);
  assert.equal(a.PD, 5);
  assert.equal(b.rawWins, 1.5);
  assert.equal(b.rawLosses, 1);
  assert.equal(b.PD, -5);
});

test("a tied v2 ballot contributes zero OAP", () => {
  const standings = v2([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [ballot("tie", 50, 50)]),
  ]);

  assert.equal(standing(standings, "A").rawWins, 0.5);
  assert.equal(standing(standings, "B").rawWins, 0.5);
  assert.equal(standing(standings, "A").OAP, 0);
  assert.equal(standing(standings, "B").OAP, 0);
});

test("v2 excludes every head-to-head ballot when measuring opponent strength", () => {
  const standings = v2(
    [team("A", "1"), team("B", "2"), team("C", "3")],
    [
      pairing("ab-1", "A", "B", [ballot("ab-judge-1", 60, 40)]),
      pairing("ab-2", "A", "B", [ballot("ab-judge-2", 70, 50)]),
      pairing("bc", "B", "C", [ballot("bc-judge", 60, 40)]),
    ]
  );

  assert.equal(standing(standings, "A").OAP, 0.5);
});

test("beating an opponent does not lower the strength used for that matchup", () => {
  const standings = v2(
    [team("A", "1"), team("B", "2"), team("C", "3")],
    [
      pairing("ab", "A", "B", [ballot("ab", 60, 40)]),
      pairing("bc", "B", "C", [ballot("bc", 60, 40)]),
    ]
  );

  assert.equal(standing(standings, "A").OAP, 0.5);
});

test("losing to an opponent does not raise the strength used for that matchup", () => {
  const standings = v2(
    [team("A", "1"), team("B", "2"), team("C", "3")],
    [
      pairing("ab", "A", "B", [ballot("ab", 40, 60)]),
      pairing("bc", "B", "C", [ballot("bc", 40, 60)]),
    ]
  );

  assert.equal(standing(standings, "A").OAP, -0.5);
});

test("an opponent with no other preliminary opponents has neutral strength", () => {
  const standings = v2([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [ballot("ab", 60, 40)]),
  ]);

  assert.ok(Math.abs(standing(standings, "A").OAP - 1 / 3) < 1e-12);
});

test("same margin rewards stronger wins and protects stronger-opponent losses", () => {
  const strongWin = v2(
    [team("A", "1"), team("B", "2"), team("C", "3")],
    [
      pairing("ab", "A", "B", [ballot("ab", 60, 40)]),
      pairing("bc", "B", "C", [ballot("bc", 60, 40)]),
    ]
  );
  const weakWin = v2(
    [team("A", "1"), team("B", "2"), team("C", "3")],
    [
      pairing("ab", "A", "B", [ballot("ab", 60, 40)]),
      pairing("bc", "B", "C", [ballot("bc", 40, 60)]),
    ]
  );
  const strongLoss = v2(
    [team("A", "1"), team("B", "2"), team("C", "3")],
    [
      pairing("ab", "A", "B", [ballot("ab", 40, 60)]),
      pairing("bc", "B", "C", [ballot("bc", 60, 40)]),
    ]
  );
  const weakLoss = v2(
    [team("A", "1"), team("B", "2"), team("C", "3")],
    [
      pairing("ab", "A", "B", [ballot("ab", 40, 60)]),
      pairing("bc", "B", "C", [ballot("bc", 40, 60)]),
    ]
  );

  assert.ok(standing(strongWin, "A").OAP > standing(weakWin, "A").OAP);
  assert.ok(standing(strongLoss, "A").OAP > standing(weakLoss, "A").OAP);
});

test("margin compression has diminishing additional effect", () => {
  const twenty = v2([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [ballot("ab", 60, 40)]),
  ]);
  const hundred = v2([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [ballot("ab", 150, 50)]),
  ]);

  assert.ok(Math.abs(standing(twenty, "A").OAP - 1 / 3) < 1e-12);
  assert.ok(Math.abs(standing(hundred, "A").OAP - 5 / 9) < 1e-12);
});

test("All Loss applies once to both teams even with zero ballots", () => {
  const standings = v2([team("A", "1"), team("B", "2")], [
    pairing("ab", "A", "B", [], true),
  ]);

  for (const teamId of ["A", "B"]) {
    const value = standing(standings, teamId);
    assert.equal(value.rawWins, 0);
    assert.equal(value.rankingWins, -1);
    assert.equal(value.allLossPenaltyCount, 1);
    assert.equal(value.PD, 0);
    assert.equal(value.OAP, 0);
    assert.equal(value.S, -100);
  }
});

test("a half Official W advantage dominates opposite OAP extremes", () => {
  assert.ok(opponentAdjustedScore(0.5, -1) > opponentAdjustedScore(0, 1));
});

test("v2 sorting uses full precision without turning Team Number into a tiebreaker", () => {
  const base = {
    teamName: null,
    W: 1,
    rankingWins: 1,
    rawWins: 1,
    rawLosses: 0,
    allLossPenaltyCount: 0,
    OAP: 0,
    PD: 0,
    S: 100,
    opponents: [],
  };
  const values = [
    { ...base, teamId: "ten", teamNumber: "10" },
    { ...base, teamId: "two", teamNumber: "2" },
    {
      ...base,
      teamId: "precise",
      teamNumber: "3",
      OAP: 0.00000001,
      S: 100.0000002,
    },
  ];

  values.sort(sortOpponentAdjustedStandings);
  assert.deepEqual(
    values.map((value) => value.teamId),
    ["precise", "ten", "two"]
  );
  assert.equal(sortOpponentAdjustedStandings(values[1], values[2]), 0);
});

test("formula metadata exposes version-specific official columns and documentation", () => {
  const legacy = getRankingFormulaMetadata("legacy_v1");
  const adjusted = getRankingFormulaMetadata("opponent_adjusted_v2");

  assert.equal(legacy.usesCS, true);
  assert.equal(legacy.usesOAP, false);
  assert.ok(legacy.columns.some((column) => column.key === "CS"));
  assert.equal(adjusted.usesCS, false);
  assert.equal(adjusted.usesOAP, true);
  assert.doesNotMatch(adjusted.rankingOrder, /Team #/);
  assert.match(adjusted.fullExplanation, /identical ranking metrics remain tied/i);
  assert.ok(!adjusted.columns.some((column) => column.key === "CS"));
  for (const key of ["rankingWins", "OAP", "PD", "S"]) {
    assert.ok(adjusted.columns.some((column) => column.key === key));
  }
  for (const phrase of [
    "S = 100W + 20 × OAP",
    "head-to-head",
    "Raw W",
    "0.5",
    "championship",
    "diminishing",
    "cannot be overturned",
  ]) {
    assert.ok(
      adjusted.fullExplanation.toLowerCase().includes(phrase.toLowerCase())
    );
  }
});

// Mathematically equal OAP values must stay equal regardless of the order the
// ballots are summed in, so exact ties share a rank instead of falling back to
// Team Number display order.
function marginPairing(
  id: string,
  prosecutionId: string,
  defenseId: string,
  margins: readonly number[]
): Pairing {
  return {
    id,
    prosecutionId,
    defenseId,
    prosecutionAllLossPenalty: false,
    defenseAllLossPenalty: false,
    ballots: margins.map((margin, index) => ({
      id: `${id}-ballot-${index}`,
      submitted: true,
      prosecutionTotal: 80 + Math.max(margin, 0),
      defenseTotal: 80 + Math.max(-margin, 0),
    })),
  };
}

function rankedTeams(pairings: Pairing[]) {
  const teams = ["1", "2", "3", "4"].map((number) => team(`t${number}`, number));
  return rankStandings(calculateStandings("opponent_adjusted_v2", teams, pairings));
}

test("v2 exact ties share a rank when the same margins arrive in a different order", () => {
  const ranked = rankedTeams([
    marginPairing("p1", "t1", "t2", [2, 5, 6]),
    marginPairing("p2", "t3", "t4", [6, 5, 2]),
  ]);
  const byTeam = new Map(ranked.map(({ rank, standing }) => [standing.teamNumber, { rank, standing }]));
  assert.equal(byTeam.get("1")?.rank, 1);
  assert.equal(byTeam.get("3")?.rank, 1);
  assert.equal(byTeam.get("4")?.rank, 3);
  assert.equal(byTeam.get("2")?.rank, 3);
  assert.equal(byTeam.get("1")?.standing.OAP, byTeam.get("3")?.standing.OAP);
  assert.equal(byTeam.get("1")?.standing.S, byTeam.get("3")?.standing.S);
  // (2/22 + 5/25 + 6/26) × (2/3) / 3, computed exactly.
  assert.equal(byTeam.get("1")?.standing.OAP, 746 / 6435);
});

test("v2 exact ties across several rounds share a rank", () => {
  const ranked = rankedTeams([
    marginPairing("r1a", "t1", "t2", [-1, 8, 10]),
    marginPairing("r1b", "t3", "t4", [-2, 2, 10]),
    marginPairing("r2a", "t1", "t3", [5, 5, -5]),
    marginPairing("r2b", "t2", "t4", [8, -11, -12]),
    marginPairing("r3a", "t4", "t1", [-4, 8, -1]),
    marginPairing("r3b", "t3", "t2", [1, 8, 5]),
  ]);
  const byTeam = new Map(ranked.map(({ rank, standing }) => [standing.teamNumber, { rank, standing }]));
  assert.equal(byTeam.get("1")?.standing.OAP, 61 / 1215);
  assert.equal(byTeam.get("3")?.standing.OAP, 61 / 1215);
  assert.equal(byTeam.get("1")?.rank, byTeam.get("3")?.rank);
});

test("v2 results do not depend on ballot or pairing order", () => {
  const pairings = [
    marginPairing("r1a", "t1", "t2", [-1, 8, 10]),
    marginPairing("r1b", "t3", "t4", [-2, 2, 10]),
    marginPairing("r2a", "t1", "t3", [5, 5, -5]),
    marginPairing("r2b", "t2", "t4", [8, -11, -12]),
  ];
  const forward = rankedTeams(pairings);
  const reversed = rankedTeams(
    [...pairings].reverse().map((pairing) => ({
      ...pairing,
      ballots: [...pairing.ballots].reverse(),
    }))
  );
  // Opponents are listed in pairing order; every ranking value must match.
  const canonical = (ranked: ReturnType<typeof rankedTeams>) =>
    ranked.map(({ rank, standing }) => ({
      rank,
      standing: { ...standing, opponents: [...standing.opponents].sort() },
    }));
  assert.deepEqual(canonical(reversed), canonical(forward));
});
