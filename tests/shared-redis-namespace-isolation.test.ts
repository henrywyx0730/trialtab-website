// Official and public Beta share one Upstash Redis database (Free plan: one
// database per account). Redis holds only authentication rate-limit counters;
// OTP challenges, attempt counters, sessions, activation credentials and
// replay state live in each mode's own PostgreSQL database. These tests prove
// that the shared counters cannot collide or be mutated across modes, that no
// unprefixed or wrong-mode namespace is ever used, and that the fixed-window
// TTL and fail-closed behavior hold for both modes.
import assert from "node:assert/strict";
import test from "node:test";

import {
  authenticationRateLimitKey,
  type AuthenticationRateLimitScope,
} from "../lib/identity/authentication-rate-limit";
import {
  AUTHENTICATION_RATE_LIMIT_POLICIES,
  createConfiguredProductionAuthenticationRateLimitBoundary,
  createUpstashAuthenticationRateLimiter,
} from "../lib/identity/upstash-authentication-rate-limit";

const redisUrl = "https://shared-free.upstash.io";
const sharedToken = "shared-upstash-token";
const OFFICIAL_NAMESPACE = "trialtab:auth:v1:official";
const PUBLIC_BETA_NAMESPACE = "trialtab:auth:v1:public:beta";
const STAGING_NAMESPACE = "trialtab:auth:v1:beta";

const SCOPES = Object.keys(
  AUTHENTICATION_RATE_LIMIT_POLICIES
) as AuthenticationRateLimitScope[];

// One shared Redis keyspace with a controllable clock. It executes the same
// fixed-window semantics as the adapter's Lua script (INCR, then PEXPIRE only
// when the counter was created) and records every command it receives.
function sharedRedis() {
  let nowMs = Date.parse("2026-11-12T15:00:00Z");
  const store = new Map<string, { count: number; expiresAtMs: number }>();
  const requests: Array<{ keys: string[]; script: string; args: number[] }> = [];

  const fetchImplementation = async (
    _input: string | URL | Request,
    init?: RequestInit
  ) => {
    const body = JSON.parse(String(init?.body)) as string[];
    assert.equal(body[0], "EVAL");
    const keyCount = Number(body[2]);
    const keys = body.slice(3, 3 + keyCount);
    const args = body.slice(3 + keyCount).map(Number);
    requests.push({ keys, script: body[1], args });
    let denied = false;
    keys.forEach((key, index) => {
      const limit = args[index * 2];
      const windowMs = args[index * 2 + 1];
      const current = store.get(key);
      const live = current && current.expiresAtMs > nowMs ? current : undefined;
      const next = live
        ? { ...live, count: live.count + 1 }
        : { count: 1, expiresAtMs: nowMs + windowMs };
      store.set(key, next);
      if (next.count > limit) denied = true;
    });
    return Response.json({ result: denied ? 0 : 1 });
  };

  return {
    fetchImplementation,
    requests,
    store,
    advance(ms: number) {
      nowMs += ms;
    },
  };
}

function deployedEnvironment(mode: "official" | "beta", namespace: string) {
  const origin = mode === "official" ? "https://trialtab.org" : "https://beta.trialtab.org";
  return {
    VERCEL: "1",
    VERCEL_ENV: "production",
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
    NUMT_AUTH_TRUSTED_NETWORK_PROVIDER: "vercel",
    NUMT_AUTH_REDIS_REST_URL: redisUrl,
    NUMT_AUTH_REDIS_REST_TOKEN: sharedToken,
    NUMT_AUTH_RATE_LIMIT_NAMESPACE: namespace,
    TRIALTAB_APPLICATION_MODE: mode,
    TRIALTAB_DATA_PARTITION: mode,
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: mode,
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://trialtab.org",
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.trialtab.org",
    NUMT_PUBLIC_APP_ORIGIN: origin,
  };
}

const request = new Request("https://trialtab.org/api/auth/challenges", {
  headers: { "x-vercel-forwarded-for": "198.51.100.7" },
});

