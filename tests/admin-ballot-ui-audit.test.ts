import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("ADMIN ballot correction screens use modern CSRF and audited revision inputs", () => {
  const ballotEntry = readFileSync("app/ballots/page.tsx", "utf8");
  const ballotEntryClient = readFileSync(
    "lib/authorization/admin-ballot-entry-client.ts",
    "utf8"
  );
  const ballotReview = readFileSync("app/ballot-review/page.tsx", "utf8");
  const ballotReviewErrors = readFileSync(
    "lib/ballots/ballot-review-errors.ts",
    "utf8"
  );
  const championship = readFileSync("app/championship/page.tsx", "utf8");
  const authenticatedFetch = readFileSync(
    "lib/identity/authenticated-fetch.ts",
    "utf8"
  );

  for (const source of [ballotEntryClient, ballotReview, championship]) {
    assert.match(source, /authenticatedMutationFetch/);
    assert.doesNotMatch(source, /numtAccount|accessCode/);
  }

  assert.match(ballotEntry, /TournamentOperationsShell/);
  assert.match(ballotEntry, /loadAdminDashboard/);
  assert.match(ballotEntry, /Choose a pairing to begin/);
  assert.match(ballotEntry, /submissionInFlight/);
  assert.match(ballotEntry, /beforeunload/);
  assert.match(ballotEntry, /onBeforeSignOut/);
  assert.match(ballotEntry, /Discard them and sign out/);
  assert.match(ballotEntry, /Submit committed paper Ballot/);
  assert.match(ballotEntry, /cannot currently\s+be removed/);
  assert.match(ballotEntry, /second person independently checked/);
  assert.match(ballotEntry, /Judge metadata/);
  assert.match(ballotEntry, /data-score-comment-key/);
  assert.match(ballotEntry, /comment: field\.comment\.trim\(\) \|\| null/);
  assert.match(
    ballotEntry,
    /aria-label=\{`\$\{sideName\(field\.side\)\}/
  );
  assert.doesNotMatch(ballotEntry, /numtAccount|accessCode|\/api\/login/);
  assert.doesNotMatch(
    ballotEntry,
    /<h[1-6][^>]*className="[^"]*(?:uppercase|tracking-\[)/i
  );

  assert.match(ballotEntry, /expectedRevisionNumber/);
  assert.match(ballotEntry, /correctionReason/);
  assert.match(championship, /expectedRevisionNumber/);
  assert.match(championship, /correctionReason/);
  assert.match(ballotReview, /method: "PUT"/);
  assert.match(ballotReview, /Reopen for Judge/);
  assert.match(ballotReviewErrors, /CONCURRENT_MODIFICATION/);
  assert.match(ballotReviewErrors, /COMMITTED_HISTORY/);
  assert.match(ballotReviewErrors, /AUTHENTICATION_REQUIRED/);
  assert.match(ballotReviewErrors, /REQUEST_REJECTED/);
  assert.match(ballotReview, /tournamentId/);
  assert.match(ballotReview, /ballotReviewSourceLabel/);
  assert.match(ballotReview, /ballotReviewLifecycleLabel/);
  assert.match(ballotReview, /Filter Ballots by round/);
  assert.match(ballotReview, /Filter Ballots by pairing/);
  assert.match(ballotReview, /role=\{notice\.kind === "ERROR" \? "alert" : "status"\}/);
  assert.match(ballotReviewErrors, /cannot be reopened in its current state/);
  assert.match(ballotReviewErrors, /permanent audit history/);
  assert.doesNotMatch(ballotReview, /data\.error \|\|/);

  assert.match(authenticatedFetch, /fetch\("\/api\/auth\/me"/);
  assert.match(authenticatedFetch, /x-numt-csrf/);
  assert.doesNotMatch(authenticatedFetch, /localStorage|sessionStorage/);
});
