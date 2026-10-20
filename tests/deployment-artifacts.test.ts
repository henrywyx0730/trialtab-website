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
  assert.match(dockerfile, /LITESTREAM_VERSION=0\.5\.17/);
  assert.match(
    dockerfile,
    /litestream-\$\{LITESTREAM_VERSION\}-linux-\$\{LITESTREAM_ARCH\}\.tar\.gz/
  );
  assert.match(dockerfile, /sha256sum -c/);
  assert.match(dockerfile, /COPY litestream\.yml \/etc\/litestream\.yml/);
});

test("Docker runner reuses the image node user while preserving root startup", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");

  assert.doesNotMatch(dockerfile, /groupadd|useradd/);
  assert.match(dockerfile, /chown node:node \/data/);
  assert.match(
    dockerfile,
    /COPY --chown=node:node --from=builder \/app\/\.next\/standalone/
  );
  assert.match(
    dockerfile,
    /COPY --chown=node:node --from=production-dependencies \/app\/node_modules/
  );
  assert.doesNotMatch(dockerfile, /^USER\s+/m);
});

test("manual Linux validation builds but never publishes the deployment image", () => {
  const workflow = readFileSync(
    ".github/workflows/linux-container-validation.yml",
    "utf8"
  );

  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n\s+push:/);
  assert.match(workflow, /runs-on: ubuntu-24\.04/);
  assert.match(workflow, /--platform linux\/amd64/);
  assert.match(workflow, /--network none/);
  assert.match(workflow, /--user 1000:1000/);
  assert.match(workflow, /validate-container-artifacts\.mjs/);
  assert.doesNotMatch(
    workflow,
    /\bdocker\s+push\b|docker\/login-action|docker\/build-push-action|ghcr\.io|docker\.io/i
  );
});

test("offline container validation covers runtime and deployment artifacts", () => {
  const validator = readFileSync(
    "scripts/deployment/validate-container-artifacts.mjs",
    "utf8"
  );

  assert.match(validator, /EXPECTED_NODE_VERSION = "24\.21\.0"/);
  assert.match(validator, /EXPECTED_LITESTREAM_VERSION = "0\.5\.17"/);
  assert.match(validator, /EXPECTED_MIGRATION_COUNT = 20/);
  assert.match(validator, /server\.js/);
  assert.match(validator, /app\/generated\/prisma\/client\.ts/);
  assert.match(validator, /better-sqlite3/);
  assert.match(validator, /@prisma\/adapter-better-sqlite3/);
  assert.match(validator, /\/etc\/litestream\.yml/);
});

