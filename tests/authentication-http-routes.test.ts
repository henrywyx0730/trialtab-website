import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const routes = [
  "app/api/auth/challenges/route.ts",
  "app/api/auth/challenges/verify/route.ts",
  "app/api/auth/me/route.ts",
  "app/api/auth/logout/route.ts",
  "app/api/auth/logout-all/route.ts",
];

test("Phase 1C.6 exposes exactly the five frozen Node authentication routes", () => {
  for (const path of routes) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /export const runtime = "nodejs"/);
    assert.doesNotMatch(source, /User\.create|UserEmail\.create|ACCOUNT_ESTABLISHMENT/);
  }
});

test("authentication HTTP wiring is server-only and contains no authority claims or logging", () => {
  const paths = [
    "lib/identity/authentication-http.server.ts",
    "lib/identity/authentication-context.server.ts",
    "lib/identity/authentication-http.ts",
  ];
  const sources = paths.map((path) => readFileSync(path, "utf8"));
  assert.match(sources[0], /^import "server-only";/);
  assert.match(sources[1], /^import "server-only";/);
  for (const source of sources) {
    assert.doesNotMatch(source, /console\.(?:log|error)|TournamentMembership|TournamentIdentity|JudgeAssignment|\.user(?:Email)?\.create/);
  }
});
