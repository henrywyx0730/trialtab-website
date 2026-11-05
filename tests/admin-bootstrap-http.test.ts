import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import {
  createAdminBootstrapCompletionService,
  createAdminBootstrapGrantService,
} from "../lib/identity/admin-bootstrap-lifecycle";
import { ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS } from "../lib/identity/admin-bootstrap";
import { createAdminBootstrapHttpHandlers } from "../lib/identity/admin-bootstrap-http";
import { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import {
  AUTHENTICATION_OTP_LIFETIME_MS,
  parseAuthenticationOtpKeyring,
} from "../lib/identity/authentication-challenge";
import { createAuthenticationEmailDeliveryService } from "../lib/identity/authentication-email-delivery";
import type { AuthenticationEmailMessage } from "../lib/identity/authentication-email";
import type { AuthenticationRateLimitResult } from "../lib/identity/authentication-rate-limit";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import {
  createSessionInTransaction,
  createSessionLifecycleService,
  revokeSessionInTransaction,
} from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import { createFirstTournamentProvisioningService } from "../lib/tournaments/first-tournament-provisioning";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";

const now = new Date("2030-01-02T03:04:05.000Z");
const origin = "https://numt.example";
const configuration = parseSessionSecurityConfiguration({
  applicationOrigin: origin,
  environment: "production",
});
const otpKeys = parseAuthenticationOtpKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 61).toString("base64")}`,
});
const csrfKeys = parseCsrfKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 62).toString("base64")}`,
});

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
) {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

function selectorFromResponse(body: Record<string, unknown>) {
  assert.deepEqual(Object.keys(body).sort(), ["ok", "selector"]);
  assert.equal(body.ok, true);
  assert.match(String(body.selector), /^[A-Za-z0-9_-]{22}$/);
  return body.selector as string;
}

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-admin-bootstrap-http-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  const tournament = await createFirstTournamentProvisioningService({
    database,
    backend: "sqlite",
  }).create({
    name: "Tournament 1",
    rounds: 4,
    format: "4v4",
    rankingFormulaVersion: "opponent_adjusted_v2",
  });
  const grants = createAdminBootstrapGrantService({ database });
  const challenges = createAuthenticationChallengeLifecycleService({
    database,
    getKeyring: () => otpKeys,
  });
  const messages: AuthenticationEmailMessage[] = [];
  const emailDelivery = createAuthenticationEmailDeliveryService({
    database,
    challenges,
    getSender: () => ({
      async sendOtp(message) {
        messages.push(message);
        return {
          kind: "ACCEPTED" as const,
          providerName: "fake",
          providerMessageId: "message-1",
        };
      },
    }),
  });
  const sessions = createSessionLifecycleService({ database });
  const cookieWrites: { token: string; sessionId: string }[] = [];
  const requestSessions = createSessionRequestService({
    lifecycleService: sessions,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeys,
    async renewCookie(token, session) {
      cookieWrites.push({ token, sessionId: session.id });
    },
  });
  const completion = createAdminBootstrapCompletionService({
    database,
    challenges,
    createSessionInTransaction,
    revokeSessionInTransaction,
  });
  const deferred: (() => Promise<void>)[] = [];
  const rateKeys: string[][] = [];
  let rateResult: AuthenticationRateLimitResult = { kind: "ALLOWED" };
  let currentNow = now;
  const dependencies = {
    grants,
    completion,
    emailDelivery,
    sessions,
    sessionRequests: requestSessions,
    limiter: {
      async check(input: { keys: readonly string[] }) {
        rateKeys.push([...input.keys]);
        return rateResult;
      },
    },
    trustedNetworkKey: () => "trusted-network",
    getConfiguration: () => configuration,
    defer(task: () => Promise<void>) {
      deferred.push(task);
    },
    async setSessionCookie(token: string, session: { id: string }) {
      cookieWrites.push({ token, sessionId: session.id });
    },
    createCsrfToken(sessionId: string) {
      return createSessionCsrfToken(sessionId, csrfKeys);
    },
    now: () => currentNow,
  };
  const handlers = createAdminBootstrapHttpHandlers(dependencies);

  return {
    temporary,
    database,
    grants,
    challenges,
    sessions,
    handlers,
    dependencies,
    deferred,
    messages,
    cookieWrites,
    rateKeys,
    tournamentId: tournament.id,
    setRate(value: AuthenticationRateLimitResult) {
      rateResult = value;
    },
    setNow(value: Date) {
      currentNow = value;
    },
    async cleanup() {
      await database.$disconnect();
      temporary.cleanup();
    },
  };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const fixture = await makeFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function createGrant(fixture: Fixture, email = "admin@example.test") {
  return fixture.grants.create({
    tournamentId: fixture.tournamentId,
    email,
    now,
  });
}

async function requestBootstrapOtp(fixture: Fixture, grant: string) {
  const response = await fixture.handlers.requestChallenge(
    post("/api/auth/admin-bootstrap/challenges", { grant })
  );
  assert.equal(response.status, 202);
  const selector = selectorFromResponse(await json(response));
  const deferred = fixture.deferred.shift();
  assert.ok(deferred);
  await deferred();
  const message = fixture.messages.at(-1);
  assert.ok(message);
  const otp = message.text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)?.[0];
  assert.ok(otp);
  const challenge = await fixture.database.authenticationChallenge.findFirstOrThrow({
    where: { purpose: "ADMIN_BOOTSTRAP", status: "ACTIVE" },
  });
  assert.equal(selector, challenge.selector);
  return { message, otp, selector, challenge };
}