test("Railway staging topology is one app replica with one persistent volume", () => {
  const railway = readFileSync(".railway/railway.ts", "utf8");

  assert.match(railway, /replicas:\s*1/);
  assert.match(railway, /volumeMounts:\s*\{[\s\S]*"\/data":/);
  assert.match(railway, /healthcheck:\s*"\/api\/health\/ready"/);
  assert.match(railway, /DATABASE_URL:\s*"file:\/data\/trialtab-staging\.db"/);
  assert.doesNotMatch(railway, /preDeploy/);
  assert.doesNotMatch(railway, /replicas:\s*[2-9]/);
  assert.doesNotMatch(railway, /litestream.*service\(/i);
});

test("Railway staging declares isolated R2 replication configuration", () => {
  const railway = readFileSync(".railway/railway.ts", "utf8");
  const manifest = readFileSync("docs/deployment/staging-environment.md", "utf8");

  for (const variable of [
    "TRIALTAB_DATABASE_INITIALIZATION_MODE",
    "TRIALTAB_BACKUP_ENVIRONMENT",
    "TRIALTAB_LITESTREAM_R2_BUCKET",
    "TRIALTAB_LITESTREAM_R2_PREFIX",
    "TRIALTAB_LITESTREAM_R2_ENDPOINT",
    "TRIALTAB_LITESTREAM_R2_ACCESS_KEY_ID",
    "TRIALTAB_LITESTREAM_R2_SECRET_ACCESS_KEY",
  ]) {
    assert.ok(railway.includes(variable));
    assert.ok(manifest.includes(`\`${variable}\``));
  }
});

test("staging documentation keeps the app private behind cloudflared", () => {
  const guide = readFileSync("docs/deployment/staging.md", "utf8");

  assert.match(guide, /staging\.trialtab\.org/);
  assert.match(guide, /trialtab-staging-app\.railway\.internal:3000/);
  assert.match(guide, /no public Railway domain/i);
  assert.match(guide, /not operational/i);
});

test("staging preflight separates private browser access from signed webhooks", () => {
  const preflight = readFileSync(
    "docs/deployment/staging-preflight.md",
    "utf8"
  );

  assert.match(preflight, /trialtab-staging-app\.railway\.internal:3000/);
  assert.match(preflight, /Do not mount `\/data`/);
  assert.match(preflight, /default-deny/);
  assert.match(preflight, /\/api\/webhooks\/resend/);
  assert.match(preflight, /narrowly scoped Bypass policy/);
  assert.match(preflight, /X-TrialTab-Proxy-Secret/);
  assert.match(preflight, /Pseudo IPv4 Off/);
  assert.match(preflight, /Upstash permits normal authentication and fails closed/);
  assert.match(preflight, /replacement-path restore/);
  assert.match(preflight, /Secure `__Host-` Session cookies/);
});

test("staging declares shared Redis and authenticated Cloudflare ingress", () => {
  const railway = readFileSync(".railway/railway.ts", "utf8");
  const manifest = readFileSync(
    "docs/deployment/staging-environment.md",
    "utf8"
  );
  const guide = readFileSync("docs/deployment/staging.md", "utf8");

  for (const variable of [
    "NUMT_AUTH_REDIS_REST_URL",
    "NUMT_AUTH_REDIS_REST_TOKEN",
    "NUMT_AUTH_RATE_LIMIT_NAMESPACE",
    "NUMT_AUTH_TRUSTED_PROXY_SECRET",
  ]) {
    assert.match(railway, new RegExp(`${variable}:\\s*preserve\\(\\)`));
    assert.ok(manifest.includes(`\`${variable}\``));
  }
  assert.match(guide, /X-TrialTab-Proxy-Secret/i);
  assert.match(guide, /Request Header Transform Rule/i);
  assert.match(guide, /CF-Connecting-IP/i);
  assert.match(guide, /Worker subrequests/i);
  assert.match(guide, /private networking alone/i);
});

test("deployment disables the legacy access-code login before database access", () => {
  const route = readFileSync("app/api/login/route.ts", "utf8");
  const boundary = route.indexOf("legacyLoginDeploymentResponse");
  const bodyRead = route.indexOf("request.json()");
  const accountRead = route.indexOf("prisma.userAccount");

  assert.ok(boundary >= 0);
  assert.ok(boundary < bodyRead);
  assert.ok(boundary < accountRead);
});

test("deployment startup diagnostics do not print raw infrastructure errors", () => {
  const startup = readFileSync("scripts/deployment/start.mjs", "utf8");
  const databaseStartup = readFileSync(
    "scripts/deployment/database-startup.mjs",
    "utf8"
  );
  const supervisor = readFileSync(
    "scripts/deployment/litestream-supervisor.mjs",
    "utf8"
  );

  assert.match(startup, /TrialTab startup failed\./);
  assert.match(startup, /TrialTab server failed to start\./);
  assert.match(startup, /shuttingDown/);
  assert.doesNotMatch(startup, /console\.error\([^\n]*,\s*error/);
  assert.match(databaseStartup, /stdio:\s*\["ignore", "pipe", "pipe"\]/);
  assert.doesNotMatch(databaseStartup, /stdio:\s*"inherit"/);
  assert.match(supervisor, /unlinkSync\(configuration\.healthPath\)/);
});
