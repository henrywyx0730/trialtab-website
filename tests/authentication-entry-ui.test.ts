import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

type FetchCall = {
  input: RequestInfo | URL;
  init: RequestInit | undefined;
};

type EntryClient = {
  requestSignInCode(
    email: string,
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
  verifySignInCode(
    input: { selector: string; otp: string },
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
  restoreAuthenticationContext(
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
  logoutAuthenticatedUser(
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
};

async function loadClient() {
  try {
    return (await import(
      "../lib/identity/authentication-entry-client"
    )) as unknown as EntryClient;
  } catch {
    assert.fail("The browser authentication entry client must exist.");
  }
}

function queuedFetch(...responses: Array<Response | Error>) {
  const calls: FetchCall[] = [];
  const implementation = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    calls.push({ input, init });
    const next = responses.shift();
    if (!next) throw new Error("Unexpected fetch call");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { calls, implementation };
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

test("challenge requests retain only the enumeration-safe selector contract", async () => {
  const client = await loadClient();
  const realSelector = "MDEyMzQ1Njc4OWFiY2RlZg";
  const decoySelector = "ZmVkY2JhOTg3NjU0MzIxMA";
  const realFetch = queuedFetch(json({ ok: true, selector: realSelector }, 202));
  const decoyFetch = queuedFetch(json({ ok: true, selector: decoySelector }, 202));

  assert.deepEqual(
    await client.requestSignInCode("judge@example.test", realFetch.implementation),
    { kind: "ACCEPTED", selector: realSelector }
  );
  assert.deepEqual(
    await client.requestSignInCode("unknown@example.test", decoyFetch.implementation),
    { kind: "ACCEPTED", selector: decoySelector }
  );
  assert.deepEqual(
    Object.keys(
      await client.requestSignInCode(
        "disabled@example.test",
        queuedFetch(json({ ok: true, selector: decoySelector }, 202)).implementation
      )
    ).sort(),
    ["kind", "selector"]
  );

  const call = realFetch.calls[0];
  assert.equal(call.input, "/api/auth/challenges");
  assert.equal(call.init?.method, "POST");
  assert.equal(call.init?.credentials, "same-origin");
  assert.equal(call.init?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(call.init?.body)), {
    email: "judge@example.test",
  });
  assert.equal(new Headers(call.init?.headers).get("content-type"), "application/json");
});

test("challenge resend returns a replacement selector and malformed responses fail closed", async () => {
  const client = await loadClient();
  const first = "MDEyMzQ1Njc4OWFiY2RlZg";
  const replacement = "ZmVkY2JhOTg3NjU0MzIxMA";
  const fetches = queuedFetch(
    json({ ok: true, selector: first }, 202),
    json({ ok: true, selector: replacement }, 202)
  );
  assert.deepEqual(
    await client.requestSignInCode("judge@example.test", fetches.implementation),
    { kind: "ACCEPTED", selector: first }
  );
  assert.deepEqual(
    await client.requestSignInCode("judge@example.test", fetches.implementation),
    { kind: "ACCEPTED", selector: replacement }
  );
  assert.notEqual(first, replacement);

  assert.deepEqual(
    await client.requestSignInCode(
      "judge@example.test",
      queuedFetch(json({ ok: true }, 202)).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await client.requestSignInCode(
      "judge@example.test",
      queuedFetch(json({ error: "RATE_LIMITED" }, 429)).implementation
    ),
    { kind: "RATE_LIMITED" }
  );
});

test("verification posts only selector and OTP and maps bounded failures", async () => {
  const client = await loadClient();
  const selector = "MDEyMzQ1Njc4OWFiY2RlZg";
  const successFetch = queuedFetch(
    json({ ok: true, user: { id: "user-a" }, csrfToken: "csrf" })
  );
  assert.deepEqual(
    await client.verifySignInCode(
      { selector, otp: "ABCD-2345" },
      successFetch.implementation
    ),
    { kind: "VERIFIED" }
  );
  assert.deepEqual(JSON.parse(String(successFetch.calls[0].init?.body)), {
    selector,
    otp: "ABCD-2345",
  });

  assert.deepEqual(
    await client.verifySignInCode(
      { selector, otp: "ABCD-2345" },
      queuedFetch(json({ error: "INVALID_OR_EXPIRED_CHALLENGE" }, 401)).implementation
    ),
    { kind: "INVALID_OR_EXPIRED" }
  );
  assert.deepEqual(
    await client.verifySignInCode(
      { selector, otp: "ABCD-2345" },
      queuedFetch(json({ error: "RATE_LIMITED" }, 429)).implementation
    ),
    { kind: "RATE_LIMITED" }
  );
  assert.deepEqual(
    await client.verifySignInCode(
      { selector, otp: "ABCD-2345" },
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("session restoration trusts only the live me response", async () => {
  const client = await loadClient();
  assert.deepEqual(
    await client.restoreAuthenticationContext(
      queuedFetch(
        json({
          authenticated: true,
          user: { id: "user-a" },
          csrfToken: "csrf-a",
        })
      ).implementation
    ),
    {
      kind: "AUTHENTICATED",
      context: { user: { id: "user-a" }, csrfToken: "csrf-a" },
    }
  );
  assert.deepEqual(
    await client.restoreAuthenticationContext(
      queuedFetch(json({ authenticated: false }, 401)).implementation
    ),
    { kind: "ANONYMOUS" }
  );
  assert.deepEqual(
    await client.restoreAuthenticationContext(
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("logout reuses the live me CSRF contract and treats an expired session as signed out", async () => {
  const client = await loadClient();
  const successFetch = queuedFetch(
    json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf-a" }),
    json({ ok: true })
  );
  assert.deepEqual(
    await client.logoutAuthenticatedUser(successFetch.implementation),
    { kind: "SIGNED_OUT" }
  );
  assert.equal(successFetch.calls[0].input, "/api/auth/me");
  assert.equal(successFetch.calls[1].input, "/api/auth/logout");
  assert.equal(
    new Headers(successFetch.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-a"
  );
  assert.deepEqual(JSON.parse(String(successFetch.calls[1].init?.body)), {});

  const expiredFetch = queuedFetch(json({ authenticated: false }, 401));
  assert.deepEqual(
    await client.logoutAuthenticatedUser(expiredFetch.implementation),
    { kind: "SIGNED_OUT" }
  );
  assert.equal(expiredFetch.calls.length, 1);
});

test("modern login UI keeps credentials in React memory and avoids legacy authority", () => {
  const source = readFileSync("app/login/page.tsx", "utf8");
  assert.match(source, /requestSignInCode/);
  assert.match(source, /verifySignInCode/);
  assert.match(source, /restoreAuthenticationContext/);
  assert.match(source, /useRouter/);
  assert.match(source, /router\.replace\("\/"\)/);
  assert.match(source, /setSelector\(result\.selector\)/);
  assert.match(source, /autoComplete="one-time-code"/);
  assert.doesNotMatch(source, /Your TrialTab session is active|Return home/);
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|numtAccount|accessCode|\/api\/login|judgeId|identityId|tournamentId|redirectTo/
  );
});
