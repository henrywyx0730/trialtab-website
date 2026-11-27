import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  AUTHENTICATION_HTTP_MAX_BODY_BYTES,
  AuthenticationHttpError,
  authenticationJsonResponse,
  readBoundedJsonObject,
  validatePreAuthenticationMutationRequest,
} from "../lib/identity/authentication-http-security";
import {
  authenticationRateLimitKey,
  createAuthenticationRateLimitBoundary,
} from "../lib/identity/authentication-rate-limit";

const origin = "https://numt.example";

function post(body: BodyInit = "{}", changes: Record<string, string> = {}) {
  return new Request(`${origin}/api/auth/challenges`, {
    method: "POST",
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json; charset=utf-8",
      ...changes,
    },
    body,
  });
}

function expectHttpError(run: () => unknown, code: string) {
  assert.throws(run, (error) => {
    assert.ok(error instanceof AuthenticationHttpError);
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /attacker|payload|origin|email/i);
    return true;
  });
}

test("pre-authentication mutation guard requires exact same-origin JSON", () => {
  assert.doesNotThrow(() =>
    validatePreAuthenticationMutationRequest(post(), origin)
  );

  // Safari before 16.4 sends no Sec-Fetch-Site; the exact Origin and JSON checks still apply.
  const withoutFetchMetadata = (changes: Record<string, string> = {}) => {
    const request = post("{}", changes);
    const headers = new Headers(request.headers);
    headers.delete("sec-fetch-site");
    return new Request(request.url, { method: "POST", headers, body: "{}" });
  };
  assert.doesNotThrow(() =>
    validatePreAuthenticationMutationRequest(withoutFetchMetadata(), origin)
  );
  expectHttpError(
    () =>
      validatePreAuthenticationMutationRequest(
        withoutFetchMetadata({ origin: "https://attacker.example" }),
        origin
      ),
    "REQUEST_REJECTED"
  );
  expectHttpError(
    () =>
      validatePreAuthenticationMutationRequest(
        withoutFetchMetadata({ "content-type": "text/plain" }),
        origin
      ),
    "REQUEST_REJECTED"
  );

  for (const invalidOrigin of [
    "",
    "null",
    "https://attacker.example",
    "https://numt.example.attacker.example",
    "https://sibling.numt.example",
    "https://numt.example/path",
  ]) {
    expectHttpError(
      () =>
        validatePreAuthenticationMutationRequest(
          post("{}", { origin: invalidOrigin }),
          origin
        ),
      "REQUEST_REJECTED"
    );
  }

  for (const site of ["", "cross-site", "same-site", "none"]) {
    expectHttpError(
      () =>
        validatePreAuthenticationMutationRequest(
          post("{}", { "sec-fetch-site": site }),
          origin
        ),
      "REQUEST_REJECTED"
    );
  }

  for (const contentType of [
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data",
    "application/jsonp",
  ]) {
    expectHttpError(
      () =>
        validatePreAuthenticationMutationRequest(
          post("{}", { "content-type": contentType }),
          origin
        ),
      "REQUEST_REJECTED"
    );
  }
});

test("bounded JSON reader rejects malformed, oversized, and non-object bodies", async () => {
  assert.deepEqual(await readBoundedJsonObject(post('{"email":"a@b.test"}')), {
    email: "a@b.test",
  });

  for (const body of ["{", "null", "[]", '"value"', "1", "true"]) {
    await assert.rejects(readBoundedJsonObject(post(body)), {
      code: "INVALID_REQUEST",
    });
  }

  const oversized = JSON.stringify({
    email: "a".repeat(AUTHENTICATION_HTTP_MAX_BODY_BYTES),
  });
  await assert.rejects(readBoundedJsonObject(post(oversized)), {
    code: "PAYLOAD_TOO_LARGE",
  });

  const declaredOversized = post("{}", {
    "content-length": String(AUTHENTICATION_HTTP_MAX_BODY_BYTES + 1),
  });
  await assert.rejects(readBoundedJsonObject(declaredOversized), {
    code: "PAYLOAD_TOO_LARGE",
  });
});

test("authentication responses are private, stable, and do not enable CORS", async () => {
  const response = authenticationJsonResponse({ ok: true }, 202);
  assert.equal(response.status, 202);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("vary"), "Origin, Sec-Fetch-Site");
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await response.json(), { ok: true });
});

test("rate-limit keys are opaque, scoped, bounded, and non-colliding", () => {
  const email = authenticationRateLimitKey(
    "CHALLENGE_EMAIL",
    "person@example.test"
  );
  assert.equal(email, authenticationRateLimitKey("CHALLENGE_EMAIL", "person@example.test"));
  assert.notEqual(email, authenticationRateLimitKey("VERIFY_SELECTOR", "person@example.test"));
  assert.notEqual(email, authenticationRateLimitKey("CHALLENGE_EMAIL", "other@example.test"));
  assert.doesNotMatch(email, /person|example|@/i);
  assert.ok(email.length <= 100);
});

test("production rate limiting fails closed while development bypass is explicit", async () => {
  const production = createAuthenticationRateLimitBoundary({
    environment: "production",
    developmentBypass: undefined,
  });
  assert.equal(production.trustedNetworkKey(new Request(origin)), null);
  assert.deepEqual(
    await production.limiter.check({ keys: ["key"], now: new Date(0) }),
    { kind: "UNAVAILABLE" }
  );

  const implicitDevelopment = createAuthenticationRateLimitBoundary({
    environment: "development",
    developmentBypass: undefined,
  });
  assert.deepEqual(
    await implicitDevelopment.limiter.check({ keys: ["key"], now: new Date(0) }),
    { kind: "UNAVAILABLE" }
  );

  const explicitDevelopment = createAuthenticationRateLimitBoundary({
    environment: "development",
    developmentBypass: "true",
  });
  assert.equal(
    explicitDevelopment.trustedNetworkKey(new Request(origin)),
    "development-local"
  );
  assert.deepEqual(
    await explicitDevelopment.limiter.check({ keys: ["key"], now: new Date(0) }),
    { kind: "ALLOWED" }
  );
});

test("configured authentication HTTP infrastructure remains server-only", () => {
  for (const file of [
    "authentication-http.server.ts",
    "authentication-context.server.ts",
    "authentication-rate-limit.server.ts",
  ]) {
    assert.match(
      readFileSync(`lib/identity/${file}`, "utf8"),
      /^import "server-only";/
    );
  }
});
