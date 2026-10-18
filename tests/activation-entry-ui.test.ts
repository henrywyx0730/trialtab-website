import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

type FetchCall = {
  input: RequestInfo | URL;
  init: RequestInit | undefined;
};

type ActivationEntryClient = {
  canonicalizeActivationIdForEntry(input: string): string | null;
  previewActivationInvitation(
    activationId: string,
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
  requestAccountEstablishmentCode(
    input: { activationId: string; email: string },
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
  completeAccountEstablishment(
    input: { activationId: string; selector: string; otp: string },
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
  claimActivationForAuthenticatedUser(
    activationId: string,
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
};

async function loadClient() {
  try {
    return (await import(
      "../lib/identity/activation-entry-client"
    )) as unknown as ActivationEntryClient;
  } catch {
    assert.fail("The browser activation entry client must exist.");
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

const activationId = "N1-2345-6789-ABCD-EFGH-JKMN-PQRS-TVWX";
const selector = "MDEyMzQ1Njc4OWFiY2RlZg";

test("activation entry validates and canonicalizes the frozen Activation ID format", async () => {
  const client = await loadClient();
  assert.equal(
    client.canonicalizeActivationIdForEntry(
      "  n1 2345 6789 abcd efgh jkmn pqrs tvwx  "
    ),
    activationId
  );
  assert.equal(client.canonicalizeActivationIdForEntry("N1-TOO-SHORT"), null);
  assert.equal(
    client.canonicalizeActivationIdForEntry(
      "N1-2345-6789-ABCD-EFGH-JKMN-PQRS-TVW0"
    ),
    null
  );
  assert.equal(client.canonicalizeActivationIdForEntry("N1-2345\nBCC:bad"), null);
});

test("preview posts only the Activation ID and accepts only the bounded projection", async () => {
  const client = await loadClient();
  const fetches = queuedFetch(
    json({
      available: true,
      identity: {
        type: "JUDGE",
        displayName: "Judge Person",
        tournament: { id: "tournament-1", name: "Tournament One" },
      },
    })
  );
  assert.deepEqual(
    await client.previewActivationInvitation(activationId, fetches.implementation),
    {
      kind: "AVAILABLE",
      identity: {
        type: "JUDGE",
        displayName: "Judge Person",
        tournament: { id: "tournament-1", name: "Tournament One" },
      },
    }
  );
  assert.equal(fetches.calls[0].input, "/api/activate/preview");
  assert.deepEqual(JSON.parse(String(fetches.calls[0].init?.body)), {
    activationId,
  });
  assert.equal(fetches.calls[0].init?.credentials, "same-origin");
  assert.equal(fetches.calls[0].init?.cache, "no-store");

  assert.deepEqual(
    await client.previewActivationInvitation(
      activationId,
      queuedFetch(json({ available: false })).implementation
    ),
    { kind: "INVALID_OR_UNAVAILABLE" }
  );
  assert.deepEqual(
    await client.previewActivationInvitation(
      activationId,
      queuedFetch(json({ error: "RATE_LIMITED" }, 429)).implementation
    ),
    { kind: "RATE_LIMITED" }
  );
  assert.deepEqual(
    await client.previewActivationInvitation(
      activationId,
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("account establishment retains the selector contract and resend replaces it", async () => {
  const client = await loadClient();
  const replacement = "ZmVkY2JhOTg3NjU0MzIxMA";
  const fetches = queuedFetch(
    json({ ok: true, selector }, 202),
    json({ ok: true, selector: replacement }, 202)
  );
  assert.deepEqual(
    await client.requestAccountEstablishmentCode(
      { activationId, email: "new@example.test" },
      fetches.implementation
    ),
    { kind: "ACCEPTED", selector }
  );
  assert.deepEqual(
    await client.requestAccountEstablishmentCode(
      { activationId, email: "new@example.test" },
      fetches.implementation
    ),
    { kind: "ACCEPTED", selector: replacement }
  );
  assert.notEqual(selector, replacement);
  assert.equal(
    fetches.calls[0].input,
    "/api/activate/account-establishment/challenges"
  );
  assert.deepEqual(JSON.parse(String(fetches.calls[0].init?.body)), {
    activationId,
    email: "new@example.test",
  });

  assert.deepEqual(
    await client.requestAccountEstablishmentCode(
      { activationId, email: "new@example.test" },
      queuedFetch(json({ ok: true }, 202)).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await client.requestAccountEstablishmentCode(
      { activationId, email: "new@example.test" },
      queuedFetch(json({ error: "RATE_LIMITED" }, 429)).implementation
    ),
    { kind: "RATE_LIMITED" }
  );
});

test("account establishment completion sends only activation, selector, and OTP", async () => {
  const client = await loadClient();
  const fetches = queuedFetch(
    json({ ok: true, user: { id: "user-new" }, csrfToken: "csrf-new" })
  );
  assert.deepEqual(
    await client.completeAccountEstablishment(
      { activationId, selector, otp: "ABCD-2345" },
      fetches.implementation
    ),
    { kind: "ESTABLISHED" }
  );
  assert.equal(
    fetches.calls[0].input,
    "/api/activate/account-establishment/complete"
  );
  assert.deepEqual(JSON.parse(String(fetches.calls[0].init?.body)), {
    activationId,
    selector,
    otp: "ABCD-2345",
  });

  assert.deepEqual(
    await client.completeAccountEstablishment(
      { activationId, selector, otp: "ABCD-2345" },
      queuedFetch(
        json({ error: "INVALID_OR_EXPIRED_CHALLENGE" }, 401)
      ).implementation
    ),
    { kind: "INVALID_OR_EXPIRED" }
  );
  assert.deepEqual(
    await client.completeAccountEstablishment(
      { activationId, selector, otp: "ABCD-2345" },
      queuedFetch(json({ error: "ACCOUNT_CONTEXT_CONFLICT" }, 409)).implementation
    ),
    { kind: "CONFLICT" }
  );
});

test("authenticated claim obtains live CSRF and maps account and invitation conflicts", async () => {
  const client = await loadClient();
  const success = queuedFetch(
    json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf-a" }),
    json({
      ok: true,
      claim: { tournamentId: "tournament-1", identityType: "JUDGE" },
      csrfToken: "csrf-b",
    })
  );
  assert.deepEqual(
    await client.claimActivationForAuthenticatedUser(
      activationId,
      success.implementation
    ),
    { kind: "CLAIMED" }
  );
  assert.equal(success.calls[0].input, "/api/auth/me");
  assert.equal(success.calls[1].input, "/api/activate/claim");
  assert.equal(
    new Headers(success.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-a"
  );
  assert.deepEqual(JSON.parse(String(success.calls[1].init?.body)), {
    activationId,
  });

  assert.deepEqual(
    await client.claimActivationForAuthenticatedUser(
      activationId,
      queuedFetch(json({ authenticated: false }, 401)).implementation
    ),
    { kind: "AUTHENTICATION_REQUIRED" }
  );
  assert.deepEqual(
    await client.claimActivationForAuthenticatedUser(
      activationId,
      queuedFetch(
        json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf-a" }),
        json({ error: "CLAIM_CONFLICT" }, 409)
      ).implementation
    ),
    { kind: "CONFLICT" }
  );
  assert.deepEqual(
    await client.claimActivationForAuthenticatedUser(
      activationId,
      queuedFetch(
        json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf-a" }),
        json({ error: "ACTIVATION_INVALID_OR_UNAVAILABLE" }, 401)
      ).implementation
    ),
    { kind: "INVALID_OR_UNAVAILABLE" }
  );
});

test("activation page captures and removes the fragment while keeping secrets in memory", () => {
  const source = readFileSync("app/activate/page.tsx", "utf8");
  assert.match(source, /window\.location\.hash/);
  assert.match(source, /history\.replaceState/);
  assert.match(source, /URLSearchParams/);
  assert.match(source, /capturedFragmentId/);
  assert.match(source, /previewActivationInvitation/);
  assert.match(source, /requestAccountEstablishmentCode/);
  assert.match(source, /completeAccountEstablishment/);
  assert.match(source, /claimActivationForAuthenticatedUser/);
  assert.match(source, /requestSignInCode/);
  assert.match(source, /verifySignInCode/);
  assert.match(source, /restoreAuthenticationContext/);
  assert.match(source, /This is not me/);
  assert.match(source, /setEstablishmentSelector\(result\.selector\)/);
  assert.match(source, /setSignInSelector\(result\.selector\)/);
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|numtAccount|accessCode|\/api\/login|judgeId|identityId|redirectTo|console\.(log|error)|[?&]id=/
  );
});
