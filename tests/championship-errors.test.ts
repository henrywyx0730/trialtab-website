import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { championshipErrorMessage } from "../lib/ballots/championship-errors";

const codes = [
  "CHAMPIONSHIP_CONFLICT",
  "MUTATION_CONFLICT",
  "CONCURRENT_MODIFICATION",
  "COMMITTED_HISTORY",
  "DUPLICATE_JUDGE_BALLOT",
  "INVALID_SCORING",
  "REASON_REQUIRED",
  "INVALID_REQUEST",
  "AUTHENTICATION_REQUIRED",
  "FORBIDDEN",
  "RESOURCE_NOT_FOUND",
  "SERVICE_UNAVAILABLE",
  "SOMETHING_NEW",
  undefined,
];

test("championship errors are plain language and never raw codes", () => {
  for (const operation of ["LOAD", "SAVE_FINALISTS", "SAVE_BALLOT"] as const) {
    for (const code of codes) {
      const message = championshipErrorMessage(code, operation);
      assert.ok(message.length > 0);
      assert.doesNotMatch(message, /\b[A-Z]{2,}_[A-Z_]+\b/, `${operation} ${code}`);
    }
  }
  assert.match(
    championshipErrorMessage("CHAMPIONSHIP_CONFLICT", "LOAD"),
    /more than one championship pairing/
  );
  assert.match(
    championshipErrorMessage("MUTATION_CONFLICT", "SAVE_FINALISTS"),
    /finalists cannot change after championship ballots are saved/
  );
  assert.match(
    championshipErrorMessage("CONCURRENT_MODIFICATION", "SAVE_BALLOT"),
    /changed after it loaded/
  );
  assert.match(
    championshipErrorMessage(undefined, "SAVE_BALLOT", 401),
    /Sign in again/
  );
});

test("saved championship ballots offer correction, not deletion", () => {
  const source = readFileSync("app/championship/page.tsx", "utf8");
  assert.doesNotMatch(source, /Delete Saved Ballot/);
  assert.doesNotMatch(source, /method: "DELETE"/);
  assert.match(source, /Clear Unsaved Ballot/);
  assert.match(source, /Saved ballots are kept for audit/);
  assert.match(source, /championshipErrorMessage/);
  assert.doesNotMatch(source, /setMessage\(\s*data\.error \|\|/);
});

test("a repeated or unconfirmed championship ballot save points to the saved ballots", () => {
  assert.match(
    championshipErrorMessage("DUPLICATE_JUDGE_BALLOT", "SAVE_BALLOT"),
    /already has a saved ballot from this Judge/
  );
  assert.match(
    championshipErrorMessage(undefined, "SAVE_BALLOT"),
    /could not confirm/
  );
});

test("the championship save button cannot send a ballot twice", () => {
  const source = readFileSync("app/championship/page.tsx", "utf8");
  assert.match(source, /savingBallotIndex/);
  assert.match(source, /disabled=\{savingBallotIndex !== null\}/);
});
