import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

import nextConfig from "../next.config";
import { legacyLoginDeploymentResponse } from "../lib/identity/legacy-login-deployment";

type Access =
  | "PUBLIC"
  | "AUTHENTICATED"
  | "ADMIN"
  | "JUDGE"
  | "PARTICIPANT"
  | "WEBHOOK"
  | "HEALTH_ONLY";

const apiInventory: Record<string, Readonly<Record<string, readonly Access[]>>> = {
  "activate/accept": { POST: ["PUBLIC"] },
  "activate/account-establishment/challenges": { POST: ["PUBLIC"] },
  "activate/account-establishment/complete": { POST: ["PUBLIC"] },
  "activate/claim": { POST: ["AUTHENTICATED"] },
  "activate/preview": { POST: ["PUBLIC"] },
  "auth/admin-bootstrap/challenges": { POST: ["PUBLIC"] },
  "auth/admin-bootstrap/complete": { POST: ["PUBLIC"] },
  "auth/challenges": { POST: ["PUBLIC"] },
  "auth/challenges/verify": { POST: ["PUBLIC"] },
  "auth/logout": { POST: ["AUTHENTICATED"] },
  "auth/logout-all": { POST: ["AUTHENTICATED"] },
  "auth/me": { GET: ["AUTHENTICATED"] },
  "auth/password": { GET: ["AUTHENTICATED"], POST: ["AUTHENTICATED"] },
  "auth/password/sign-in": { POST: ["PUBLIC"] },
  awards: { GET: ["ADMIN"] },
  ballots: {
    GET: ["ADMIN"],
    POST: ["ADMIN"],
    PATCH: ["ADMIN"],
    PUT: ["ADMIN"],
    DELETE: ["ADMIN"],
  },
  // Comments-only source for participant-facing Judge feedback PDFs.
  "ballots/feedback": { GET: ["ADMIN"] },
  championship: {
    GET: ["ADMIN"],
    POST: ["ADMIN"],
    PUT: ["ADMIN"],
    DELETE: ["ADMIN"],
  },
  "dev/reset-simulation": { DELETE: ["PUBLIC"] },
  "export/ballots": { GET: ["ADMIN"] },
  // Batch round feedback: review summary (GET) and score-free ZIP (POST).
  "feedback/round": { GET: ["ADMIN"], POST: ["ADMIN"] },
  "export/standings": { GET: ["ADMIN"] },
  "health/live": { GET: ["HEALTH_ONLY"] },
  "health/ready": { GET: ["HEALTH_ONLY"] },
  "judge-assignments": {
    GET: ["ADMIN"],
    POST: ["ADMIN"],
    PATCH: ["ADMIN"],
    DELETE: ["ADMIN"],
  },
  judges: { GET: ["ADMIN"], POST: ["ADMIN"], PATCH: ["ADMIN"] },
  "judge/ballots": { GET: ["JUDGE"], POST: ["JUDGE"], PATCH: ["JUDGE"] },
  "judge/pairings": { GET: ["JUDGE"] },
  "judge/preferences": { GET: ["JUDGE"], PUT: ["JUDGE"] },
  login: { POST: ["PUBLIC"] },
  pairings: {
    GET: ["ADMIN", "PARTICIPANT"],
    POST: ["ADMIN"],
    PATCH: ["ADMIN"],
    DELETE: ["ADMIN"],
  },
  "reconciliation/snapshot": { POST: ["ADMIN"] },
  "register/[slug]": { GET: ["PUBLIC"], POST: ["PUBLIC"] },
  registrations: { GET: ["ADMIN"], POST: ["ADMIN"], PATCH: ["ADMIN"] },
  "registrations/sync": { POST: ["ADMIN"] },
  rosters: { GET: ["ADMIN", "PARTICIPANT"], POST: ["ADMIN", "PARTICIPANT"], PATCH: ["ADMIN", "JUDGE"] },
  standings: { GET: ["ADMIN"] },
  "team-members": {
    GET: ["ADMIN", "PARTICIPANT"],
    POST: ["ADMIN"],
    PATCH: ["ADMIN"],
    DELETE: ["ADMIN"],
  },
  "team-roster": { GET: ["ADMIN"] },
  "team-roster/import": { POST: ["ADMIN"] },
  teams: {
    GET: ["ADMIN", "PARTICIPANT"],
    POST: ["ADMIN"],
    PATCH: ["ADMIN"],
  },
  "teams/access": {
    GET: ["ADMIN"],
    POST: ["ADMIN"],
    DELETE: ["ADMIN"],
  },
  tournaments: { GET: ["AUTHENTICATED"], POST: ["AUTHENTICATED"], PATCH: ["ADMIN"] },
  "tournaments/admins": { GET: ["ADMIN"], POST: ["ADMIN"], DELETE: ["ADMIN"] },
  "webhooks/resend": { POST: ["WEBHOOK"] },
};

function routeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.name === "route.ts" ? [path] : [];
  });
}

test("every production API route and method has an explicit access classification", () => {
  const actualRoutes = routeFiles("app/api")
    .map((path) => relative("app/api", path).replace(/\/route\.ts$/, ""))
    .sort();
  assert.deepEqual(actualRoutes, Object.keys(apiInventory).sort());

  for (const [route, methods] of Object.entries(apiInventory)) {
    const source = readFileSync(join("app/api", route, "route.ts"), "utf8");
    const actualMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"]
      .filter((method) =>
        new RegExp(`export (?:(?:async )?function|const) ${method}\\b`).test(source)
      )
      .sort();
    assert.deepEqual(actualMethods, Object.keys(methods).sort(), route);
  }
});

test("production and deployment runtimes disable legacy login before Prisma can load", async () => {
  for (const environment of [
    { NODE_ENV: "production" },
    { NODE_ENV: "production", TRIALTAB_DEPLOYMENT_RUNTIME: "0" },
    { NODE_ENV: "development", TRIALTAB_DEPLOYMENT_RUNTIME: "1" },
  ]) {
    const response = legacyLoginDeploymentResponse(environment);
    assert.ok(response);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  }
  assert.equal(
    legacyLoginDeploymentResponse({ NODE_ENV: "development" }),
    null
  );

  const route = readFileSync("app/api/login/route.ts", "utf8");
  assert.doesNotMatch(route, /^import .*lib\/prisma/m);
  assert.ok(
    route.indexOf("legacyLoginDeploymentResponse") <
      route.indexOf('import("@/lib/prisma.server")')
  );
  assert.doesNotMatch(route, /console\.(?:log|error|warn)/);
});

test("the production legacy login route ignores request content before returning 404", async () => {
  const environment = process.env as Record<string, string | undefined>;
  const previousNodeEnvironment = environment.NODE_ENV;
  const previousDeploymentRuntime = environment.TRIALTAB_DEPLOYMENT_RUNTIME;
  environment.NODE_ENV = "production";
  environment.TRIALTAB_DEPLOYMENT_RUNTIME = "0";
  try {
    const { POST } = await import("../app/api/login/route");
    const response = await POST(
      new Request("https://staging.trialtab.org/api/login", {
        method: "POST",
        headers: {
          authorization: "Bearer ignored",
          "content-type": "application/json",
          origin: "https://attacker.example",
        },
        body: "{not valid json",
      })
    );
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  } finally {
    if (previousNodeEnvironment === undefined) delete environment.NODE_ENV;
    else environment.NODE_ENV = previousNodeEnvironment;
    if (previousDeploymentRuntime === undefined) {
      delete environment.TRIALTAB_DEPLOYMENT_RUNTIME;
    } else {
      environment.TRIALTAB_DEPLOYMENT_RUNTIME = previousDeploymentRuntime;
    }
  }
});

test("Next.js applies baseline security headers and no-store caching to APIs", async () => {
  assert.equal(nextConfig.poweredByHeader, false);
  assert.equal(typeof nextConfig.headers, "function");
  const rules = await nextConfig.headers!();
  const global = rules.find((rule) => rule.source === "/:path*");
  const api = rules.find((rule) => rule.source === "/api/:path*");
  assert.ok(global);
  assert.ok(api);

  const globalHeaders = new Map(
    global.headers.map(({ key, value }) => [key.toLowerCase(), value])
  );
  assert.equal(globalHeaders.get("x-content-type-options"), "nosniff");
  assert.equal(globalHeaders.get("x-frame-options"), "DENY");
  assert.equal(
    globalHeaders.get("referrer-policy"),
    "strict-origin-when-cross-origin"
  );
  assert.match(globalHeaders.get("permissions-policy") ?? "", /camera=\(\)/);
  assert.equal(globalHeaders.has("content-security-policy"), false);
  assert.equal(globalHeaders.has("strict-transport-security"), false);

  const apiHeaders = new Map(
    api.headers.map(({ key, value }) => [key.toLowerCase(), value])
  );
  assert.equal(apiHeaders.get("cache-control"), "private, no-store");
  assert.equal(apiHeaders.has("access-control-allow-origin"), false);
});