test("identical identifiers in Official and Beta produce disjoint Redis keys and independent limits", async () => {
  const redis = sharedRedis();
  const official = createConfiguredProductionAuthenticationRateLimitBoundary(
    deployedEnvironment("official", OFFICIAL_NAMESPACE),
    redis.fetchImplementation
  );
  const beta = createConfiguredProductionAuthenticationRateLimitBoundary(
    deployedEnvironment("beta", PUBLIC_BETA_NAMESPACE),
    redis.fetchImplementation
  );
  assert.equal(official.trustedNetworkKey(request), "198.51.100.7");
  assert.equal(beta.trustedNetworkKey(request), "198.51.100.7");

  // Same email, same network, same selector, same user ID in both modes.
  const keys = [
    authenticationRateLimitKey("CHALLENGE_NETWORK", "198.51.100.7"),
    authenticationRateLimitKey("CHALLENGE_EMAIL", "judge@example.test"),
  ];
  const now = new Date("2026-11-12T15:00:00Z");
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    assert.deepEqual(await official.limiter.check({ keys, now }), { kind: "ALLOWED" });
  }
  assert.deepEqual(await official.limiter.check({ keys, now }), { kind: "DENIED" });

  // Exhausting Official's CHALLENGE_EMAIL budget leaves Beta untouched.
  assert.deepEqual(await beta.limiter.check({ keys, now }), { kind: "ALLOWED" });

  const officialKeys = redis.requests.slice(0, 6).flatMap(({ keys: sent }) => sent);
  const betaKeys = redis.requests.slice(6).flatMap(({ keys: sent }) => sent);
  assert.ok(officialKeys.every((key) => key.startsWith(`${OFFICIAL_NAMESPACE}:`)));
  assert.ok(betaKeys.every((key) => key.startsWith(`${PUBLIC_BETA_NAMESPACE}:`)));
  assert.equal(officialKeys.some((key) => betaKeys.includes(key)), false);
  assert.equal(redis.store.get(`${OFFICIAL_NAMESPACE}:${keys[1]}`)?.count, 6);
  assert.equal(redis.store.get(`${PUBLIC_BETA_NAMESPACE}:${keys[1]}`)?.count, 1);

  // Raw identifiers never reach Redis in either mode.
  const serialized = JSON.stringify(redis.requests);
  assert.doesNotMatch(serialized, /judge@example|198\.51\.100\.7/);
});

test("every scope and identifier maps to a distinct key per namespace, even for adversarial namespace pairs", () => {
  const values = [
    "judge@example.test",
    "JUDGE@example.test",
    "198.51.100.7",
    "2001:db8::1",
    "selector-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "user_cmvliel7v0000lqzlict2tcov",
    "000000",
  ];
  const namespacePairs: Array<[string, string]> = [
    [OFFICIAL_NAMESPACE, PUBLIC_BETA_NAMESPACE],
    [OFFICIAL_NAMESPACE, STAGING_NAMESPACE],
    // A Beta namespace that extends the Official namespace still cannot collide:
    // the suffix after a namespace is always exactly "<scope>:<43-char digest>".
    ["t:official", "t:official:challenge_email:beta"],
    ["t:official", "t:official:beta"],
  ];
  for (const [first, second] of namespacePairs) {
    const firstKeys = new Set<string>();
    const secondKeys = new Set<string>();
    for (const scope of SCOPES) {
      for (const value of values) {
        const key = authenticationRateLimitKey(scope, value);
        assert.match(key, /^[a-z_]+:[A-Za-z0-9_-]{43}$/);
        firstKeys.add(`${first}:${key}`);
        secondKeys.add(`${second}:${key}`);
      }
    }
    assert.equal(firstKeys.size, SCOPES.length * values.length);
    assert.equal([...firstKeys].some((key) => secondKeys.has(key)), false, `${first} vs ${second}`);
  }
  // Public Beta and the soon-retired staging deployment stay distinct too.
  assert.notEqual(PUBLIC_BETA_NAMESPACE, STAGING_NAMESPACE);
});

test("deployed namespaces are bound to their own mode with no unprefixed or cross-mode fallback", async () => {
  const redis = sharedRedis();
  const refused: Array<[mode: "official" | "beta", namespace: string | undefined]> = [
    ["official", undefined],
    ["official", ""],
    ["official", "trialtab:auth:v1"],
    ["official", PUBLIC_BETA_NAMESPACE],
    ["official", STAGING_NAMESPACE],
    ["official", `${OFFICIAL_NAMESPACE}:beta`],
    ["beta", undefined],
    ["beta", "trialtab:auth:v1"],
    ["beta", OFFICIAL_NAMESPACE],
    ["beta", `${PUBLIC_BETA_NAMESPACE}:official`],
    ["beta", "TRIALTAB:AUTH:V1:BETA"],
  ];
  for (const [mode, namespace] of refused) {
    const boundary = createConfiguredProductionAuthenticationRateLimitBoundary(
      { ...deployedEnvironment(mode, "unused"), NUMT_AUTH_RATE_LIMIT_NAMESPACE: namespace },
      redis.fetchImplementation
    );
    assert.equal(boundary.trustedNetworkKey(request), null, `${mode} ${namespace}`);
    assert.deepEqual(
      await boundary.limiter.check({
        keys: [authenticationRateLimitKey("CHALLENGE_NETWORK", "198.51.100.7")],
        now: new Date(),
      }),
      { kind: "UNAVAILABLE" },
      `${mode} ${namespace}`
    );
  }
  // Refused configurations never send a command to the shared database.
  assert.equal(redis.requests.length, 0);
});

