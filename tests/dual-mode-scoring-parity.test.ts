import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAwardFields,
  buildScoreFields,
  calculateBallotPreview,
} from "../lib/ballots/judge-ballot-portal";
import {
  OfficialScoringPolicyError,
  assertOfficialScoringPolicy,
} from "../lib/scoring/official-scoring-policy";
import { calculateTournamentStandings } from "../lib/standings/service";

const teams = [
  { id: "A", teamNumber: "101", name: "Team A" },
  { id: "B", teamNumber: "202", name: "Team B" },
];

function adjustedTournament() {
  return {
    rankingFormulaVersion: "opponent_adjusted_v2",
    teams,
    pairings: [
      {
        id: "pairing-1",
        prosecutionId: "A",
        defenseId: "B",
        prosecutionAllLossPenalty: true,
        defenseAllLossPenalty: false,
        isChampionship: false,
        ballots: [
          {
            id: "tie",
            submitted: true,
            prosecutionTotal: 80,
            defenseTotal: 80,
          },
        ],
      },
    ],
  };
}

test("Official and Beta modes share the current 4v4 and 6v6 score/comment mappings", () => {
  const four = buildScoreFields("4v4");
  const six = buildScoreFields("6v6");
  assert.equal(four.length, 20);
  assert.equal(six.length, 28);
  assert.ok([...four, ...six].every((field) => field.comment === ""));
  assert.equal(new Set(four.map((field) => field.key)).size, 20);
  assert.equal(new Set(six.map((field) => field.key)).size, 28);
  assert.equal(buildAwardFields().length, 8);
});

test("the shared current Ballot preview preserves tie handling", () => {
  const fields = buildScoreFields("4v4").map((field) => ({
    ...field,
    value: "8",
    comment: `${field.key} feedback`,
  }));
  assert.deepEqual(calculateBallotPreview(fields), {
    complete: true,
    prosecutionTotal: 80,
    defenseTotal: 80,
    differential: 0,
    winner: "TIE",
    prosecutionBallotWins: 0.5,
    defenseBallotWins: 0.5,
  });
});

test("Official and Beta modes produce identical opponent-adjusted standings and All Loss penalties", () => {
  const tournament = adjustedTournament();
  const official = calculateTournamentStandings(tournament, {
    TRIALTAB_APPLICATION_MODE: "official",
  });
  const beta = calculateTournamentStandings(tournament, {
    TRIALTAB_APPLICATION_MODE: "beta",
  });
  assert.deepEqual(official, beta);
  assert.equal(official.version, "opponent_adjusted_v2");
  const prosecution = official.standings.find(({ teamId }) => teamId === "A");
  const defense = official.standings.find(({ teamId }) => teamId === "B");
  assert.equal(prosecution?.rawWins, 0.5);
  assert.equal(defense?.rawWins, 0.5);
  assert.equal(prosecution?.allLossPenaltyCount, 1);
  assert.equal(prosecution?.rankingWins, -0.5);
});

test("both modes reject historical ranking formulas before authoritative calculation", () => {
  assert.throws(
    () => assertOfficialScoringPolicy("legacy_v1", { TRIALTAB_APPLICATION_MODE: "official" }),
    OfficialScoringPolicyError
  );
  assert.throws(
    () =>
      calculateTournamentStandings(
        { ...adjustedTournament(), rankingFormulaVersion: "legacy_v1" },
        { TRIALTAB_APPLICATION_MODE: "official" }
      ),
    OfficialScoringPolicyError
  );
  assert.throws(
    () =>
      assertOfficialScoringPolicy("legacy_v1", {
        TRIALTAB_APPLICATION_MODE: "beta",
      }),
    OfficialScoringPolicyError
  );
});
