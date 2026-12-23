import assert from "node:assert/strict";
import test from "node:test";

import { calculateCaseBalance } from "../lib/standings/case-balance";

test("calculateCaseBalance computes Ballots and Trials views per round and excludes Championship/All Loss", () => {
  const result = calculateCaseBalance({
    rounds: 2,
    pairings: [
      // Round 1, Trial 1: 2-0 P (+4, +2 => +6)
      {
        roundNumber: 1,
        isChampionship: false,
        prosecutionAllLossPenalty: false,
        defenseAllLossPenalty: false,
        ballots: [
          { prosecutionTotal: 104, defenseTotal: 100 },
          { prosecutionTotal: 102, defenseTotal: 100 },
        ],
      },
      // Round 1, Trial 2: 1-1 split (+2, -6 => -4)
      {
        roundNumber: 1,
        isChampionship: false,
        prosecutionAllLossPenalty: false,
        defenseAllLossPenalty: false,
        ballots: [
          { prosecutionTotal: 102, defenseTotal: 100 },
          { prosecutionTotal: 94, defenseTotal: 100 },
        ],
      },
      // Round 1, Trial 3: All Loss (must be excluded)
      {
        roundNumber: 1,
        isChampionship: false,
        prosecutionAllLossPenalty: true,
        defenseAllLossPenalty: false,
        ballots: [{ prosecutionTotal: 80, defenseTotal: 110 }],
      },
      // Round 2, Trial 1: 0-1-1 D (0, -4 => -4)
      {
        roundNumber: 2,
        isChampionship: false,
        prosecutionAllLossPenalty: false,
        defenseAllLossPenalty: false,
        ballots: [
          { prosecutionTotal: 100, defenseTotal: 100 },
          { prosecutionTotal: 96, defenseTotal: 100 },
        ],
      },
      // Round 2, Trial 2: unscored pairing yet
      {
        roundNumber: 2,
        isChampionship: false,
        prosecutionAllLossPenalty: false,
        defenseAllLossPenalty: false,
        ballots: [],
      },
      // Championship final (must be excluded)
      {
        roundNumber: 5,
        isChampionship: true,
        prosecutionAllLossPenalty: false,
        defenseAllLossPenalty: false,
        ballots: [{ prosecutionTotal: 120, defenseTotal: 90 }],
      },
    ],
  });

  // Ballots view:
  // R1: 4 ballots -> P:3, T:0, D:1, sumPd = 4+2+2-6 = +2 => avg +0.5
  // R2: 2 ballots -> P:0, T:1, D:1, sumPd = 0-4 = -4 => avg -2
  // All: 6 ballots -> P:3, T:1, D:2, sumPd = -2 => avg -0.33
  assert.equal(result.ballots.rounds.length, 2);
  assert.deepEqual(result.ballots.rounds[0], {
    roundNumber: 1,
    label: "Round 1",
    scored: 4,
    total: 4,
    prosecutionWins: 3,
    ties: 0,
    defenseWins: 1,
    averagePd: 0.5,
  });
  assert.deepEqual(result.ballots.rounds[1], {
    roundNumber: 2,
    label: "Round 2",
    scored: 2,
    total: 2,
    prosecutionWins: 0,
    ties: 1,
    defenseWins: 1,
    averagePd: -2,
  });
  assert.deepEqual(result.ballots.all, {
    roundNumber: null,
    label: "All rounds",
    scored: 6,
    total: 6,
    prosecutionWins: 3,
    ties: 1,
    defenseWins: 2,
    averagePd: -0.33,
  });

  // Trials view:
  // R1: 2/2 scored -> P:1, T:1, D:0, sumTrialPd = 6 + (-4) = +2 => avg +1
  // R2: 1/2 scored -> P:0, T:0, D:1, sumTrialPd = -4 => avg -4
  // All: 3/4 scored -> P:1, T:1, D:1, sumTrialPd = -2 => avg -0.67
  assert.deepEqual(result.trials.rounds[0], {
    roundNumber: 1,
    label: "Round 1",
    scored: 2,
    total: 2,
    prosecutionWins: 1,
    ties: 1,
    defenseWins: 0,
    averagePd: 1,
  });
  assert.deepEqual(result.trials.rounds[1], {
    roundNumber: 2,
    label: "Round 2",
    scored: 1,
    total: 2,
    prosecutionWins: 0,
    ties: 0,
    defenseWins: 1,
    averagePd: -4,
  });
  assert.deepEqual(result.trials.all, {
    roundNumber: null,
    label: "All rounds",
    scored: 3,
    total: 4,
    prosecutionWins: 1,
    ties: 1,
    defenseWins: 1,
    averagePd: -0.67,
  });
});

test("calculateCaseBalance handles empty tournaments cleanly", () => {
  const result = calculateCaseBalance({ rounds: 4, pairings: [] });
  assert.equal(result.ballots.rounds.length, 4);
  assert.equal(result.ballots.all.scored, 0);
  assert.equal(result.ballots.all.averagePd, null);
  assert.equal(result.trials.all.scored, 0);
  assert.equal(result.trials.all.total, 0);
  assert.equal(result.trials.all.averagePd, null);
});
