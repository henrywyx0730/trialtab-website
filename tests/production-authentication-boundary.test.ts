import assert from "node:assert/strict";
import test from "node:test";

import {
  authenticationRateLimitKey,
  createAuthenticationRateLimitBoundary,
} from "../lib/identity/authentication-rate-limit";
import {
  AUTHENTICATION_RATE_LIMIT_POLICIES,
  createConfiguredProductionAuthenticationRateLimitBoundary,
  createUpstashAuthenticationRateLimiter,
} from "../lib/identity/upstash-authentication-rate-limit";
import {
  canonicalizeClientIpAddress,
  createCloudflareTrustedNetworkKeyResolver,
  createVercelTrustedNetworkKeyResolver,
} from "../lib/identity/trusted-proxy-network";
import { legacyLoginDeploymentResponse } from "../lib/identity/legacy-login-deployment";

const redisUrl = "https://example-rate-limit.upstash.io";
const redisToken = "test-upstash-token";
const namespace = "trialtab:test:auth:v1";
const proxySecret = Buffer.alloc(32, 7).toString("base64url");

type RedisState = Map<string, { count: number; ttl: number }>;

function atomicEvalTransport(state: RedisState = new Map()) {
  let queue = Promise.resolve();
  const requests: Array<{ url: string; body: unknown; authorization: string | null }> = [];

  const fetchImplementation = async (
    input: string | URL | Request,
    init?: RequestInit
  ) => {
    let release: () => void = () => undefined;
    const previous = queue;
    queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const body = JSON.parse(String(init?.body)) as unknown[];
      requests.push({
        url: String(input),
        body,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      assert.equal(body[0], "EVAL");
      const keyCount = Number(body[2]);
      const keys = body.slice(3, 3 + keyCount) as string[];
      const arguments_ = body.slice(3 + keyCount).map(Number);
      let denied = false;
      for (let index = 0; index < keys.length; index += 1) {
        const limit = arguments_[index * 2];
        const ttl = arguments_[index * 2 + 1];
        const current = state.get(keys[index]) ?? { count: 0, ttl };
        current.count += 1;
        current.ttl = ttl;
        state.set(keys[index], current);
        if (current.count > limit) denied = true;
      }
      return new Response(JSON.stringify({ result: denied ? 0 : 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } finally {
      release();
    }
  };

  return { fetchImplementation, requests, state };
}

function trustedRequest(
  address: string,
  secret = proxySecret,
  extraHeaders: HeadersInit = {}
) {
  return new Request("https://staging.trialtab.org/api/auth/challenges", {
    headers: {
      "cf-connecting-ip": address,
      "x-trialtab-proxy-secret": secret,
      ...extraHeaders,
    },
  });
}

test("production policy covers every established authentication scope", () => {
  assert.deepEqual(Object.keys(AUTHENTICATION_RATE_LIMIT_POLICIES).sort(), [
    "ACTIVATION_ACCEPT_CREDENTIAL",
    "ACTIVATION_ACCEPT_NETWORK",
    "ACTIVATION_CLAIM_CREDENTIAL",
    "ACTIVATION_CLAIM_NETWORK",
    "ACTIVATION_CLAIM_USER",
    "ACTIVATION_COMPLETE_CREDENTIAL",
    "ACTIVATION_COMPLETE_NETWORK",
    "ACTIVATION_COMPLETE_SELECTOR",
    "ACTIVATION_ESTABLISHMENT_CREDENTIAL",
    "ACTIVATION_ESTABLISHMENT_EMAIL",
    "ACTIVATION_ESTABLISHMENT_NETWORK",
    "ACTIVATION_PREVIEW_CREDENTIAL",
    "ACTIVATION_PREVIEW_NETWORK",
    "BOOTSTRAP_CHALLENGE_NETWORK",
    "BOOTSTRAP_COMPLETE_GRANT",
    "BOOTSTRAP_COMPLETE_NETWORK",
    "BOOTSTRAP_COMPLETE_SELECTOR",
    "BOOTSTRAP_GRANT",
    "CHALLENGE_EMAIL",
    "CHALLENGE_NETWORK",
    "PASSWORD_CHANGE_NETWORK",
    "PASSWORD_CHANGE_USER",
    "PASSWORD_SIGN_IN_EMAIL",
    "PASSWORD_SIGN_IN_NETWORK",
    "PASSWORD_SIGN_IN_USER",
    "VERIFY_NETWORK",
    "VERIFY_SELECTOR",
    "VERIFY_USER",
  ]);
});

test("Upstash checks all hashed scopes in one atomic EVAL and denies concurrent excess", async () => {
  const transport = atomicEvalTransport();
  const limiter = createUpstashAuthenticationRateLimiter({
    restUrl: redisUrl,
    token: redisToken,
    namespace,
    fetchImplementation: transport.fetchImplementation,
  });
  const keys = [
    authenticationRateLimitKey("CHALLENGE_NETWORK", "203.0.113.10"),
    authenticationRateLimitKey("CHALLENGE_EMAIL", "person@example.test"),
  ];

  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      limiter.check({ keys, now: new Date("2026-10-18T12:00:00Z") })
    )
  );

  assert.equal(results.filter(({ kind }) => kind === "ALLOWED").length, 5);
  assert.equal(results.filter(({ kind }) => kind === "DENIED").length, 1);
  assert.equal(transport.requests.length, 6);
  for (const request of transport.requests) {
    assert.equal(request.url, redisUrl);
    assert.equal(request.authorization, `Bearer ${redisToken}`);
    const serialized = JSON.stringify(request.body);
    assert.doesNotMatch(serialized, /person@example|203\.0\.113\.10/);
    assert.match(serialized, /EVAL/);
  }
  const counts = [...transport.state.values()].map(({ count }) => count);
  assert.deepEqual(counts, [6, 6]);
});

test("Upstash failures, timeouts, malformed replies, and invalid keys fail closed", async () => {
  const key = authenticationRateLimitKey("VERIFY_SELECTOR", "selector");
  const cases: Array<() => Promise<Response>> = [
    async () => {
      throw new Error("network unavailable");
    },
    async () => new Response("{}", { status: 503 }),
    async () => Response.json({ error: "provider error" }),
    async () => Response.json({ result: "1" }),
    async () => Response.json({ result: 2 }),
    async () => Response.json({ result: 1, extra: true }),
    async () => new Response("not-json"),
  ];

  for (const fetchImplementation of cases) {
    const limiter = createUpstashAuthenticationRateLimiter({
      restUrl: redisUrl,
      token: redisToken,
      namespace,
      fetchImplementation,
    });
    assert.deepEqual(await limiter.check({ keys: [key], now: new Date() }), {
      kind: "UNAVAILABLE",
    });
  }

  const timeoutLimiter = createUpstashAuthenticationRateLimiter({
    restUrl: redisUrl,
    token: redisToken,
    namespace,
    timeoutMs: 10,
    fetchImplementation: async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError"))
        );
      }),
  });
  assert.deepEqual(
    await timeoutLimiter.check({ keys: [key], now: new Date() }),
    { kind: "UNAVAILABLE" }
  );

  const transport = atomicEvalTransport();
  const strictLimiter = createUpstashAuthenticationRateLimiter({
    restUrl: redisUrl,
    token: redisToken,
    namespace,
    fetchImplementation: transport.fetchImplementation,
  });
  assert.deepEqual(
    await strictLimiter.check({ keys: ["verify_selector:raw-secret"], now: new Date() }),
    { kind: "UNAVAILABLE" }
  );
  assert.equal(transport.requests.length, 0);
});

