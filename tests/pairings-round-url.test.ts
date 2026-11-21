import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  parseRoundParameter,
  withRoundParameter,
} from "../lib/pairings/round-url";

test("a valid round parameter selects that round, including rounds without pairings", () => {
  assert.equal(parseRoundParameter("1", 4), 1);
  assert.equal(parseRoundParameter("2", 4), 2);
  assert.equal(parseRoundParameter("3", 4), 3);
  assert.equal(parseRoundParameter("4", 4), 4);
});

test("missing, malformed, negative, zero, and out-of-range rounds are rejected", () => {
  for (const value of [null, undefined, "", "0", "-1", "2.5", "02", " 2", "2abc", "abc", "5", "99999999999999999999"]) {
    assert.equal(parseRoundParameter(value, 4), null, String(value));
  }
  assert.equal(parseRoundParameter("1", 0), null);
});

test("changing the round preserves every other query parameter and the hash", () => {
  const location = { pathname: "/pairings", search: "?tournamentId=t-1&view=compact", hash: "#list" };
  assert.equal(withRoundParameter(location, 2), "/pairings?tournamentId=t-1&view=compact&round=2#list");
  assert.equal(
    withRoundParameter({ ...location, search: "?round=3&tournamentId=t-1" }, 1),
    "/pairings?round=1&tournamentId=t-1#list"
  );
  assert.equal(withRoundParameter({ ...location, search: "?tournamentId=t-1&round=9" }, null), "/pairings?tournamentId=t-1#list");
  assert.equal(withRoundParameter({ pathname: "/pairings", search: "?round=2", hash: "" }, null), "/pairings");
});

test("the Pairings page restores the URL round on load and history, and writes it on selection", () => {
  const source = readFileSync("app/pairings/page.tsx", "utf8");
  assert.match(source, /parseRoundParameter\(requestedRound, selected\.rounds\)/);
  assert.match(source, /window\.history\.pushState\(window\.history\.state, "", withRoundParameter\(window\.location, round\)\)/);
  assert.match(source, /window\.addEventListener\("popstate", restore\)/);
  // No automatic jump to the latest or "current" round.
  assert.doesNotMatch(source, /Math\.max\(.*roundNumber/);
});
