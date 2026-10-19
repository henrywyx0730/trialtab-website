import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Docker image pins Node 24 and runs migrations only at container startup", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");

  assert.match(dockerfile, /FROM node:24\.21\.0-bookworm-slim AS base/);
  assert.match(dockerfile, /npm ci/);
  assert.match(dockerfile, /npm run build -- --webpack/);
  assert.match(dockerfile, /ENTRYPOINT \["node", "scripts\/deployment\/start\.mjs"\]/);
  assert.doesNotMatch(dockerfile, /RUN .*prisma migrate/);
});

test("Railway staging topology is one app replica with one persistent volume", () => {
  const railway = readFileSync(".railway/railway.ts", "utf8");

  assert.match(railway, /replicas:\s*1/);
  assert.match(railway, /volumeMounts:\s*\{[\s\S]*"\/data":/);
  assert.match(railway, /healthcheck:\s*"\/api\/health\/ready"/);
  assert.match(railway, /DATABASE_URL:\s*"file:\/data\/trialtab-staging\.db"/);
  assert.doesNotMatch(railway, /preDeploy/);
  assert.doesNotMatch(railway, /replicas:\s*[2-9]/);
});

test("staging documentation keeps the app private behind cloudflared", () => {
  const guide = readFileSync("docs/deployment/staging.md", "utf8");

  assert.match(guide, /staging\.trialtab\.org/);
  assert.match(guide, /trialtab-staging-app\.railway\.internal:3000/);
  assert.match(guide, /no public Railway domain/i);
  assert.match(guide, /not operational/i);
});