test("bootstrap challenge request is grant-gated, generic, deferred, and email-immutable", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture, "Bound.Admin@Example.test");
    const valid = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
    );
    const invalid = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", {
        grant: Buffer.alloc(32, 99).toString("base64url"),
      })
    );
    assert.equal(valid.status, 202);
    assert.equal(invalid.status, 202);
    assert.equal(valid.headers.get("cache-control"), "private, no-store");
    assert.equal(invalid.headers.get("cache-control"), "private, no-store");
    const validBody = await json(valid);
    const invalidBody = await json(invalid);
    const realSelector = selectorFromResponse(validBody);
    const decoySelector = selectorFromResponse(invalidBody);
    assert.equal(
      JSON.stringify(validBody).length,
      JSON.stringify(invalidBody).length
    );
    assert.match(grant.selector, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(realSelector, grant.selector);
    assert.ok(!JSON.stringify(validBody).includes(grant.selector));
    assert.notEqual(realSelector, decoySelector);
    assert.equal(await fixture.database.authenticationChallenge.count(), 1);
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findFirstOrThrow({
          where: { purpose: "ADMIN_BOOTSTRAP", status: "ACTIVE" },
          select: { selector: true },
        })
      ).selector,
      realSelector
    );
    assert.equal(
      await fixture.database.authenticationChallenge.count({
        where: { selector: decoySelector },
      }),
      0
    );
    assert.equal(fixture.messages.length, 0);
    assert.equal(fixture.deferred.length, 1);
    await fixture.deferred[0]();
    assert.equal(fixture.messages[0].recipientEmail, "bound.admin@example.test");
    assert.equal(fixture.messages[0].purpose, "ADMIN_BOOTSTRAP");
    assert.ok(!fixture.rateKeys.flat().some((key) => key.includes(grant.selector)));

    const injected = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", {
        grant: grant.selector,
        email: "attacker@example.test",
      })
    );
    assert.equal(injected.status, 400);
  }));

test("expired, consumed, admin-owned, disabled-owner, and unknown grants share the generic response without delivery", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture, "disabled@example.test");
    await fixture.database.user.create({
      data: { id: "disabled", status: "DISABLED", disabledAt: now },
    });
    await fixture.database.userEmail.create({
      data: {
        id: "disabled-email",
        userId: "disabled",
        displayEmail: "disabled@example.test",
        normalizedEmail: "disabled@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    const disabled = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
    );
    assert.equal(disabled.status, 202);
    assert.equal(await fixture.database.authenticationChallenge.count(), 0);
    assert.equal(fixture.deferred.length, 0);

    await fixture.database.user.create({ data: { id: "existing-admin" } });
    await fixture.database.tournamentMembership.create({
      data: {
        id: "existing-admin-membership",
        userId: "existing-admin",
        tournamentId: fixture.tournamentId,
        role: "ADMIN",
        roleGrants: { create: { role: "ADMIN" } },
      },
    });
    const adminOwned = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
    );
    await fixture.database.tournamentMembership.delete({
      where: { id: "existing-admin-membership" },
    });
    await fixture.database.adminBootstrapGrant.update({
      where: { id: grant.grant.id },
      data: {
        status: "CONSUMED",
        consumedAt: now,
        resultingUserId: "disabled",
      },
    });
    const consumed = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
    );

    await fixture.database.tournament.create({
      data: { id: "tournament-2", name: "Tournament 2", rounds: 4, format: "4v4" },
    });
    const expiringGrant = await fixture.grants.create({
      tournamentId: "tournament-2",
      email: "expired@example.test",
      now,
    });
    fixture.setNow(
      new Date(now.getTime() + ADMIN_BOOTSTRAP_GRANT_LIFETIME_MS + 1)
    );
    const expired = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", {
        grant: expiringGrant.selector,
      })
    );
    const unknown = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", { grant: "invalid" })
    );
    const genericBody = await json(unknown);
    const genericSelector = selectorFromResponse(genericBody);
    for (const response of [disabled, adminOwned, consumed, expired]) {
      assert.equal(response.status, 202);
      const body = await json(response);
      const selector = selectorFromResponse(body);
      assert.equal(
        JSON.stringify(body).length,
        JSON.stringify(genericBody).length
      );
      assert.notEqual(selector, genericSelector);
      assert.equal(
        await fixture.database.authenticationChallenge.count({
          where: { selector },
        }),
        0
      );
    }
    assert.equal(fixture.deferred.length, 0);
  }));

