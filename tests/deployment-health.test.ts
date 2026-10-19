import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createReadinessHandler,
  handleLivenessRequest,
} from "../lib/deployment/health";

test("liveness is generic and non-cacheable", async () => {
  const response = handleLivenessRequest();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true });
});

test("readiness reflects database availability without disclosing details", async () => {
  const ready = createReadinessHandler(async () => undefined);
  const unavailable = createReadinessHandler(async () => {
    throw new Error("database path and credential details");
  });

  const success = await ready();
  const failure = await unavailable();

  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { ok: true });
  assert.equal(failure.status, 503);
  const failureBody = await failure.text();
  assert.deepEqual(JSON.parse(failureBody), { ok: false });
  assert.equal(failure.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(failureBody, /database|credential|path/i);
});

test("health Route Handlers use the Node runtime and bounded handlers", () => {
  const liveRoute = readFileSync("app/api/health/live/route.ts", "utf8");
  const readyRoute = readFileSync("app/api/health/ready/route.ts", "utf8");

  assert.match(liveRoute, /export const runtime = "nodejs"/);
  assert.match(readyRoute, /export const runtime = "nodejs"/);
  assert.doesNotMatch(`${liveRoute}\n${readyRoute}`, /DATABASE_URL|error\.message/);
});
