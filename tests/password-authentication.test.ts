import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAuthenticationChallengeLifecycleService } from "../lib/identity/authentication-challenge-lifecycle";
import { parseAuthenticationOtpKeyring } from "../lib/identity/authentication-challenge";
import { createAuthenticationEmailDeliveryService } from "../lib/identity/authentication-email-delivery";
import type { AuthenticationEmailMessage } from "../lib/identity/authentication-email";
import { createAuthenticationHttpHandlers } from "../lib/identity/authentication-http";
import type { AuthenticationRateLimitResult } from "../lib/identity/authentication-rate-limit";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import {
  ARGON2ID_PARAMETERS,
  hashPassword,
  isPasswordHash,
  PASSWORD_MIN_LENGTH,
  passwordHashingAvailable,
  passwordPolicyProblem,
  verifyPassword,
} from "../lib/identity/password";
import { createPasswordHttpHandlers, PASSWORD_RECENT_AUTHENTICATION_MS } from "../lib/identity/password-http";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import {
  createSessionInTransaction,
  createSessionLifecycleService,
  revokeSessionInTransaction,
} from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import { AUTHENTICATION_RATE_LIMIT_POLICIES } from "../lib/identity/upstash-authentication-rate-limit";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";

const now = new Date("2030-01-02T03:04:05.000Z");
const origin = "https://numt.example";
const configuration = parseSessionSecurityConfiguration({ applicationOrigin: origin, environment: "production" });
const otpKeys = parseAuthenticationOtpKeyring({ activeKeyVersion: "test", encodedKeys: `test:${Buffer.alloc(32, 7).toString("base64")}` });
const csrfKeys = parseCsrfKeyring({ activeKeyVersion: "test", encodedKeys: `test:${Buffer.alloc(32, 8).toString("base64")}` });
const PASSWORD = "correct horse battery staple";

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
const get = (path: string, headers: Record<string, string> = {}) => new Request(`${origin}${path}`, { headers });
const json = async (response: Response) => (await response.json()) as Record<string, unknown>;

async function makeFixture() {
  const temp = createDisposableTestDatabase("numt-password-");
  deployCommittedMigrations(process.cwd(), temp);
  const db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temp.databaseUrl }) });
  await db.tournament.createMany({ data: [{ id: "t1", name: "NUMT 2026 Fall", rounds: 4, format: "6v6" }] });
  await db.user.createMany({
    data: [{ id: "admin-judge" }, { id: "judge" }, { id: "otp-only" }, { id: "disabled", status: "DISABLED", disabledAt: now }],
  });
  await db.userEmail.createMany({
    data: [
      { id: "e1", userId: "admin-judge", displayEmail: "Chair@Example.test", normalizedEmail: "chair@example.test", verifiedAt: now, isPrimary: true },
      { id: "e2", userId: "judge", displayEmail: "judge@example.test", normalizedEmail: "judge@example.test", verifiedAt: now, isPrimary: true },
      { id: "e3", userId: "otp-only", displayEmail: "otp@example.test", normalizedEmail: "otp@example.test", verifiedAt: now, isPrimary: true },
      { id: "e4", userId: "disabled", displayEmail: "disabled@example.test", normalizedEmail: "disabled@example.test", verifiedAt: now, isPrimary: true },
    ],
  });
  await db.tournamentMembership.create({
    data: { userId: "admin-judge", tournamentId: "t1", role: "ADMIN", roleGrants: { create: [{ role: "ADMIN" }, { role: "JUDGE" }] } },
  });
  await db.tournamentMembership.create({
    data: { userId: "judge", tournamentId: "t1", role: "JUDGE", roleGrants: { create: { role: "JUDGE" } } },
  });

  const sessions = createSessionLifecycleService({ database: db });
  const cookieWrites: Array<{ token: string; sessionId: string }> = [];
  const requestSessions = createSessionRequestService({
    lifecycleService: sessions,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeys,
    renewCookie: async () => undefined,
  });
  let rateResult: AuthenticationRateLimitResult = { kind: "ALLOWED" };
  const rateKeys: string[][] = [];
  let currentNow = now;
  const dependencies = {
    database: db,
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
    setSessionCookie: async (token: string, session: { id: string }) => {
      cookieWrites.push({ token, sessionId: session.id });
    },
    createCsrfToken: (sessionId: string) => createSessionCsrfToken(sessionId, csrfKeys),
    createSessionInTransaction,
    revokeSessionInTransaction,
    now: () => currentNow,
  };
  const handlers = createPasswordHttpHandlers(dependencies);

  // The existing email-code handlers, to prove the OTP path is unchanged and still works.
  const challenges = createAuthenticationChallengeLifecycleService({ database: db, getKeyring: () => otpKeys });
  const messages: AuthenticationEmailMessage[] = [];
  const delivery = createAuthenticationEmailDeliveryService({
    database: db,
    challenges,
    getSender: () => ({
      async sendOtp(message) {
        messages.push(message);
        return { kind: "ACCEPTED" as const, providerName: "fake", providerMessageId: "message" };
      },
    }),
  });
  const deferred: Array<() => Promise<void>> = [];
  const otp = createAuthenticationHttpHandlers({
    ...dependencies,
    challenges,
    emailDelivery: delivery,
    sessionRequests: requestSessions,
    defer(task: () => Promise<void>) {
      deferred.push(task);
    },
    clearSessionCookie: async () => undefined,
  });

  return {
    temp,
    db,
    sessions,
    handlers,
    otp,
    messages,
    deferred,
    cookieWrites,
    rateKeys,
    setRate(value: AuthenticationRateLimitResult) {
      rateResult = value;
    },
    setNow(value: Date) {
      currentNow = value;
    },
  };
}
type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function fixture(run: (context: Fixture) => Promise<void>) {
  const context = await makeFixture();
  try {
    await run(context);
  } finally {
    await context.db.$disconnect();
    context.temp.cleanup();
  }
}