test("bootstrap decoy selectors cannot authorize completion", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    const proof = await requestBootstrapOtp(fixture, grant.selector);
    const decoyResponse = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", { grant: "invalid" })
    );
    const decoySelector = selectorFromResponse(await json(decoyResponse));

    const rejected = await fixture.handlers.complete(
      post("/api/auth/admin-bootstrap/complete", {
        grant: grant.selector,
        selector: decoySelector,
        otp: proof.otp,
      })
    );

    assert.equal(rejected.status, 401);
    assert.deepEqual(await json(rejected), {
      error: "INVALID_OR_EXPIRED_BOOTSTRAP",
    });
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(await fixture.database.session.count(), 0);
    assert.equal(
      (
        await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: grant.grant.id },
          select: { status: true },
        })
      ).status,
      "ACTIVE"
    );
  }));

test("malformed, incorrect, and expired bootstrap OTP proofs fail without granting authority", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    const proof = await requestBootstrapOtp(fixture, grant.selector);

    const malformed = await fixture.handlers.complete(
      post("/api/auth/admin-bootstrap/complete", {
        grant: grant.selector,
        selector: "malformed-selector",
        otp: proof.otp,
      })
    );
    assert.equal(malformed.status, 401);

    const wrongOtp = proof.otp === "2345-6789" ? "2345-678A" : "2345-6789";
    const incorrect = await fixture.handlers.complete(
      post("/api/auth/admin-bootstrap/complete", {
        grant: grant.selector,
        selector: proof.selector,
        otp: wrongOtp,
      })
    );
    assert.equal(incorrect.status, 401);
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.id },
          select: { failedAttempts: true, status: true },
        })
      ).failedAttempts,
      1
    );

    fixture.setNow(new Date(now.getTime() + AUTHENTICATION_OTP_LIFETIME_MS + 1));
    const expired = await fixture.handlers.complete(
      post("/api/auth/admin-bootstrap/complete", {
        grant: grant.selector,
        selector: proof.selector,
        otp: proof.otp,
      })
    );
    assert.equal(expired.status, 401);
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.id },
          select: { status: true },
        })
      ).status,
      "EXPIRED"
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(await fixture.database.session.count(), 0);
    assert.equal(
      (
        await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: grant.grant.id },
          select: { status: true },
        })
      ).status,
      "ACTIVE"
    );
  }));

test("completed bootstrap proofs and grants cannot be replayed", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    const proof = await requestBootstrapOtp(fixture, grant.selector);
    const input = {
      grant: grant.selector,
      selector: proof.selector,
      otp: proof.otp,
    };

    assert.equal(
      (
        await fixture.handlers.complete(
          post("/api/auth/admin-bootstrap/complete", input)
        )
      ).status,
      200
    );
    const replay = await fixture.handlers.complete(
      post("/api/auth/admin-bootstrap/complete", input)
    );
    assert.equal(replay.status, 401);
    assert.deepEqual(await json(replay), {
      error: "INVALID_OR_EXPIRED_BOOTSTRAP",
    });

    const challengesBeforeReuse =
      await fixture.database.authenticationChallenge.count();
    const grantReuse = await fixture.handlers.requestChallenge(
      post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
    );
    assert.equal(grantReuse.status, 202);
    const decoySelector = selectorFromResponse(await json(grantReuse));
    assert.equal(
      await fixture.database.authenticationChallenge.count(),
      challengesBeforeReuse
    );
    assert.equal(
      await fixture.database.authenticationChallenge.count({
        where: { selector: decoySelector },
      }),
      0
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 1);
    assert.equal(await fixture.database.session.count(), 1);
  }));

