import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { calculateBallotResult } from "../lib/ballots/ballot-result";

test("Ballot results come from side totals with ties and unsigned margins", () => {
  assert.deepEqual(
    calculateBallotResult([
      { side: "P", value: 9 },
      { side: "P", value: 8 },
      { side: "D", value: 7 },
    ]),
    { prosecutionTotal: 17, defenseTotal: 7, winnerSide: "P", margin: 10 }
  );
  assert.deepEqual(
    calculateBallotResult([
      { side: "P", value: 6 },
      { side: "D", value: 9 },
    ]),
    { prosecutionTotal: 6, defenseTotal: 9, winnerSide: "D", margin: 3 }
  );
  assert.deepEqual(
    calculateBallotResult([
      { side: "P", value: 5 },
      { side: "D", value: 5 },
    ]),
    { prosecutionTotal: 5, defenseTotal: 5, winnerSide: null, margin: 0 }
  );
});

test("the Ballot lifecycle and reconciliation share one result implementation", () => {
  const lifecycle = readFileSync("lib/ballots/ballot-lifecycle.ts", "utf8");
  assert.match(lifecycle, /calculateBallotResult\(/u);
  const shared = readFileSync("lib/ballots/ballot-result.ts", "utf8");
  assert.doesNotMatch(shared, /^import /mu, "the shared result module stays dependency-free");
});
