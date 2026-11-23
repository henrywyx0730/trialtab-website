// Decision 7 audit: All Loss behavior of the production standings engines.
// It covers the cases the repository tests do not assert directly.
// This is an analysis harness and not part of `npm test`:
//   npx tsx --test analysis/ranking-v3/all-loss-audit.test.ts
// It imports production code read-only and changes nothing.
import assert from "node:assert/strict";
import test from "node:test";

import { calculateLegacyV1Standings } from "../../lib/standings/legacy-v1";
import { calculateOpponentAdjustedV2Standings } from "../../lib/standings/opponent-adjusted-v2";

const teams = ["A", "B", "C"].map((id, index) => ({ id, teamNumber: String(index + 1), name: id }));
const ballot = (prosecutionTotal: number, defenseTotal: number, submitted = true) => ({
  prosecutionTotal,
  defenseTotal,
  submitted,
});
const pairing = (
  prosecutionId: string,
  defenseId: string,
  ballots: ReturnType<typeof ballot>[],
  prosecutionAllLossPenalty = false,
  defenseAllLossPenalty = prosecutionAllLossPenalty
) => ({ prosecutionId, defenseId, prosecutionAllLossPenalty, defenseAllLossPenalty, ballots });
const row = (rows: ReturnType<typeof calculateOpponentAdjustedV2Standings>, id: string) =>
  rows.find((standing) => standing.teamId === id)!;

test("a flagged courtroom deducts exactly 1 Official W per team, whatever its Ballot results", () => {
  const plain = calculateOpponentAdjustedV2Standings(teams, [
    pairing("A", "B", [ballot(90, 70), ballot(88, 72)]),
    pairing("C", "A", [ballot(70, 80), ballot(75, 79)]),
  ]);
  const flagged = calculateOpponentAdjustedV2Standings(teams, [
    pairing("A", "B", [ballot(90, 70), ballot(88, 72)], true),
    pairing("C", "A", [ballot(70, 80), ballot(75, 79)]),
  ]);
  for (const id of ["A", "B", "C"]) {
    const before = row(plain, id);
    const after = row(flagged, id);
    const penalized = id !== "C";
    assert.equal(after.rawWins, before.rawWins);
    assert.equal(after.rankingWins, before.rankingWins - (penalized ? 1 : 0));
    // "All Loss affects Official W only": PD and OAP are unchanged. The flagged
    // courtroom's margins still count.
    assert.equal(after.PD, before.PD);
    assert.equal(after.OAP, before.OAP);
    assert.equal(after.S, before.S - (penalized ? 100 : 0));
  }
  // A won both Ballots in the flagged courtroom (2 Raw W there) but loses only 1 Official W.
  assert.equal(row(flagged, "A").rankingWins, 3);
});

test("penalties accumulate once per flagged pairing", () => {
  const rows = calculateOpponentAdjustedV2Standings(teams, [
    pairing("A", "B", [ballot(90, 70)], true),
    pairing("C", "A", [ballot(70, 80)], true),
  ]);
  assert.equal(row(rows, "A").allLossPenaltyCount, 2);
  assert.equal(row(rows, "A").rankingWins, 0);
  assert.equal(row(rows, "B").rankingWins, -1);
  assert.equal(row(rows, "C").rankingWins, -1);
  const legacy = calculateLegacyV1Standings(teams, [
    pairing("A", "B", [ballot(90, 70)], true),
    pairing("C", "A", [ballot(70, 80)], true),
  ]);
  assert.equal(legacy.find((standing) => standing.teamId === "A")!.rankingWins, 0);
});

test("opponent strength uses Raw W, so a penalty never changes anyone's OAP", () => {
  const plain = calculateOpponentAdjustedV2Standings(teams, [
    pairing("A", "B", [ballot(90, 70)]),
    pairing("C", "A", [ballot(80, 70)]),
  ]);
  const flagged = calculateOpponentAdjustedV2Standings(teams, [
    pairing("A", "B", [ballot(90, 70)], true),
    pairing("C", "A", [ballot(80, 70)]),
  ]);
  for (const id of ["A", "B", "C"]) assert.equal(row(flagged, id).OAP, row(plain, id).OAP);
});

test("either historical per-side flag penalizes both teams", () => {
  const rows = calculateOpponentAdjustedV2Standings(teams, [pairing("A", "B", [ballot(90, 70)], false, true)]);
  assert.equal(row(rows, "A").allLossPenaltyCount, 1);
  assert.equal(row(rows, "B").allLossPenaltyCount, 1);
});

test("unsubmitted (draft or reopened) Ballots do not prevent the penalty", () => {
  const rows = calculateOpponentAdjustedV2Standings(teams, [pairing("A", "B", [ballot(90, 70, false)], true)]);
  for (const id of ["A", "B"]) {
    assert.equal(row(rows, id).rawWins, 0);
    assert.equal(row(rows, id).rankingWins, -1);
    assert.equal(row(rows, id).OAP, 0);
  }
});
