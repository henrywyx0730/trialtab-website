import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  canonicalizeSessionToken,
  computeSessionTokenVerifier,
  generateSessionToken,
  verifySessionTokenVerifier,
} from "../lib/identity/session";
import {
  extractSessionTokenFromCookieHeader,
  parseSessionSecurityConfiguration,
  sessionCookieDeletionOptions,
  sessionCookieOptions,
} from "../lib/identity/session-cookie";
import {
  createSessionCsrfToken,
  parseCsrfKeyring,
  validateAuthenticatedMutationRequest,
  verifySessionCsrfToken,
} from "../lib/identity/csrf";

const now = new Date("2030-01-01T00:00:00Z");
const configuration = () => parseSessionSecurityConfiguration({
  applicationOrigin: "https://numt.example", environment: "production",
});
const keyring = () => parseCsrfKeyring({
  activeKeyVersion: "test-v1",
  encodedKeys: `test-v1:${Buffer.alloc(32, 9).toString("base64")}`,
});
const session: {id: string; revokedAt: Date | null; idleExpiresAt: Date; absoluteExpiresAt: Date} = {
  id: "session-a", revokedAt: null,
  idleExpiresAt: new Date(now.getTime() + 12 * 60 * 60 * 1000),
  absoluteExpiresAt: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000),
};

test("session tokens are canonical 256-bit values with domain-separated verifiers", () => {
  const tokens = Array.from({ length: 32 }, generateSessionToken);
  assert.equal(new Set(tokens).size, 32);
  for (const token of tokens) {
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(token, "base64url").length, 32);
    assert.equal(canonicalizeSessionToken(token), token);
    const verifier = computeSessionTokenVerifier(token);
    assert.equal(verifier.length, 32);
    assert.ok(verifier.equals(computeSessionTokenVerifier(token)));
    assert.equal(verifySessionTokenVerifier(token, verifier), true);
    assert.equal(verifySessionTokenVerifier(generateSessionToken(), verifier), false);
    assert.ok(!verifier.equals(createHash("sha256").update(Buffer.from(token, "base64url")).digest()));
    assert.ok(verifier.equals(createHash("sha256").update("numt.session.v1\0", "ascii").update(Buffer.from(token, "base64url")).digest()));
  }
  for (const token of ["", "x", "A".repeat(43) + "=", " A".repeat(22), "A".repeat(42) + "B", "Ａ".repeat(43)]) {
    assert.throws(() => canonicalizeSessionToken(token), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes(token) || token === "");
      return true;
    });
  }
});

test("cookie policy is HTTPS host-only and deliberately local in development", () => {
  const config = configuration();
  assert.equal(config.cookieName, "__Host-numt_session");
  const options = sessionCookieOptions(session, config, now);
  assert.deepEqual(options, { httpOnly: true, secure: true, sameSite: "lax", path: "/", expires: session.idleExpiresAt });
  assert.ok(!("domain" in options));
  assert.deepEqual(sessionCookieDeletionOptions(config), {
    httpOnly: true, secure: true, sameSite: "lax", path: "/", expires: new Date(0), maxAge: 0,
  });
  const local = parseSessionSecurityConfiguration({ applicationOrigin: "http://localhost:3000", environment: "development" });
  assert.equal(local.cookieName, "numt_session");
  assert.equal(sessionCookieOptions(session, local, now).secure, false);
  assert.equal(sessionCookieDeletionOptions(local).secure, false);
  for (const origin of ["http://numt.example", "https://numt.example/path", "https://numt.example?x=1", "https://user@numt.example", "invalid"]) {
    assert.throws(() => parseSessionSecurityConfiguration({ applicationOrigin: origin, environment: "production" }));
  }
  assert.throws(() => parseSessionSecurityConfiguration({ applicationOrigin: "http://localhost:3000", environment: "production" }));
  assert.throws(() => sessionCookieOptions({ ...session, idleExpiresAt: now }, config, now));
});

test("request cookie parsing rejects ambiguity and only accepts the configured name", () => {
  const token = generateSessionToken();
  assert.equal(extractSessionTokenFromCookieHeader(null, configuration()), null);
  assert.equal(extractSessionTokenFromCookieHeader(`other=x; __Host-numt_session=${token}`, configuration()), token);
  assert.equal(extractSessionTokenFromCookieHeader(`numt_session=${token}`, configuration()), null);
  assert.throws(() => extractSessionTokenFromCookieHeader(`__Host-numt_session=${token}; __Host-numt_session=${generateSessionToken()}`, configuration()));
  assert.throws(() => extractSessionTokenFromCookieHeader("__Host-numt_session=malformed", configuration()));
});