async function authenticated(context: Fixture, userId: string, createdAt = now) {
  const session = await context.sessions.createForUser({ userId, now: createdAt });
  return {
    session,
    headers: {
      cookie: `${configuration.cookieName}=${session.token}`,
      "x-numt-csrf": createSessionCsrfToken(session.session.id, csrfKeys),
    },
  };
}

async function setPassword(context: Fixture, userId: string, password = PASSWORD) {
  const { headers } = await authenticated(context, userId);
  const response = await context.handlers.setPassword(post("/api/auth/password", { newPassword: password }, headers));
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  return response;
}

async function authoritySnapshot(context: Fixture) {
  return {
    users: await context.db.user.findMany({ orderBy: { id: "asc" }, select: { id: true, status: true } }),
    emails: await context.db.userEmail.findMany({ orderBy: { id: "asc" }, select: { id: true, userId: true, normalizedEmail: true } }),
    memberships: await context.db.tournamentMembership.findMany({ orderBy: { id: "asc" }, select: { id: true, userId: true, tournamentId: true, role: true } }),
    grants: await context.db.tournamentRoleGrant.findMany({ orderBy: [{ membershipId: "asc" }, { role: "asc" }], select: { membershipId: true, role: true } }),
  };
}

// ---------------------------------------------------------------------------
// Hashing and policy
// ---------------------------------------------------------------------------

test("passwords are stored only as Argon2id PHC strings with the OWASP baseline parameters", async () => {
  assert.equal(passwordHashingAvailable(), true);
  const hash = await hashPassword(PASSWORD);
  assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/u);
  assert.ok(!hash.includes(PASSWORD));
  assert.equal(ARGON2ID_PARAMETERS.memory, 19_456);
  assert.equal(await verifyPassword(PASSWORD, hash), true);
  assert.equal(await verifyPassword(`${PASSWORD} `, hash), false);
  assert.equal(await verifyPassword("Correct horse battery staple", hash), false);
  // Unique salts: the same password never produces the same hash.
  assert.notEqual(await hashPassword(PASSWORD), hash);
  // NFKC: a full-width password verifies the same way it was created.
  const fullWidth = await hashPassword("ｔｒｉａｌｔａｂ ｐａｓｓｐｈｒａｓｅ");
  assert.equal(await verifyPassword("trialtab passphrase", fullWidth), true);
});