test("trusted Cloudflare identity requires the edge secret and canonicalizes IP addresses", () => {
  const resolver = createCloudflareTrustedNetworkKeyResolver({ proxySecret });

  assert.equal(resolver(trustedRequest("203.0.113.10")), "203.0.113.10");
  assert.equal(
    resolver(trustedRequest("2001:0DB8:0:0:0:0:0:1")),
    "2001:db8::1"
  );
  assert.equal(
    canonicalizeClientIpAddress("::ffff:192.0.2.128"),
    "::ffff:c000:280"
  );
  assert.equal(canonicalizeClientIpAddress("192.168.001.1"), null);
  assert.equal(canonicalizeClientIpAddress(" 203.0.113.10"), null);
  assert.equal(canonicalizeClientIpAddress("203.0.113.10 "), null);

  assert.equal(resolver(trustedRequest("203.0.113.10", "wrong")), null);
  assert.equal(
    resolver(
      new Request("https://staging.trialtab.org", {
        headers: { "x-forwarded-for": "203.0.113.10" },
      })
    ),
    null
  );
  assert.equal(
    resolver(
      new Request("https://staging.trialtab.org", {
        headers: { "x-trialtab-proxy-secret": proxySecret },
      })
    ),
    null
  );

  for (const invalid of [
    "203.0.113.10, 198.51.100.2",
    "203.0.113.999",
    "[2001:db8::1]",
    "2001:db8::1%eth0",
    "not-an-ip",
  ]) {
    assert.equal(resolver(trustedRequest(invalid)), null);
  }

  const duplicateSecretHeaders = new Headers({
    "cf-connecting-ip": "203.0.113.10",
  });
  duplicateSecretHeaders.append("x-trialtab-proxy-secret", proxySecret);
  duplicateSecretHeaders.append("x-trialtab-proxy-secret", proxySecret);
  assert.equal(
    resolver(
      new Request("https://staging.trialtab.org", {
        headers: duplicateSecretHeaders,
      })
    ),
    null
  );
});