test("CSRF tokens are random, session-bound, versioned, and fail closed", () => {
  const ring = keyring();
  const token = createSessionCsrfToken("session-a", ring);
  assert.notEqual(token, createSessionCsrfToken("session-a", ring));
  assert.equal(verifySessionCsrfToken(token, "session-a", ring), true);
  assert.equal(verifySessionCsrfToken(token, "session-b", ring), false);
  for (const changed of ["", "malformed", `${token}x`, token.replace("test-v1", "missing"), token.replace(/.$/, token.endsWith("A") ? "B" : "A")]) {
    assert.equal(verifySessionCsrfToken(changed, "session-a", ring), false);
  }
  const rotated = parseCsrfKeyring({ activeKeyVersion: "test-v2", encodedKeys: `test-v1:${Buffer.alloc(32, 9).toString("base64")},test-v2:${Buffer.alloc(32, 10).toString("base64")}` });
  assert.equal(verifySessionCsrfToken(token, "session-a", rotated), true);
  assert.equal(verifySessionCsrfToken(token, "session-a", parseCsrfKeyring({ activeKeyVersion: "test-v1", encodedKeys: `test-v1:${Buffer.alloc(32, 11).toString("base64")}` })), false);
  assert.throws(() => parseCsrfKeyring({ activeKeyVersion: "missing", encodedKeys: undefined }));
  assert.throws(() => parseCsrfKeyring({ activeKeyVersion: "v1", encodedKeys: "v1:invalid" }));
});

test("authenticated mutation validation enforces origin, metadata, JSON, and exact session binding", () => {
  const ring = keyring();
  const token = createSessionCsrfToken(session.id, ring);
  const headers = { origin: "https://numt.example", "sec-fetch-site": "same-origin", "content-type": "application/json; charset=utf-8", "x-numt-csrf": token };
  const validate = (changes: Record<string, string> = {}, current = session, method = "POST") => validateAuthenticatedMutationRequest({
    request: new Request("https://numt.example/api/future", { method, headers: { ...headers, ...changes } }),
    configuration: configuration(), session: current, user: { status: "ACTIVE" }, csrfKeyring: ring, now,
  });
  assert.equal(validate().kind, "PROTECTED_MUTATION");
  assert.equal(validate({}, session, "GET").kind, "SAFE_METHOD");
  for (const origin of ["", "https://attacker.example", "https://numt.example.attacker.example", "https://sibling.numt.example", "https://numt.example/path", "null"]) assert.throws(() => validate({ origin }));
  for (const site of ["", "cross-site", "same-site", "none"]) assert.throws(() => validate({ "sec-fetch-site": site }));
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data", "application/jsonp"]) assert.throws(() => validate({ "content-type": type }));
  assert.throws(() => validate({ "x-numt-csrf": "" }));
  assert.throws(() => validate({}, { ...session, id: "session-b" }));
  assert.throws(() => validate({}, { ...session, revokedAt: now }));
  assert.throws(() => validate({}, { ...session, idleExpiresAt: now }));
  assert.throws(() => validateAuthenticatedMutationRequest({ request: new Request("https://numt.example/api/future", { method: "POST", headers }), configuration: configuration(), session, user: { status: "DISABLED" }, csrfKeyring: ring, now }));
  const missingMetadata = {...headers} as Record<string,string>;
  delete missingMetadata["sec-fetch-site"];
  const input = {request: new Request("https://numt.example/api/future",{method: "POST",headers:missingMetadata}),configuration:configuration(),session,user:{status:"ACTIVE"},csrfKeyring:ring,now};
  // Safari before 16.4 sends no Fetch Metadata. The exact Origin, JSON content type, and
  // session-bound CSRF token still protect the request, so an absent header is accepted.
  assert.equal(validateAuthenticatedMutationRequest(input).kind,"PROTECTED_MUTATION");
  const missingMetadataBadOrigin = {...missingMetadata, origin: "https://attacker.example"};
  assert.throws(() => validateAuthenticatedMutationRequest({...input,request:new Request("https://numt.example/api/future",{method:"POST",headers:missingMetadataBadOrigin})}));
  const missingMetadataNoToken = {...missingMetadata} as Record<string,string>;
  delete missingMetadataNoToken["x-numt-csrf"];
  assert.throws(() => validateAuthenticatedMutationRequest({...input,request:new Request("https://numt.example/api/future",{method:"POST",headers:missingMetadataNoToken})}));
});

test("session and CSRF facades are server-only and no route imports them yet", () => {
  for (const file of ["session-service.server.ts", "session-cookie.server.ts", "csrf-keyring.server.ts", "csrf-service.server.ts"]) {
    assert.match(readFileSync(`lib/identity/${file}`, "utf8"), /^import "server-only";/);
  }
  const keySource = readFileSync("lib/identity/csrf-keyring.server.ts", "utf8");
  assert.doesNotMatch(keySource, /NUMT_AUTH_OTP|NUMT_ACTIVATION|RESEND|WEBHOOK|NEXT_PUBLIC/);
  assert.doesNotMatch(readFileSync("app/api/webhooks/resend/route.ts", "utf8"), /session|csrf/i);
});
