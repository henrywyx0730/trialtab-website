import assert from "node:assert/strict";
import test from "node:test";

import { calculateTournamentStandings } from "../lib/standings/service";

test("championship ballots are excluded before v2 validation", () => {
  const result = calculateTournamentStandings({
    rankingFormulaVersion: "opponent_adjusted_v2",
    teams: [
      { id: "A", teamNumber: "1", name: null },
      { id: "B", teamNumber: "2", name: null },
    ],
    pairings: [
      {
        id: "preliminary",
        isChampionship: false,
        prosecutionId: "A",
        defenseId: "B",
        prosecutionAllLossPenalty: false,
        defenseAllLossPenalty: false,
        ballots: [],
      },
      {
        id: "championship",
        isChampionship: true,
        prosecutionId: "A",
        defenseId: "B",
        prosecutionAllLossPenalty: false,
        defenseAllLossPenalty: false,
        ballots: [
          {
            id: "malformed-championship",
            submitted: true,
            prosecutionTotal: null,
            defenseTotal: null,
          },
        ],
      },
    ],
  });

  assert.equal(result.standings.length, 2);
});