test("trusted Vercel identity accepts only one canonical Vercel-provided address", () => {
  const resolver = createVercelTrustedNetworkKeyResolver();
  const request = (headers: HeadersInit) =>
    new Request("https://staging.trialtab.org/api/auth/challenges", { headers });

  assert.equal(
    resolver(request({ "x-vercel-forwarded-for": "203.0.113.10" })),
    "203.0.113.10"
  );
  assert.equal(
    resolver(request({ "x-vercel-forwarded-for": "2001:0DB8::1" })),
    "2001:db8::1"
  );
  const untrustedHeaders: HeadersInit[] = [
    {},
    { "x-forwarded-for": "203.0.113.10" },
    { "cf-connecting-ip": "203.0.113.10" },
    { "x-real-ip": "203.0.113.10" },
    { "x-vercel-forwarded-for": "203.0.113.10, 198.51.100.2" },
    { "x-vercel-forwarded-for": "not-an-ip" },
  ];
  for (const headers of untrustedHeaders) {
    assert.equal(resolver(request(headers)), null);
  }
});

test("production configuration is complete-or-unavailable and development bypass stays explicit", async () => {
  const transport = atomicEvalTransport();
  const configured = createConfiguredProductionAuthenticationRateLimitBoundary(
    {
      NUMT_AUTH_REDIS_REST_URL: redisUrl,
      NUMT_AUTH_REDIS_REST_TOKEN: redisToken,
      NUMT_AUTH_RATE_LIMIT_NAMESPACE: namespace,
      NUMT_AUTH_TRUSTED_PROXY_SECRET: proxySecret,
    },
    transport.fetchImplementation
  );
  assert.equal(
    configured.trustedNetworkKey(trustedRequest("198.51.100.7")),
    "198.51.100.7"
  );
  assert.deepEqual(
    await configured.limiter.check({
      keys: [authenticationRateLimitKey("CHALLENGE_NETWORK", "198.51.100.7")],
      now: new Date(),
    }),
    { kind: "ALLOWED" }
  );

  for (const missing of [
    {},
    { NUMT_AUTH_REDIS_REST_URL: redisUrl },
    {
      NUMT_AUTH_REDIS_REST_URL: redisUrl,
      NUMT_AUTH_REDIS_REST_TOKEN: redisToken,
      NUMT_AUTH_RATE_LIMIT_NAMESPACE: namespace,
    },
  ]) {
    const unavailable = createConfiguredProductionAuthenticationRateLimitBoundary(
      missing,
      transport.fetchImplementation
    );
    assert.equal(unavailable.trustedNetworkKey(trustedRequest("198.51.100.7")), null);
    assert.deepEqual(
      await unavailable.limiter.check({ keys: [], now: new Date() }),
      { kind: "UNAVAILABLE" }
    );
  }

  const development = createAuthenticationRateLimitBoundary({
    environment: "development",
    developmentBypass: "true",
  });
  assert.equal(development.trustedNetworkKey(new Request("http://127.0.0.1")), "development-local");
  assert.deepEqual(
    await development.limiter.check({ keys: [], now: new Date() }),
    { kind: "ALLOWED" }
  );
});

