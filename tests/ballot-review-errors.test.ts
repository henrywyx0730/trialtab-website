import assert from "node:assert/strict";
import test from "node:test";

import {
  ballotReviewCanDelete,
  ballotReviewErrorMessage,
  ballotReviewLifecycleLabel,
  ballotReviewSourceLabel,
} from "../lib/ballots/ballot-review-errors";

test("Ballot Review presents authoritative source and lifecycle states", () => {
  assert.equal(ballotReviewSourceLabel("JUDGE_ONLINE"), "Online");
  assert.equal(ballotReviewSourceLabel("ADMIN_PAPER"), "Paper");
  assert.equal(
    ballotReviewSourceLabel("HISTORICAL_UNATTRIBUTED"),
    "Historical"
  );
  assert.equal(
    ballotReviewLifecycleLabel({
      lifecycleStatus: "SUBMITTED",
      submitted: true,
    }),
    "Submitted · counted"
  );
  assert.equal(
    ballotReviewLifecycleLabel({ lifecycleStatus: "DRAFT", submitted: false }),
    "Draft · not counted"
  );
  assert.equal(
    ballotReviewLifecycleLabel({
      lifecycleStatus: "REOPENED",
      submitted: false,
    }),
    "Reopened · not counted"
  );
  assert.equal(
    ballotReviewLifecycleLabel({
      lifecycleStatus: "SUBMITTED",
      submitted: false,
    }),
    "Review required"
  );
});

test("Ballot Review permits deletion only before committed history", () => {
  assert.equal(
    ballotReviewCanDelete({
      lifecycleStatus: "DRAFT",
      submitted: false,
      revisionNumber: 0,
    }),
    true
  );
  for (const ballot of [
    { lifecycleStatus: "DRAFT" as const, submitted: false, revisionNumber: 1 },
    {
      lifecycleStatus: "SUBMITTED" as const,
      submitted: true,
      revisionNumber: 1,
    },
    {
      lifecycleStatus: "REOPENED" as const,
      submitted: false,
      revisionNumber: 2,
    },
  ]) {
    assert.equal(ballotReviewCanDelete(ballot), false);
  }
});

test("Ballot Review translates lifecycle conflicts into operation-specific guidance", () => {
  assert.equal(
    ballotReviewErrorMessage("INVALID_TRANSITION", "REOPEN"),
    "This Ballot cannot be reopened in its current state. It may already be reopened or no longer have an active assigned Judge. Reload Ballot Review before deciding what to do next."
  );
  assert.equal(
    ballotReviewErrorMessage("INVALID_TRANSITION", "DELETE"),
    "This Ballot cannot be deleted because its lifecycle or permanent audit history requires it to be preserved."
  );
  assert.equal(
    ballotReviewErrorMessage("CONCURRENT_MODIFICATION", "REOPEN"),
    "This Ballot changed after the list loaded. Reload before trying again."
  );
  assert.equal(
    ballotReviewErrorMessage("COMMITTED_HISTORY", "DELETE"),
    "This Ballot has committed scoring or audit history and cannot be deleted through TrialTab. Do not retry deletion or enter replacement scoring without completing the documented reconciliation procedure."
  );
  assert.equal(
    ballotReviewErrorMessage("AUTHENTICATION_REQUIRED", "REOPEN", 401),
    "Your Session expired. Sign in again before changing this Ballot."
  );
  assert.equal(
    ballotReviewErrorMessage("FORBIDDEN", "REOPEN", 403),
    "Your account is no longer authorized to change this Ballot."
  );
  assert.equal(
    ballotReviewErrorMessage("REQUEST_REJECTED", "REOPEN", 403),
    "TrialTab rejected this request's security verification. Refresh the page before trying again."
  );
  assert.equal(
    ballotReviewErrorMessage("BALLOT_NOT_FOUND", "REOPEN", 404),
    "This Ballot is no longer available. Reload Ballot Review."
  );
  assert.equal(
    ballotReviewErrorMessage("MUTATION_CONFLICT", "DELETE", 409),
    "This Ballot changed during the operation. Reload Ballot Review before deciding what to do next."
  );
  assert.equal(
    ballotReviewErrorMessage("database password leaked", "REOPEN"),
    "TrialTab could not reopen this Ballot. Try again."
  );
});

test("Ballot Review list loads report failures instead of rendering error bodies", async () => {
  const { loadBallotReviewList } = await import("../lib/ballots/ballot-review-errors");
  const respond = (status: number, body: unknown) => async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  assert.deepEqual(await loadBallotReviewList("/api/ballots", respond(200, [{ id: "b" }])), {
    kind: "OK",
    items: [{ id: "b" }],
  });

  const expired = await loadBallotReviewList("/api/ballots", respond(401, { error: "AUTHENTICATION_REQUIRED" }));
  assert.equal(expired.kind, "ERROR");
  assert.match(expired.kind === "ERROR" ? expired.message : "", /Sign in again/);

  const forbidden = await loadBallotReviewList("/api/ballots", respond(403, { error: "FORBIDDEN" }));
  assert.match(forbidden.kind === "ERROR" ? forbidden.message : "", /no longer authorized/);

  for (const failing of [
    respond(500, { error: "INTERNAL" }),
    respond(200, { error: "unexpected object" }),
    async () => new Response("<html>", { status: 200 }),
    async () => { throw new TypeError("Failed to fetch"); },
  ]) {
    const result = await loadBallotReviewList("/api/ballots", failing);
    assert.equal(result.kind, "ERROR");
    assert.match(result.kind === "ERROR" ? result.message : "", /could not load/);
  }
});

test("Ballot Review page guards every list load and every mutation request", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("app/ballot-review/page.tsx", "utf8");
  // No raw res.json() of a list response reaches React state.
  assert.doesNotMatch(page, /await (pairingsRes|ballotsRes|res)\.json\(\);\n/);
  assert.match(page, /loadBallotReviewList\(\s*"\/api\/tournaments"/);
  assert.match(page, /loadBallotReviewList\(\s*`\/api\/pairings\?tournamentId=/);
  assert.match(page, /loadBallotReviewList\(\s*`\/api\/ballots\?tournamentId=/);
  // The empty state is not claimed when the list failed to load.
  assert.match(page, /filteredBallots\.length === 0 && listNotice\?\.kind !== "ERROR"/);
  // A network failure during delete or reopen is reported, not thrown away.
  assert.equal((page.match(/ballotReviewUnconfirmedMessage\("(DELETE|REOPEN)"\)/g) ?? []).length, 2);
});
