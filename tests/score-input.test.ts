import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  COUNT_INPUT_ATTRIBUTES,
  SCORE_INPUT_ATTRIBUTES,
  acceptedScoreInput,
} from "../lib/ballots/score-input";

// Browsers step <input type="number"> on mouse-wheel/trackpad scroll, which
// silently changed Ballot scores. Every score-entry page must use the shared
// wheel-safe text input instead.
const SCORE_ENTRY_PAGES = [
  "app/judge/judge-portal.tsx",
  "app/ballots/page.tsx",
  "app/championship/page.tsx",
] as const;

test("score inputs are wheel-safe numeric text fields", () => {
  assert.equal(SCORE_INPUT_ATTRIBUTES.type, "text");
  assert.equal(SCORE_INPUT_ATTRIBUTES.inputMode, "numeric");
  assert.equal(COUNT_INPUT_ATTRIBUTES.type, "text");
  assert.equal(COUNT_INPUT_ATTRIBUTES.inputMode, "numeric");
  const pattern = new RegExp(`^(?:${SCORE_INPUT_ATTRIBUTES.pattern})$`);
  for (let score = 0; score <= 10; score += 1) assert.ok(pattern.test(String(score)));
  for (const invalid of ["", "11", "-1", "1.5", "01x", "99"]) assert.ok(!pattern.test(invalid), invalid);
});

test("score entry accepts digits only and ignores anything else", () => {
  assert.equal(acceptedScoreInput("8"), "8");
  assert.equal(acceptedScoreInput("10"), "10");
  assert.equal(acceptedScoreInput(""), "");
  assert.equal(acceptedScoreInput(" 7 "), "7");
  // Range is left to each form's 0–10 validation, exactly as before.
  assert.equal(acceptedScoreInput("11"), "11");
  for (const refused of ["e-1.5", "abc", "7a", "-1", "1.5", "+3", "123"]) {
    assert.equal(acceptedScoreInput(refused), null, refused);
  }
  assert.equal(acceptedScoreInput("1234", 4), "1234");
});

test("no score-entry page uses a wheel-sensitive number input", () => {
  for (const file of SCORE_ENTRY_PAGES) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /type=["{]*number/, `${file} must not render <input type="number">`);
    assert.match(source, /\{\.\.\.SCORE_INPUT_ATTRIBUTES\}/, `${file} must use SCORE_INPUT_ATTRIBUTES`);
    assert.doesNotMatch(source, /onWheel|addEventListener\(\s*["']wheel/, `${file} must not intercept the wheel`);
  }
});