test("tampered, truncated, or weakened hashes never verify", async () => {
  const hash = await hashPassword(PASSWORD);
  const tag = hash.slice(hash.lastIndexOf("$") + 1);
  const flipped = `${hash.slice(0, hash.lastIndexOf("$") + 1)}${tag[0] === "A" ? "B" : "A"}${tag.slice(1)}`;
  for (const candidate of [
    flipped,
    hash.slice(0, -4),
    hash.replace("m=19456", "m=1024"),
    hash.replace("$argon2id$", "$argon2i$"),
    hash.replace("t=2", "t=99"),
    PASSWORD,
    "",
  ]) {
    assert.equal(await verifyPassword(PASSWORD, candidate), false, candidate);
  }
  assert.equal(isPasswordHash(hash), true);
  assert.equal(isPasswordHash(hash.replace("m=19456", "m=1024")), false);
});

test("the password policy favors length and refuses obvious choices", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 8);
  assert.equal(passwordPolicyProblem("shortpw"), "TOO_SHORT");
  assert.equal(passwordPolicyProblem("        "), "TOO_SHORT");
  // Eight code points is enough, counted after normalization (not UTF-16 units).
  assert.equal(passwordPolicyProblem("violet42"), null);
  assert.equal(passwordPolicyProblem("紫色的猫在跳舞了"), null);
  assert.equal(passwordPolicyProblem("紫色的猫在跳舞"), "TOO_SHORT");
  for (const common of ["password", "PASSWORD1", "12345678", "qwerty123", "MockTrial", "trialtab"]) {
    assert.equal(passwordPolicyProblem(common), "TOO_COMMON", common);
  }
  assert.equal(passwordPolicyProblem("abababab"), "TOO_COMMON");
  assert.equal(passwordPolicyProblem("            "), "TOO_SHORT");
  assert.equal(passwordPolicyProblem("x".repeat(129)), "TOO_LONG");
  assert.equal(passwordPolicyProblem("Password1234"), "TOO_COMMON");
  assert.equal(passwordPolicyProblem("abababababab"), "TOO_COMMON");
  assert.equal(passwordPolicyProblem("chair@example.test", ["chair@example.test"]), "MATCHES_EMAIL");
  assert.equal(passwordPolicyProblem(PASSWORD, ["chair@example.test"]), null);
  assert.equal(passwordPolicyProblem("mock trial judges rock!"), null);
});

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

test("a configured password signs in to the existing User and rotates any presented session", () =>
  fixture(async (context) => {
    await setPassword(context, "admin-judge");
    const previous = await context.sessions.createForUser({ userId: "admin-judge", now });
    const before = await authoritySnapshot(context);
    const sessionsBefore = await context.db.session.count();

    const response = await context.handlers.signIn(
      post("/api/auth/password/sign-in", { email: "  CHAIR@example.test ", password: PASSWORD }, { cookie: `${configuration.cookieName}=${previous.token}` })
    );
    assert.equal(response.status, 200);
    const body = await json(response);
    assert.deepEqual(Object.keys(body).sort(), ["csrfToken", "ok", "user"]);
    assert.deepEqual(body.user, { id: "admin-judge" });
    assert.equal(await context.db.session.count(), sessionsBefore + 1);
    const latest = context.cookieWrites.at(-1)!;
    assert.equal((await context.db.session.findUniqueOrThrow({ where: { id: latest.sessionId } })).userId, "admin-judge");
    const rotated = await context.db.session.findUniqueOrThrow({ where: { id: previous.session.id } });
    assert.equal(rotated.revokeReason, "SECURITY_ROTATION");
    // No account, email, membership, or role grant was created or changed: ADMIN + JUDGE intact.
    assert.deepEqual(await authoritySnapshot(context), before);
    assert.deepEqual(
      before.grants.map(({ role }) => role).sort(),
      ["ADMIN", "JUDGE", "JUDGE"]
    );
  }));