test("bootstrap completion atomically establishes authority then sets cookie and returns minimal global identity", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    const proof = await requestBootstrapOtp(fixture, grant.selector);
    const response = await fixture.handlers.complete(
      post("/api/auth/admin-bootstrap/complete", {
        grant: grant.selector,
        selector: proof.challenge.selector,
        otp: proof.otp,
      })
    );
    assert.equal(response.status, 200);
    const body = await json(response);
    assert.deepEqual(Object.keys(body).sort(), ["csrfToken", "ok", "user"]);
    assert.deepEqual(Object.keys(body.user as object), ["id"]);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(fixture.cookieWrites.length, 1);
    assert.equal(await fixture.database.session.count(), 1);
    assert.equal(
      await fixture.database.tournamentMembership.count({
        where: { tournamentId: fixture.tournamentId, role: "ADMIN" },
      }),
      1
    );
    const serialized = JSON.stringify(body);
    assert.ok(!serialized.includes(grant.selector));
    assert.ok(!serialized.includes(fixture.cookieWrites[0].token));
    assert.doesNotMatch(serialized, /ADMIN|tournament|email/i);
  }));

test("cross-site, wrong content type, oversized, and rate-limited requests mutate no bootstrap state", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    const before = await fixture.database.authenticationChallenge.count();
    const crossSite = await fixture.handlers.requestChallenge(
      post(
        "/api/auth/admin-bootstrap/challenges",
        { grant: grant.selector },
        { origin: "https://attacker.example", "sec-fetch-site": "cross-site" }
      )
    );
    assert.equal(crossSite.status, 403);
    const wrongType = await fixture.handlers.requestChallenge(
      post(
        "/api/auth/admin-bootstrap/challenges",
        { grant: grant.selector },
        { "content-type": "text/plain" }
      )
    );
    assert.equal(wrongType.status, 403);
    for (const headers of [
      { origin: "null", "sec-fetch-site": "cross-site" },
      { origin: "https://sibling.numt.example", "sec-fetch-site": "same-site" },
    ]) {
      assert.equal(
        (
          await fixture.handlers.requestChallenge(
            post(
              "/api/auth/admin-bootstrap/challenges",
              { grant: grant.selector },
              headers
            )
          )
        ).status,
        403
      );
    }
    const oversized = new Request(
      `${origin}/api/auth/admin-bootstrap/challenges`,
      {
        method: "POST",
        headers: {
          origin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ grant: "a".repeat(9 * 1024) }),
      }
    );
    assert.equal(
      (await fixture.handlers.requestChallenge(oversized)).status,
      413
    );
    fixture.setRate({ kind: "DENIED" });
    assert.equal(
      (
        await fixture.handlers.requestChallenge(
          post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
        )
      ).status,
      429
    );
    assert.equal(await fixture.database.authenticationChallenge.count(), before);
    assert.equal(fixture.deferred.length, 0);
  }));

test("completion origin and rate-limit gates run before proof mutation", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    const proof = await requestBootstrapOtp(fixture, grant.selector);
    const crossSite = await fixture.handlers.complete(
      post(
        "/api/auth/admin-bootstrap/complete",
        {
          grant: grant.selector,
          selector: proof.challenge.selector,
          otp: proof.otp,
        },
        { origin: "https://attacker.example", "sec-fetch-site": "cross-site" }
      )
    );
    assert.equal(crossSite.status, 403);
    const wrongType = await fixture.handlers.complete(
      post(
        "/api/auth/admin-bootstrap/complete",
        {
          grant: grant.selector,
          selector: proof.challenge.selector,
          otp: proof.otp,
        },
        { "content-type": "text/plain" }
      )
    );
    assert.equal(wrongType.status, 403);
    const oversized = new Request(`${origin}/api/auth/admin-bootstrap/complete`, {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        grant: grant.selector,
        selector: proof.challenge.selector,
        otp: "A".repeat(9 * 1024),
      }),
    });
    assert.equal((await fixture.handlers.complete(oversized)).status, 413);
    fixture.setRate({ kind: "DENIED" });
    const denied = await fixture.handlers.complete(
      post("/api/auth/admin-bootstrap/complete", {
        grant: grant.selector,
        selector: proof.challenge.selector,
        otp: proof.otp,
      })
    );
    assert.equal(denied.status, 429);
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.id },
        })
      ).status,
      "ACTIVE"
    );
    assert.equal(
      (
        await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: grant.grant.id },
        })
      ).status,
      "ACTIVE"
    );
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(await fixture.database.session.count(), 0);
  }));

