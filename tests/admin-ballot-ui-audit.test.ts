import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("ADMIN ballot correction screens use modern CSRF and audited revision inputs", () => {
  const ballotEntry = readFileSync("app/ballots/page.tsx", "utf8");
  const ballotReview = readFileSync("app/ballot-review/page.tsx", "utf8");
  const championship = readFileSync("app/championship/page.tsx", "utf8");
  const authenticatedFetch = readFileSync(
    "lib/identity/authenticated-fetch.ts",
    "utf8"
  );

  for (const source of [ballotEntry, ballotReview, championship]) {
    assert.match(source, /authenticatedMutationFetch/);
    assert.doesNotMatch(source, /numtAccount|accessCode/);
  }

  assert.match(ballotEntry, /expectedRevisionNumber/);
  assert.match(ballotEntry, /correctionReason/);
  assert.match(championship, /expectedRevisionNumber/);
  assert.match(championship, /correctionReason/);
  assert.match(ballotReview, /method: "PUT"/);
  assert.match(ballotReview, /Reopen for Judge/);
  assert.match(ballotReview, /CONCURRENT_MODIFICATION/);

  assert.match(authenticatedFetch, /fetch\("\/api\/auth\/me"/);
  assert.match(authenticatedFetch, /x-numt-csrf/);
  assert.doesNotMatch(authenticatedFetch, /localStorage|sessionStorage/);
});