test("every failed sign-in is one indistinguishable response and creates no session", () =>
  fixture(async (context) => {
    await setPassword(context, "admin-judge");
    const sessionsBefore = await context.db.session.count();
    const attempts = [
      { email: "chair@example.test", password: "wrong password entirely" }, // wrong password
      { email: "nobody@example.test", password: PASSWORD }, // unknown email
      { email: "otp@example.test", password: PASSWORD }, // verified account without a password
      { email: "disabled@example.test", password: PASSWORD }, // disabled account
      { email: "not-an-email", password: PASSWORD }, // invalid syntax
    ];
    const bodies: string[] = [];
    for (const attempt of attempts) {
      const response = await context.handlers.signIn(post("/api/auth/password/sign-in", attempt));
      assert.equal(response.status, 401, attempt.email);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      bodies.push(JSON.stringify(await json(response)));
    }
    assert.deepEqual(new Set(bodies), new Set([JSON.stringify({ error: "INVALID_CREDENTIALS" })]));
    assert.equal(await context.db.session.count(), sessionsBefore);
  }));

test("a disabled account with a correct password is refused generically", () =>
  fixture(async (context) => {
    await setPassword(context, "judge");
    await context.db.user.update({ where: { id: "judge" }, data: { status: "DISABLED", disabledAt: now } });
    const response = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: PASSWORD }));
    assert.equal(response.status, 401);
    assert.deepEqual(await json(response), { error: "INVALID_CREDENTIALS" });
  }));

test("password sign-in is rate limited per network, email, and account and fails closed", () =>
  fixture(async (context) => {
    await setPassword(context, "judge");
    context.rateKeys.length = 0;
    await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: "wrong password entirely" }));
    assert.deepEqual(context.rateKeys.map((keys) => keys.map((key) => key.split(":")[0])), [
      ["password_sign_in_network", "password_sign_in_email"],
      ["password_sign_in_user"],
    ]);
    context.setRate({ kind: "DENIED" });
    const limited = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: PASSWORD }));
    assert.equal(limited.status, 429);
    assert.deepEqual(await json(limited), { error: "RATE_LIMITED" });
    context.setRate({ kind: "UNAVAILABLE" });
    const unavailable = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: PASSWORD }));
    assert.equal(unavailable.status, 503);
    // Production policies exist for every new scope and are stricter than the email-code limits.
    for (const scope of ["PASSWORD_SIGN_IN_NETWORK", "PASSWORD_SIGN_IN_EMAIL", "PASSWORD_SIGN_IN_USER", "PASSWORD_CHANGE_NETWORK", "PASSWORD_CHANGE_USER"] as const) {
      assert.ok(AUTHENTICATION_RATE_LIMIT_POLICIES[scope].limit <= 30, scope);
    }
    assert.ok(AUTHENTICATION_RATE_LIMIT_POLICIES.PASSWORD_SIGN_IN_EMAIL.limit <= 10);
  }));

test("sign-in rejects cross-site, malformed, and oversized requests before any lookup", () =>
  fixture(async (context) => {
    const crossSite = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: PASSWORD }, { "sec-fetch-site": "cross-site" }));
    assert.equal(crossSite.status, 403);
    const wrongOrigin = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: PASSWORD }, { origin: "https://evil.example" }));
    assert.equal(wrongOrigin.status, 403);
    const extra = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: PASSWORD, role: "ADMIN" }));
    assert.equal(extra.status, 400);
    const huge = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: "x".repeat(300) }));
    assert.equal(huge.status, 400);
    assert.equal(context.rateKeys.length, 0);
  }));

// ---------------------------------------------------------------------------
// Enrollment, change, and reset
// ---------------------------------------------------------------------------

