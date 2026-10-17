import assert from "node:assert/strict";
import test from "node:test";

import { calculateLegacyV1Standings } from "../lib/standings/legacy-v1";

const teams = [
  { id: "team-2", teamNumber: "2", name: "Two" },
  { id: "team-10", teamNumber: "10", name: "Ten" },
  { id: "team-3", teamNumber: "3", name: "Three" },
];

test("legacy standings preserve submitted scoring while excluding unsubmitted ballots", () => {
  const standings = calculateLegacyV1Standings(teams, [
    {
      prosecutionId: "team-2",
      defenseId: "team-10",
      prosecutionAllLossPenalty: true,
      defenseAllLossPenalty: false,
      ballots: [
        {
          prosecutionTotal: 10,
          defenseTotal: 5,
          submitted: false,
        },
        {
          prosecutionTotal: null,
          defenseTotal: null,
          submitted: true,
        },
      ],
    },
  ]);

  assert.deepEqual(standings, [
    {
      teamId: "team-3",
      teamNumber: "3",
      teamName: "Three",
      W: 0,
      rankingWins: 0,
      rawWins: 0,
      rawLosses: 0,
      allLossPenaltyCount: 0,
      CS: 0,
      PD: 0,
      S: 0,
      opponents: [],
    },
    {
      teamId: "team-2",
      teamNumber: "2",
      teamName: "Two",
      W: -0.5,
      rankingWins: -0.5,
      rawWins: 0.5,
      rawLosses: 0,
      allLossPenaltyCount: 1,
      CS: 0.5,
      PD: 0,
      S: -45,
      opponents: ["team-10"],
    },
    {
      teamId: "team-10",
      teamNumber: "10",
      teamName: "Ten",
      W: -0.5,
      rankingWins: -0.5,
      rawWins: 0.5,
      rawLosses: 0,
      allLossPenaltyCount: 1,
      CS: 0.5,
      PD: 0,
      S: -45,
      opponents: ["team-2"],
    },
  ]);
});

test("legacy null totals independently become zero", () => {
  const standings = calculateLegacyV1Standings(teams.slice(0, 2), [
    {
      prosecutionId: "team-2",
      defenseId: "team-10",
      prosecutionAllLossPenalty: false,
      defenseAllLossPenalty: false,
      ballots: [
        {
          prosecutionTotal: null,
          defenseTotal: 4,
          submitted: true,
        },
      ],
    },
  ]);

  const prosecution = standings.find((standing) => standing.teamId === "team-2");
  const defense = standings.find((standing) => standing.teamId === "team-10");

  assert.equal(prosecution?.rawWins, 0);
  assert.equal(prosecution?.rawLosses, 1);
  assert.equal(prosecution?.PD, -4);
  assert.equal(defense?.rawWins, 1);
  assert.equal(defense?.PD, 4);
});

test("legacy CS counts each unique opponent once", () => {
  const standings = calculateLegacyV1Standings(teams.slice(0, 2), [
    {
      prosecutionId: "team-2",
      defenseId: "team-10",
      prosecutionAllLossPenalty: false,
      defenseAllLossPenalty: false,
      ballots: [
        { prosecutionTotal: 10, defenseTotal: 5, submitted: true },
        { prosecutionTotal: 9, defenseTotal: 4, submitted: true },
      ],
    },
  ]);

  const defense = standings.find((standing) => standing.teamId === "team-10");
  assert.equal(defense?.CS, 2);
  assert.deepEqual(defense?.opponents, ["team-2"]);
});