test("the only Redis command is one EVAL that increments and expires the caller's own keys", async () => {
  const redis = sharedRedis();
  const limiter = createUpstashAuthenticationRateLimiter({
    restUrl: redisUrl,
    token: sharedToken,
    namespace: OFFICIAL_NAMESPACE,
    fetchImplementation: redis.fetchImplementation,
  });
  const keys = SCOPES.slice(0, 8).map((scope) => authenticationRateLimitKey(scope, "x"));
  assert.deepEqual(await limiter.check({ keys, now: new Date() }), { kind: "ALLOWED" });
  assert.equal(redis.requests.length, 1);
  const [{ script, keys: sent, args }] = redis.requests;

  // The script touches only KEYS passed to it: no scanning, deletion,
  // overwrites, reads of other keys, or administrative commands.
  const commands = [...script.matchAll(/redis\.call\("([A-Z]+)"/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(commands)].sort(), ["INCR", "PEXPIRE"]);
  const redisUsages = [...script.matchAll(/redis\.\w+\([^)]*\)/g)].map((match) => match[0]);
  assert.deepEqual(redisUsages, [
    'redis.call("INCR", key)',
    'redis.call("PEXPIRE", key, window_ms)',
  ]);
  // Keys come only from the script's KEYS array, never from ARGV or a scan.
  assert.match(script, /for index, key in ipairs\(KEYS\) do/);
  assert.match(script, /if count == 1 then\s+redis\.call\("PEXPIRE", key, window_ms\)/);
  assert.ok(sent.every((key) => key.startsWith(`${OFFICIAL_NAMESPACE}:`)));

  // Each key carries its scope's own limit and a ten-minute window.
  keys.forEach((key, index) => {
    const scope = SCOPES[index];
    assert.equal(args[index * 2], AUTHENTICATION_RATE_LIMIT_POLICIES[scope].limit, scope);
    assert.equal(args[index * 2 + 1], 10 * 60 * 1000, scope);
  });

  // More than eight keys, or a key that is not a scoped digest, is refused
  // before any command is sent.
  const tooMany = SCOPES.slice(0, 9).map((scope) => authenticationRateLimitKey(scope, "x"));
  assert.deepEqual(await limiter.check({ keys: tooMany, now: new Date() }), { kind: "UNAVAILABLE" });
  assert.deepEqual(
    await limiter.check({ keys: [`../${PUBLIC_BETA_NAMESPACE}:challenge_email:x`], now: new Date() }),
    { kind: "UNAVAILABLE" }
  );
  assert.equal(redis.requests.length, 1);
});

test("fixed ten-minute windows expire independently per mode and are not extended by further hits", async () => {
  const redis = sharedRedis();
  const make = (namespace: string) =>
    createUpstashAuthenticationRateLimiter({
      restUrl: redisUrl,
      token: sharedToken,
      namespace,
      fetchImplementation: redis.fetchImplementation,
    });
  const official = make(OFFICIAL_NAMESPACE);
  const beta = make(PUBLIC_BETA_NAMESPACE);
  const keys = [authenticationRateLimitKey("VERIFY_SELECTOR", "same-selector")];
  const now = new Date();

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    assert.deepEqual(await official.check({ keys, now }), { kind: "ALLOWED" });
  }
  assert.deepEqual(await official.check({ keys, now }), { kind: "DENIED" });

  redis.advance(9 * 60 * 1000);
  // Denied hits inside the window do not push the expiry out.
  assert.deepEqual(await official.check({ keys, now }), { kind: "DENIED" });
  assert.deepEqual(await beta.check({ keys, now }), { kind: "ALLOWED" });

  redis.advance(60 * 1000);
  assert.deepEqual(await official.check({ keys, now }), { kind: "ALLOWED" });
  assert.equal(redis.store.get(`${OFFICIAL_NAMESPACE}:${keys[0]}`)?.count, 1);
  // Beta's window started at minute 9, so it is still running.
  assert.equal(redis.store.get(`${PUBLIC_BETA_NAMESPACE}:${keys[0]}`)?.count, 1);
});

test("a shared-Redis outage or quota refusal fails closed in both modes", async () => {
  const outages: Array<() => Promise<Response>> = [
    async () => {
      throw new TypeError("fetch failed");
    },
    async () => new Response("quota exceeded", { status: 429 }),
    async () => Response.json({ error: "ERR max requests limit exceeded" }),
    async () => Response.json({ error: "OOM command not allowed" }),
  ];
  for (const fetchImplementation of outages) {
    for (const [mode, namespace] of [
      ["official", OFFICIAL_NAMESPACE],
      ["beta", PUBLIC_BETA_NAMESPACE],
    ] as const) {
      const boundary = createConfiguredProductionAuthenticationRateLimitBoundary(
        deployedEnvironment(mode, namespace),
        fetchImplementation
      );
      assert.deepEqual(
        await boundary.limiter.check({
          keys: [authenticationRateLimitKey("CHALLENGE_EMAIL", "judge@example.test")],
          now: new Date(),
        }),
        { kind: "UNAVAILABLE" },
        mode
      );
    }
  }
});