test("a recently verified account sets a password without bootstrap and keeps every role", () =>
  fixture(async (context) => {
    const before = await authoritySnapshot(context);
    const { session, headers } = await authenticated(context, "admin-judge");
    const other = await context.sessions.createForUser({ userId: "admin-judge", now });
    const unrelated = await context.sessions.createForUser({ userId: "judge", now });

    const statusBefore = await json(await context.handlers.status(get("/api/auth/password", { cookie: headers.cookie })));
    assert.deepEqual(statusBefore, { hasPassword: false, recentAuthentication: true, email: "Chair@Example.test" });

    const response = await context.handlers.setPassword(post("/api/auth/password", { newPassword: PASSWORD }, headers));
    assert.equal(response.status, 200);
    const stored = await context.db.userPassword.findUniqueOrThrow({ where: { userId: "admin-judge" } });
    assert.match(stored.passwordHash, /^\$argon2id\$/u);
    assert.ok(!stored.passwordHash.includes(PASSWORD));
    // Every device of this account is signed out; this device gets a fresh session.
    for (const id of [session.session.id, other.session.id]) {
      assert.equal((await context.db.session.findUniqueOrThrow({ where: { id } })).revokeReason, "SECURITY_ROTATION");
    }
    assert.equal((await context.db.session.findUniqueOrThrow({ where: { id: unrelated.session.id } })).revokedAt, null);
    const fresh = context.cookieWrites.at(-1)!;
    assert.equal((await context.db.session.findUniqueOrThrow({ where: { id: fresh.sessionId } })).revokedAt, null);
    assert.deepEqual(await authoritySnapshot(context), before);

    const statusAfter = await json(
      await context.handlers.status(get("/api/auth/password", { cookie: `${configuration.cookieName}=${fresh.token}` }))
    );
    assert.equal(statusAfter.hasPassword, true);
  }));

test("an older session needs recent verification or the current password", () =>
  fixture(async (context) => {
    const stale = new Date(now.getTime() - PASSWORD_RECENT_AUTHENTICATION_MS - 1);
    const old = await authenticated(context, "judge", stale);
    const refused = await context.handlers.setPassword(post("/api/auth/password", { newPassword: PASSWORD }, old.headers));
    assert.equal(refused.status, 401);
    assert.deepEqual(await json(refused), { error: "REAUTHENTICATION_REQUIRED" });
    assert.equal(await context.db.userPassword.count(), 0);
    // A current password cannot stand in for verification when no password exists yet.
    const guessed = await context.handlers.setPassword(post("/api/auth/password", { newPassword: PASSWORD, currentPassword: PASSWORD }, old.headers));
    assert.equal(guessed.status, 401);
    assert.equal(await context.db.userPassword.count(), 0);

    await setPassword(context, "judge");
    const later = await authenticated(context, "judge", stale);
    const wrong = await context.handlers.setPassword(post("/api/auth/password", { newPassword: "a brand new passphrase", currentPassword: "not my password" }, later.headers));
    assert.equal(wrong.status, 401);
    assert.deepEqual(await json(wrong), { error: "INVALID_CURRENT_PASSWORD" });
    const missing = await context.handlers.setPassword(post("/api/auth/password", { newPassword: "a brand new passphrase" }, later.headers));
    assert.deepEqual(await json(missing), { error: "REAUTHENTICATION_REQUIRED" });
    const changed = await context.handlers.setPassword(post("/api/auth/password", { newPassword: "a brand new passphrase", currentPassword: PASSWORD }, later.headers));
    assert.equal(changed.status, 200);

    // The old password stops working; the new one works.
    const oldPassword = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: PASSWORD }));
    assert.equal(oldPassword.status, 401);
    const newPassword = await context.handlers.signIn(post("/api/auth/password/sign-in", { email: "judge@example.test", password: "a brand new passphrase" }));
    assert.equal(newPassword.status, 200);
  }));