test("Vercel production rate limiting requires verified Vercel runtime markers", async () => {
  const transport = atomicEvalTransport();
  const complete = {
    VERCEL: "1",
    VERCEL_ENV: "production",
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
    NUMT_AUTH_TRUSTED_NETWORK_PROVIDER: "vercel",
    NUMT_AUTH_REDIS_REST_URL: redisUrl,
    NUMT_AUTH_REDIS_REST_TOKEN: redisToken,
    NUMT_AUTH_RATE_LIMIT_NAMESPACE: `${namespace}:official`,
    TRIALTAB_APPLICATION_MODE: "official",
    TRIALTAB_DATA_PARTITION: "official",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://trialtab.org",
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.trialtab.org",
    NUMT_PUBLIC_APP_ORIGIN: "https://trialtab.org",
  };
  const request = new Request(
    "https://staging.trialtab.org/api/auth/challenges",
    { headers: { "x-vercel-forwarded-for": "198.51.100.7" } }
  );
  const configured = createConfiguredProductionAuthenticationRateLimitBoundary(
    complete,
    transport.fetchImplementation
  );
  assert.equal(configured.trustedNetworkKey(request), "198.51.100.7");

  for (const environment of [
    { ...complete, VERCEL: undefined },
    { ...complete, VERCEL_ENV: undefined },
    { ...complete, TRIALTAB_DEPLOYMENT_TARGET: undefined },
    { ...complete, NUMT_AUTH_REDIS_REST_TOKEN: undefined },
    { ...complete, NUMT_AUTH_RATE_LIMIT_NAMESPACE: namespace },
    { ...complete, NUMT_AUTH_RATE_LIMIT_NAMESPACE: `${namespace}:beta` },
    { ...complete, NUMT_AUTH_RATE_LIMIT_NAMESPACE: `${namespace}:official:x` },
    { ...complete, TRIALTAB_APPLICATION_MODE: undefined },
    { ...complete, TRIALTAB_DATA_PARTITION: "beta" },
  ]) {
    const unavailable = createConfiguredProductionAuthenticationRateLimitBoundary(
      environment,
      transport.fetchImplementation
    );
    assert.equal(unavailable.trustedNetworkKey(request), null);
    assert.deepEqual(
      await unavailable.limiter.check({ keys: [], now: new Date() }),
      { kind: "UNAVAILABLE" }
    );
  }
});

test("deployment mode disables legacy access-code login before authority lookup", async () => {
  const deployed = legacyLoginDeploymentResponse({
    TRIALTAB_DEPLOYMENT_RUNTIME: "1",
  });
  assert.ok(deployed);
  assert.equal(deployed.status, 404);
  assert.equal(deployed.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await deployed.json(), { error: "NOT_FOUND" });
  const vercel = legacyLoginDeploymentResponse({
    NODE_ENV: "development",
    VERCEL: "1",
    VERCEL_ENV: "preview",
    TRIALTAB_DEPLOYMENT_TARGET: "vercel",
  });
  assert.ok(vercel);
  assert.equal(vercel.status, 404);
  assert.equal(legacyLoginDeploymentResponse({}), null);
});
