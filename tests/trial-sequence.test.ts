import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildScoreFields } from "../lib/ballots/judge-ballot-portal";
import { trialSequenceSections } from "../lib/ballots/trial-sequence";

// The Judge Ballot is laid out in trial order. The layout must place every
// existing score field exactly once and never move a score to the other team.

for (const format of ["4v4", "6v6"] as const) {
  test(`${format}: sections follow the trial sequence`, () => {
    assert.deepEqual(
      trialSequenceSections(format).map(({ id, title }) => [id, title]),
      [
        ["P:opening", "Opening Statement"],
        ["D:opening", "Opening Statement"],
        ["P:case_in_chief", "Case-in-Chief"],
        ["D:case_in_chief", "Case-in-Chief"],
        ["P:closing", "Closing Argument"],
        ["D:closing", "Closing Argument"],
      ]
    );
  });

  test(`${format}: every score field appears exactly once, with its scoring side unchanged`, () => {
    const fields = buildScoreFields(format);
    const placed = trialSequenceSections(format).flatMap((section) => [
      ...section.keys,
      ...section.witnesses.flatMap((witness) => witness.keys),
    ]);
    assert.equal(new Set(placed).size, placed.length, "no field is shown twice");
    assert.deepEqual([...placed].sort(), fields.map((field) => field.key).sort());
  });
}

test("witness groups list Directing Attorney, Witness on Direct, Crossing Attorney, Witness on Cross; the Crossing Attorney scores for the opposing team", () => {
  const fields = new Map(buildScoreFields("4v4").map((field) => [field.key, field]));
  const sections = trialSequenceSections("4v4");
  for (const section of sections.filter(({ phase }) => phase === "case_in_chief")) {
    assert.deepEqual(section.keys, []);
    assert.deepEqual(section.witnesses.map(({ slot }) => slot), [1, 2]);
    const opposing = section.side === "P" ? "D" : "P";
    for (const witness of section.witnesses) {
      const shown = witness.keys.map((key) => fields.get(key)!);
      assert.deepEqual(
        shown.map(({ label }) => label),
        ["Directing Attorney", "Witness on Direct", "Crossing Attorney", "Witness on Cross"]
      );
      assert.deepEqual(
        shown.map(({ side }) => side),
        [section.side, section.side, opposing, section.side]
      );
      assert.ok(shown.every(({ slot }) => slot === witness.slot));
    }
  }
  assert.deepEqual(sections[2].witnesses[0].keys, [
    "P:direct_exam:1",
    "P:witness_direct:1",
    "D:cross_exam:1",
    "P:witness_cross:1",
  ]);
  assert.deepEqual(sections[3].witnesses[1].keys, [
    "D:direct_exam:2",
    "D:witness_direct:2",
    "P:cross_exam:2",
    "D:witness_cross:2",
  ]);
});

test("opening and closing sections hold only their own side's field", () => {
  for (const section of trialSequenceSections("6v6")) {
    if (section.phase === "case_in_chief") continue;
    assert.deepEqual(section.keys, [`${section.side}:${section.phase}:none`]);
    assert.deepEqual(section.witnesses, []);
  }
});

test("the Judge Ballot renders the trial sequence instead of side-by-side team columns", () => {
  const source = readFileSync("app/judge/judge-portal.tsx", "utf8");
  assert.match(source, /trialSequenceSections\(props\.format\)/);
  assert.doesNotMatch(source, /TeamScoreSheet/);
  assert.doesNotMatch(source, /data-score-sheet/);
  // General Comments come after the trial sections and Individual Awards.
  const sheet = source.indexOf("<TrialSequenceScoreSheet");
  const awards = source.indexOf("<AwardSection");
  const general = source.indexOf('data-trial-section="general-comments"');
  assert.ok(sheet > 0 && sheet < awards && awards < general);
});
