import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createActivationClaimService } from "../lib/identity/activation-claim";
import { createActivationCredentialLifecycleService } from "../lib/identity/activation-credential-lifecycle";
import { parseActivationEncryptionKeyring } from "../lib/identity/activation-credential";
import { createActivationHttpHandlers } from "../lib/identity/activation-http";
import { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import { parseAuthenticationOtpKeyring } from "../lib/identity/authentication-challenge";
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
const activationKeys = parseActivationEncryptionKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 81).toString("base64")}`,
});
const otpKeys = parseAuthenticationOtpKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 82).toString("base64")}`,
});
const csrfKeys = parseCsrfKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 83).toString("base64")}`,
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
  assert.deepEqual(Object.keys(body), ["ok", "selector"]);
  assert.equal(body.ok, true);
  assert.equal(typeof body.selector, "string");
  assert.match(body.selector as string, /^[A-Za-z0-9_-]{22}$/);
  return body.selector as string;
}

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-activation-http-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });
  await database.tournament.create({
    data: { id: "tournament-1", name: "Tournament One", rounds: 4, format: "4v4" },
  });
  await database.judge.create({
    data: {
      id: "judge-1",
      tournamentId: "tournament-1",
      name: "Judge Person",
      accessCode: "legacy-only",
    },
  });
  await database.tournamentIdentity.create({
    data: {
      id: "judge-identity",
      tournamentId: "tournament-1",
      type: "JUDGE",
      judgeId: "judge-1",
      contactEmail: "invite@example.test",
    },
  });
  const credentials = createActivationCredentialLifecycleService({
    database,
    getKeyring: () => activationKeys,
  });
  const issued = await credentials.createForIdentity({
    tournamentIdentityId: "judge-identity",
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    now,
  });
  const challenges = createAuthenticationChallengeLifecycleService({
    database,
    getKeyring: () => otpKeys,
  });
  const sessions = createSessionLifecycleService({ database });
  const claims = createActivationClaimService({
    database,
    challenges,
    createSessionInTransaction,
    revokeSessionInTransaction,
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
  const cookieWrites: { token: string; sessionId: string }[] = [];
  const sessionRequests = createSessionRequestService({
    lifecycleService: sessions,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeys,
    async renewCookie(token, session) {
      cookieWrites.push({ token, sessionId: session.id });
    },
  });
  const deferred: (() => Promise<void>)[] = [];
  const rateKeys: string[][] = [];
  let rateResult: AuthenticationRateLimitResult = { kind: "ALLOWED" };
  let cookieFailure = false;
  const handlers = createActivationHttpHandlers({
    claims,
    emailDelivery,
    sessions,
    sessionRequests,
    limiter: {
      async check(input) {
        rateKeys.push([...input.keys]);
        return rateResult;
      },
    },
    trustedNetworkKey: () => "trusted-network",
    getConfiguration: () => configuration,
    defer(task) {
      deferred.push(task);
    },
    async setSessionCookie(token, session) {
      if (cookieFailure) throw new Error("injected cookie failure");
      cookieWrites.push({ token, sessionId: session.id });
    },
    createCsrfToken(sessionId) {
      return createSessionCsrfToken(sessionId, csrfKeys);
    },
    now: () => now,
  });

  return {
    temporary,
    database,
    issued,
    handlers,
    sessions,
    deferred,
    messages,
    cookieWrites,
    rateKeys,
    setRate(value: AuthenticationRateLimitResult) {
      rateResult = value;
    },
    setCookieFailure(value: boolean) {
      cookieFailure = value;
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

test("preview is same-origin, bounded, non-secret, and generic when unavailable", () =>
  withFixture(async (fixture) => {
    const available = await fixture.handlers.preview(
      post("/api/activate/preview", { activationId: fixture.issued.activationId })
    );
    assert.equal(available.status, 200);
    assert.deepEqual(await json(available), {
      available: true,
      identity: {
        type: "JUDGE",
        displayName: "Judge Person",
        tournament: { id: "tournament-1", name: "Tournament One" },
      },
    });
    assert.equal(available.headers.get("cache-control"), "private, no-store");
    const firstCredentialRateKey = fixture.rateKeys.at(-1)?.[1];
    const cosmeticVariant = fixture.issued.activationId
      .toLowerCase()
      .replaceAll("-", " ");
    const equivalent = await fixture.handlers.preview(
      post("/api/activate/preview", { activationId: cosmeticVariant })
    );
    assert.equal(equivalent.status, 200);
    assert.equal(fixture.rateKeys.at(-1)?.[1], firstCredentialRateKey);
    const unavailable = await fixture.handlers.preview(
      post("/api/activate/preview", { activationId: "invalid" })
    );
    assert.deepEqual(await json(unavailable), { available: false });
    const injected = await fixture.handlers.preview(
      post("/api/activate/preview", {
        activationId: fixture.issued.activationId,
        userId: "attacker",
      })
    );
    assert.equal(injected.status, 400);
    const crossOrigin = await fixture.handlers.preview(
      post(
        "/api/activate/preview",
        { activationId: fixture.issued.activationId },
        { origin: "https://attacker.example" }
      )
    );
    assert.equal(crossOrigin.status, 403);
  }));

test("establishment challenge is activation-gated, enumeration-safe, and deferred", () =>
  withFixture(async (fixture) => {
    const valid = await fixture.handlers.requestAccountEstablishmentChallenge(
      post("/api/activate/account-establishment/challenges", {
        activationId: fixture.issued.activationId,
        email: "Invite@Example.test",
      })
    );
    assert.equal(valid.status, 202);
    assert.equal(valid.headers.get("cache-control"), "private, no-store");
    const validBody = await json(valid);
    const realSelector = selectorFromResponse(validBody);
    assert.equal(await fixture.database.authenticationChallenge.count(), 1);
    assert.equal(
      (
        await fixture.database.authenticationChallenge.findFirstOrThrow({
          where: { purpose: "ACCOUNT_ESTABLISHMENT", status: "ACTIVE" },
          select: { selector: true },
        })
      ).selector,
      realSelector
    );
    assert.equal(fixture.messages.length, 0);
    assert.equal(fixture.deferred.length, 1);
    await fixture.deferred.shift()?.();
    assert.equal(fixture.messages[0].recipientEmail, "Invite@Example.test");
    assert.equal(fixture.messages[0].purpose, "ACCOUNT_ESTABLISHMENT");

    await fixture.database.user.create({ data: { id: "existing" } });
    await fixture.database.userEmail.create({
      data: {
        id: "existing-email",
        userId: "existing",
        displayEmail: "existing@example.test",
        normalizedEmail: "existing@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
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
    const countsBeforeDecoys = {
      users: await fixture.database.user.count(),
      emails: await fixture.database.userEmail.count(),
      challenges: await fixture.database.authenticationChallenge.count(),
      sessions: await fixture.database.session.count(),
      memberships: await fixture.database.tournamentMembership.count(),
    };
    const existing = await fixture.handlers.requestAccountEstablishmentChallenge(
      post("/api/activate/account-establishment/challenges", {
        activationId: fixture.issued.activationId,
        email: "existing@example.test",
      })
    );
    const invalid = await fixture.handlers.requestAccountEstablishmentChallenge(
      post("/api/activate/account-establishment/challenges", {
        activationId: "invalid",
        email: "unused@example.test",
      })
    );
    const mismatched =
      await fixture.handlers.requestAccountEstablishmentChallenge(
        post("/api/activate/account-establishment/challenges", {
          activationId: fixture.issued.activationId,
          email: "different@example.test",
        })
      );
    const disabled = await fixture.handlers.requestAccountEstablishmentChallenge(
      post("/api/activate/account-establishment/challenges", {
        activationId: fixture.issued.activationId,
        email: "disabled@example.test",
      })
    );
    assert.equal(existing.status, 202);
    assert.equal(invalid.status, 202);
    assert.equal(mismatched.status, 202);
    assert.equal(disabled.status, 202);
    const existingBody = await json(existing);
    const invalidBody = await json(invalid);
    const mismatchedBody = await json(mismatched);
    const disabledBody = await json(disabled);
    const existingSelector = selectorFromResponse(existingBody);
    const invalidSelector = selectorFromResponse(invalidBody);
    const mismatchedSelector = selectorFromResponse(mismatchedBody);
    const disabledSelector = selectorFromResponse(disabledBody);
    assert.equal(
      JSON.stringify(existingBody).length,
      JSON.stringify(validBody).length
    );
    assert.equal(
      JSON.stringify(invalidBody).length,
      JSON.stringify(validBody).length
    );
    assert.equal(
      JSON.stringify(mismatchedBody).length,
      JSON.stringify(validBody).length
    );
    assert.equal(
      JSON.stringify(disabledBody).length,
      JSON.stringify(validBody).length
    );
    assert.equal(existing.headers.get("cache-control"), "private, no-store");
    assert.equal(invalid.headers.get("cache-control"), "private, no-store");
    assert.equal(
      mismatched.headers.get("cache-control"),
      "private, no-store"
    );
    assert.equal(disabled.headers.get("cache-control"), "private, no-store");
    assert.notEqual(existingSelector, realSelector);
    assert.notEqual(invalidSelector, realSelector);
    assert.notEqual(mismatchedSelector, realSelector);
    assert.notEqual(disabledSelector, realSelector);
    assert.notEqual(existingSelector, invalidSelector);
    assert.notEqual(invalidSelector, mismatchedSelector);
    assert.notEqual(invalidSelector, disabledSelector);
    assert.deepEqual(
      {
        users: await fixture.database.user.count(),
        emails: await fixture.database.userEmail.count(),
        challenges: await fixture.database.authenticationChallenge.count(),
        sessions: await fixture.database.session.count(),
        memberships: await fixture.database.tournamentMembership.count(),
      },
      countsBeforeDecoys
    );
    assert.equal(fixture.deferred.length, 0);
    const rejectedDecoy = await fixture.handlers.completeAccountEstablishment(
      post("/api/activate/account-establishment/complete", {
        activationId: fixture.issued.activationId,
        selector: existingSelector,
        otp: "2345-6789",
      })
    );
    assert.equal(rejectedDecoy.status, 401);
    assert.equal(await fixture.database.session.count(), 0);
    assert.equal(
      (
        await fixture.database.activationCredential.findUniqueOrThrow({
          where: { id: fixture.issued.credential.id },
          select: { status: true },
        })
      ).status,
      "ACTIVE"
    );
    assert.ok(fixture.rateKeys.every((keys) => keys.every((key) => !key.includes("Person@") && !key.includes(fixture.issued.activationId))));
  }));

test("account completion atomically establishes the claim then writes the cookie", () =>
  withFixture(async (fixture) => {
    const challengeResponse = await fixture.handlers.requestAccountEstablishmentChallenge(
      post("/api/activate/account-establishment/challenges", {
        activationId: fixture.issued.activationId,
        email: "invite@example.test",
      })
    );
    const selector = selectorFromResponse(await json(challengeResponse));
    await fixture.deferred.shift()?.();
    const message = fixture.messages[0];
    const otp = message.text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)?.[0];
    assert.ok(otp);
    const response = await fixture.handlers.completeAccountEstablishment(
      post("/api/activate/account-establishment/complete", {
        activationId: fixture.issued.activationId,
        selector,
        otp,
      })
    );
    assert.equal(response.status, 200);
    const body = await json(response);
    assert.equal(body.ok, true);
    assert.equal(typeof (body.user as { id?: unknown }).id, "string");
    assert.equal(typeof body.csrfToken, "string");
    assert.equal(fixture.cookieWrites.length, 1);
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: fixture.issued.credential.id },
      })).status,
      "CONSUMED"
    );
  }));

test("authenticated claim requires exact-session CSRF and rotates the session", () =>
  withFixture(async (fixture) => {
    await fixture.database.user.create({ data: { id: "user-1" } });
    await fixture.database.userEmail.create({
      data: {
        id: "user-1-email",
        userId: "user-1",
        displayEmail: "invite@example.test",
        normalizedEmail: "invite@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    const current = await fixture.sessions.createForUser({ userId: "user-1", now });
    const csrf = createSessionCsrfToken(current.session.id, csrfKeys);
    const headers = {
      cookie: `${configuration.cookieName}=${current.token}`,
      "x-numt-csrf": csrf,
    };
    const rejected = await fixture.handlers.claimAuthenticated(
      post("/api/activate/claim", { activationId: fixture.issued.activationId }, {
        cookie: headers.cookie,
        "x-numt-csrf": "invalid",
      })
    );
    assert.equal(rejected.status, 403);
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: fixture.issued.credential.id },
      })).status,
      "ACTIVE"
    );

    const response = await fixture.handlers.claimAuthenticated(
      post("/api/activate/claim", { activationId: fixture.issued.activationId }, headers)
    );
    assert.equal(response.status, 200);
    assert.deepEqual(
      (await json(response)).claim,
      { tournamentId: "tournament-1", identityType: "JUDGE" }
    );
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({
        where: { id: current.session.id },
      })).revokeReason,
      "SECURITY_ROTATION"
    );
    assert.equal(fixture.cookieWrites.length, 2);
    assert.notEqual(
      fixture.cookieWrites.at(-1)?.sessionId,
      current.session.id
    );
  }));

test("rate-limit denial and unavailability fail closed before activation lookup", () =>
  withFixture(async (fixture) => {
    fixture.setRate({ kind: "DENIED" });
    const challengeDenied =
      await fixture.handlers.requestAccountEstablishmentChallenge(
        post("/api/activate/account-establishment/challenges", {
          activationId: fixture.issued.activationId,
          email: "person@example.test",
        })
      );
    assert.equal(challengeDenied.status, 429);
    assert.deepEqual(await json(challengeDenied), { error: "RATE_LIMITED" });
    assert.equal(await fixture.database.authenticationChallenge.count(), 0);
    const denied = await fixture.handlers.preview(
      post("/api/activate/preview", { activationId: fixture.issued.activationId })
    );
    assert.equal(denied.status, 429);
    fixture.setRate({ kind: "UNAVAILABLE" });
    const challengeUnavailable =
      await fixture.handlers.requestAccountEstablishmentChallenge(
        post("/api/activate/account-establishment/challenges", {
          activationId: fixture.issued.activationId,
          email: "person@example.test",
        })
      );
    assert.equal(challengeUnavailable.status, 503);
    assert.deepEqual(await json(challengeUnavailable), {
      error: "SERVICE_UNAVAILABLE",
    });
    assert.equal(await fixture.database.authenticationChallenge.count(), 0);
    const unavailable = await fixture.handlers.preview(
      post("/api/activate/preview", { activationId: fixture.issued.activationId })
    );
    assert.equal(unavailable.status, 503);
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: fixture.issued.credential.id },
      })).status,
      "ACTIVE"
    );

    fixture.setRate({ kind: "ALLOWED" });
    const malformed = await fixture.handlers.requestAccountEstablishmentChallenge(
      post("/api/activate/account-establishment/challenges", {
        activationId: fixture.issued.activationId,
      })
    );
    assert.equal(malformed.status, 400);
    assert.deepEqual(await json(malformed), { error: "INVALID_REQUEST" });
    const crossOrigin =
      await fixture.handlers.requestAccountEstablishmentChallenge(
        post(
          "/api/activate/account-establishment/challenges",
          {
            activationId: fixture.issued.activationId,
            email: "person@example.test",
          },
          { origin: "https://attacker.example", "sec-fetch-site": "cross-site" }
        )
      );
    assert.equal(crossOrigin.status, 403);
    assert.deepEqual(await json(crossOrigin), { error: "REQUEST_REJECTED" });
    assert.equal(await fixture.database.authenticationChallenge.count(), 0);
  }));

test("a post-commit cookie failure revokes the newly created session", () =>
  withFixture(async (fixture) => {
    const challengeResponse = await fixture.handlers.requestAccountEstablishmentChallenge(
      post("/api/activate/account-establishment/challenges", {
        activationId: fixture.issued.activationId,
        email: "invite@example.test",
      })
    );
    const selector = selectorFromResponse(await json(challengeResponse));
    await fixture.deferred.shift()?.();
    const otp = fixture.messages[0].text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/)?.[0];
    assert.ok(otp);
    fixture.setCookieFailure(true);
    const response = await fixture.handlers.completeAccountEstablishment(
      post("/api/activate/account-establishment/complete", {
        activationId: fixture.issued.activationId,
        selector,
        otp,
      })
    );
    assert.equal(response.status, 503);
    const session = await fixture.database.session.findFirstOrThrow();
    assert.equal(session.revokeReason, "SECURITY_ROTATION");
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: fixture.issued.credential.id },
      })).status,
      "CONSUMED"
    );
  }));

test("activation routes are five POST-only Node route shims", () => {
  const routes = [
    "app/api/activate/preview/route.ts",
    "app/api/activate/accept/route.ts",
    "app/api/activate/account-establishment/challenges/route.ts",
    "app/api/activate/account-establishment/complete/route.ts",
    "app/api/activate/claim/route.ts",
  ];
  for (const route of routes) {
    const source = readFileSync(route, "utf8");
    assert.match(source, /export const runtime = "nodejs";/);
    assert.match(source, /export const POST =/);
    assert.doesNotMatch(source, /export const (GET|PUT|PATCH|DELETE) =/);
  }
});

test("Judge acceptance is a same-origin POST that activates, sets a session, and sends no email", () =>
  withFixture(async (fixture) => {
    const crossOrigin = await fixture.handlers.acceptInvitation(
      post(
        "/api/activate/accept",
        { activationId: fixture.issued.activationId },
        { origin: "https://attacker.example" }
      )
    );
    assert.equal(crossOrigin.status, 403);
    const crossSite = await fixture.handlers.acceptInvitation(
      post(
        "/api/activate/accept",
        { activationId: fixture.issued.activationId },
        { "sec-fetch-site": "cross-site" }
      )
    );
    assert.equal(crossSite.status, 403);
    const injected = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", {
        activationId: fixture.issued.activationId,
        email: "attacker@example.test",
      })
    );
    assert.equal(injected.status, 400);
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: fixture.issued.credential.id },
      })).status,
      "ACTIVE"
    );

    const accepted = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId })
    );
    assert.equal(accepted.status, 200);
    const body = await json(accepted);
    assert.deepEqual(Object.keys(body).sort(), ["claim", "csrfToken", "ok"]);
    assert.deepEqual(body.claim, {
      tournamentId: "tournament-1",
      identityType: "JUDGE",
    });
    assert.equal(accepted.headers.get("cache-control"), "private, no-store");
    assert.equal(fixture.cookieWrites.length, 1);
    assert.equal(fixture.messages.length, 0);
    assert.equal(fixture.deferred.length, 0);
    assert.deepEqual(
      fixture.rateKeys.at(-1)?.map((key) => key.split(":")[0]),
      ["activation_accept_network", "activation_accept_credential"]
    );
    assert.doesNotMatch(
      JSON.stringify(fixture.rateKeys),
      new RegExp(fixture.issued.activationId)
    );

    const replay = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId })
    );
    assert.equal(replay.status, 401);
    assert.equal(fixture.cookieWrites.length, 1);
    const preview = await fixture.handlers.preview(
      post("/api/activate/preview", { activationId: fixture.issued.activationId })
    );
    assert.deepEqual(await json(preview), { available: false, reason: "USED" });
  }));

test("Judge acceptance refuses a different signed-in account and asks administrators to sign in", () =>
  withFixture(async (fixture) => {
    await fixture.database.user.create({ data: { id: "other-user" } });
    await fixture.database.userEmail.create({
      data: {
        id: "other-user-email",
        userId: "other-user",
        displayEmail: "other@example.test",
        normalizedEmail: "other@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    const other = await fixture.sessions.createForUser({ userId: "other-user", now });
    const conflict = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId }, {
        cookie: `${configuration.cookieName}=${other.token}`,
      })
    );
    assert.equal(conflict.status, 409);
    assert.deepEqual(await json(conflict), { error: "ACCOUNT_CONTEXT_CONFLICT" });
    assert.equal(fixture.cookieWrites.length, 0);

    await fixture.database.user.create({ data: { id: "admin-user" } });
    await fixture.database.userEmail.create({
      data: {
        id: "admin-user-email",
        userId: "admin-user",
        displayEmail: "invite@example.test",
        normalizedEmail: "invite@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    await fixture.database.tournamentMembership.create({
      data: {
        userId: "admin-user",
        tournamentId: "tournament-1",
        role: "ADMIN",
        roleGrants: { create: { role: "ADMIN" } },
      },
    });
    const signIn = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId })
    );
    assert.equal(signIn.status, 409);
    assert.deepEqual(await json(signIn), { error: "SIGN_IN_REQUIRED" });
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: fixture.issued.credential.id },
      })).status,
      "ACTIVE"
    );
  }));

test("Judge acceptance fails closed when rate limited or unavailable", () =>
  withFixture(async (fixture) => {
    fixture.setRate({ kind: "DENIED" });
    const denied = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId })
    );
    assert.equal(denied.status, 429);
    fixture.setRate({ kind: "UNAVAILABLE" });
    const unavailable = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId })
    );
    assert.equal(unavailable.status, 503);
    assert.equal(await fixture.database.user.count(), 0);
    assert.equal(
      (await fixture.database.activationCredential.findUniqueOrThrow({
        where: { id: fixture.issued.credential.id },
      })).status,
      "ACTIVE"
    );
  }));

test("a link-only request never receives a session for an existing account", () =>
  withFixture(async (fixture) => {
    await fixture.database.tournament.create({
      data: { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
    });
    await fixture.database.user.create({ data: { id: "existing-judge" } });
    await fixture.database.userEmail.create({
      data: {
        id: "existing-judge-email",
        userId: "existing-judge",
        displayEmail: "invite@example.test",
        normalizedEmail: "invite@example.test",
        verifiedAt: now,
        isPrimary: true,
      },
    });
    await fixture.database.tournamentMembership.create({
      data: {
        userId: "existing-judge",
        tournamentId: "tournament-a",
        role: "JUDGE",
        roleGrants: { create: { role: "JUDGE" } },
      },
    });

    const forwarded = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId })
    );
    assert.equal(forwarded.status, 409);
    assert.deepEqual(await json(forwarded), { error: "SIGN_IN_REQUIRED" });
    assert.equal(forwarded.headers.get("set-cookie"), null);
    assert.equal(fixture.cookieWrites.length, 0);
    assert.equal(await fixture.database.session.count(), 0);
    assert.equal(
      await fixture.database.tournamentMembership.count({
        where: { userId: "existing-judge", tournamentId: "tournament-1" },
      }),
      0
    );

    // The real owner signs in normally, then accepts on that account.
    const owner = await fixture.sessions.createForUser({ userId: "existing-judge", now });
    const accepted = await fixture.handlers.acceptInvitation(
      post("/api/activate/accept", { activationId: fixture.issued.activationId }, {
        cookie: `${configuration.cookieName}=${owner.token}`,
      })
    );
    assert.equal(accepted.status, 200);
    assert.equal(fixture.cookieWrites.length, 1);
    const rotated = await fixture.database.session.findUniqueOrThrow({
      where: { id: fixture.cookieWrites[0].sessionId },
    });
    assert.equal(rotated.userId, "existing-judge");
    assert.equal(
      (await fixture.database.session.findUniqueOrThrow({ where: { id: owner.session.id } }))
        .revokeReason,
      "SECURITY_ROTATION"
    );
  }));