test("unavailable rate-limit or trusted-network boundary fails closed", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    fixture.setRate({ kind: "UNAVAILABLE" });
    assert.equal(
      (
        await fixture.handlers.requestChallenge(
          post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
        )
      ).status,
      503
    );
    const handlers = createAdminBootstrapHttpHandlers({
      ...fixture.dependencies,
      trustedNetworkKey: () => null,
    });
    assert.equal(
      (
        await handlers.requestChallenge(
          post("/api/auth/admin-bootstrap/challenges", { grant: grant.selector })
        )
      ).status,
      503
    );
    assert.equal(await fixture.database.authenticationChallenge.count(), 0);
  }));

test("completion proof failures and different authenticated accounts are bounded and leave authority untouched", () =>
  withFixture(async (fixture) => {
    await fixture.database.user.create({ data: { id: "other" } });
    const other = await fixture.sessions.createForUser({ userId: "other", now });
    const grant = await createGrant(fixture);
    const proof = await requestBootstrapOtp(fixture, grant.selector);
    const response = await fixture.handlers.complete(
      post(
        "/api/auth/admin-bootstrap/complete",
        {
          grant: grant.selector,
          selector: proof.challenge.selector,
          otp: proof.otp,
        },
        { cookie: `${configuration.cookieName}=${other.token}` }
      )
    );
    assert.equal(response.status, 401);
    assert.deepEqual(await json(response), {
      error: "INVALID_OR_EXPIRED_BOOTSTRAP",
    });
    assert.equal(await fixture.database.tournamentMembership.count(), 0);
    assert.equal(await fixture.database.session.count(), 1);
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findUniqueOrThrow({
          where: { id: proof.challenge.id },
        })
      ).status,
      "ACTIVE"
    );
  }));

test("post-commit cookie failure revokes new authority Session without undoing consumed bootstrap", () =>
  withFixture(async (fixture) => {
    const grant = await createGrant(fixture);
    const proof = await requestBootstrapOtp(fixture, grant.selector);
    const handlers = createAdminBootstrapHttpHandlers({
      ...fixture.dependencies,
      async setSessionCookie() {
        throw new Error("controlled cookie failure");
      },
    });
    const response = await handlers.complete(
      post("/api/auth/admin-bootstrap/complete", {
        grant: grant.selector,
        selector: proof.challenge.selector,
        otp: proof.otp,
      })
    );
    assert.equal(response.status, 503);
    assert.equal(
      (
        await fixture.database.adminBootstrapGrant.findUniqueOrThrow({
          where: { id: grant.grant.id },
        })
      ).status,
      "CONSUMED"
    );
    assert.equal(
      (await fixture.database.session.findFirstOrThrow()).revokeReason,
      "SECURITY_ROTATION"
    );
  }));

test("bootstrap routes are dedicated Node handlers and the public sign-in route remains SIGN_IN-only", () => {
  for (const path of [
    "app/api/auth/admin-bootstrap/challenges/route.ts",
    "app/api/auth/admin-bootstrap/complete/route.ts",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /export const runtime = "nodejs"/);
    assert.doesNotMatch(source, /role|tournamentId|email/);
  }
  const general = readFileSync("lib/identity/authentication-http.ts", "utf8");
  assert.match(general, /purpose: "SIGN_IN"/);
  assert.doesNotMatch(
    readFileSync("app/api/auth/challenges/route.ts", "utf8"),
    /ADMIN_BOOTSTRAP/
  );

  const bootstrapSources = [
    "lib/identity/admin-bootstrap.ts",
    "lib/identity/admin-bootstrap-lifecycle.ts",
    "lib/identity/admin-bootstrap-http.ts",
    "lib/identity/admin-bootstrap-http.server.ts",
    "lib/identity/admin-bootstrap-cli.ts",
    "scripts/admin-bootstrap.ts",
  ].map((path) => readFileSync(path, "utf8"));
  assert.match(bootstrapSources[3], /^import "server-only";/);
  for (const source of bootstrapSources) {
    assert.doesNotMatch(
      source,
      /ActivationCredential|UserAccount|accessCode|numtAccount|activeTournamentId|console\.(?:log|error)/
    );
  }
});