test("forgot password: a single-use email code session resets it and signs out every other device", () =>
  fixture(async (context) => {
    await setPassword(context, "judge");
    const stolen = await context.sessions.createForUser({ userId: "judge", now });

    // Request and verify a sign-in code exactly as the login page does.
    context.setNow(new Date(now.getTime() + 60_000));
    const requested = await context.otp.requestChallenge(post("/api/auth/challenges", { email: "judge@example.test" }));
    assert.equal(requested.status, 202);
    const { selector } = await json(requested);
    await context.deferred.shift()!();
    const code = context.messages.at(-1)!.text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/u)![0];
    const verified = await context.otp.verifyChallenge(post("/api/auth/challenges/verify", { selector, otp: code }));
    assert.equal(verified.status, 200);
    const reused = await context.otp.verifyChallenge(post("/api/auth/challenges/verify", { selector, otp: code }));
    assert.equal(reused.status, 401, "the reset code is single-use");
    const tampered = await context.otp.verifyChallenge(post("/api/auth/challenges/verify", { selector, otp: code.replace(/.$/u, code.endsWith("A") ? "B" : "A") }));
    assert.equal(tampered.status, 401);

    const resetSession = context.cookieWrites.at(-1)!;
    const resetHeaders = {
      cookie: `${configuration.cookieName}=${resetSession.token}`,
      "x-numt-csrf": createSessionCsrfToken(resetSession.sessionId, csrfKeys),
    };
    // The fresh code session may replace the password without knowing the old one.
    const reset = await context.handlers.setPassword(post("/api/auth/password", { newPassword: "after the reset phrase" }, resetHeaders));
    assert.equal(reset.status, 200);
    assert.equal((await context.db.session.findUniqueOrThrow({ where: { id: stolen.session.id } })).revokeReason, "SECURITY_ROTATION");
    assert.equal((await context.db.session.findUniqueOrThrow({ where: { id: resetSession.sessionId } })).revokeReason, "SECURITY_ROTATION");

    // The reset session's code cannot be replayed into another reset after it expires either.
    context.setNow(new Date(now.getTime() + 60_000 + PASSWORD_RECENT_AUTHENTICATION_MS + 60_000));
    const expired = await context.otp.verifyChallenge(post("/api/auth/challenges/verify", { selector, otp: code }));
    assert.equal(expired.status, 401);
  }));

test("email-code sign-in keeps working for accounts with and without passwords", () =>
  fixture(async (context) => {
    await setPassword(context, "judge");
    for (const email of ["judge@example.test", "otp@example.test"]) {
      const requested = await context.otp.requestChallenge(post("/api/auth/challenges", { email }));
      const { selector } = await json(requested);
      await context.deferred.shift()!();
      const code = context.messages.at(-1)!.text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}/u)![0];
      const verified = await context.otp.verifyChallenge(post("/api/auth/challenges/verify", { selector, otp: code }));
      assert.equal(verified.status, 200, email);
    }
  }));

test("password changes require a valid session and CSRF token and reject weak passwords", () =>
  fixture(async (context) => {
    const anonymous = await context.handlers.setPassword(post("/api/auth/password", { newPassword: PASSWORD }));
    assert.equal(anonymous.status, 401);
    const { headers } = await authenticated(context, "judge");
    const badCsrf = await context.handlers.setPassword(post("/api/auth/password", { newPassword: PASSWORD }, { ...headers, "x-numt-csrf": "wrong" }));
    assert.equal(badCsrf.status, 403);
    const weak = await context.handlers.setPassword(post("/api/auth/password", { newPassword: "password1234" }, headers));
    assert.equal(weak.status, 400);
    assert.deepEqual(await json(weak), { error: "PASSWORD_REJECTED", reason: "TOO_COMMON" });
    const own = await context.handlers.setPassword(post("/api/auth/password", { newPassword: "judge@example.test" }, headers));
    assert.deepEqual(await json(own), { error: "PASSWORD_REJECTED", reason: "MATCHES_EMAIL" });
    const extra = await context.handlers.setPassword(post("/api/auth/password", { newPassword: PASSWORD, userId: "admin-judge" }, headers));
    assert.equal(extra.status, 400);
    assert.equal(await context.db.userPassword.count(), 0);
    const anonymousStatus = await context.handlers.status(get("/api/auth/password"));
    assert.equal(anonymousStatus.status, 401);
  }));

test("the database refuses plaintext and the routes are wired to the shared handlers", () =>
  fixture(async (context) => {
    await assert.rejects(
      context.db.userPassword.create({ data: { userId: "judge", passwordHash: PASSWORD } })
    );
    const routes = readFileSync("app/api/auth/password/route.ts", "utf8");
    assert.match(routes, /export const GET = handlePasswordStatus;/u);
    assert.match(routes, /export const POST = handlePasswordChange;/u);
    assert.match(readFileSync("app/api/auth/password/sign-in/route.ts", "utf8"), /export const POST = handlePasswordSignIn;/u);
    // Never logs secrets.
    for (const path of ["lib/identity/password.ts", "lib/identity/password-http.ts", "lib/identity/password-entry-client.ts"]) {
      assert.doesNotMatch(readFileSync(path, "utf8"), /console\./u, path);
    }
  }));
