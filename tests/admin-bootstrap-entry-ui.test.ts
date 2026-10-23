import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

type FetchCall = {
  input: RequestInfo | URL;
  init: RequestInit | undefined;
};

type BootstrapEntryClient = {
  requestAdminBootstrapCode(
    grant: string,
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
  completeAdminBootstrap(
    input: { grant: string; selector: string; otp: string },
    fetchImplementation?: typeof fetch
  ): Promise<Record<string, unknown>>;
};

async function loadClient() {
  try {
    return (await import(
      "../lib/identity/admin-bootstrap-entry-client"
    )) as unknown as BootstrapEntryClient;
  } catch {
    assert.fail("The browser ADMIN bootstrap entry client must exist.");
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

const grant = "A".repeat(43);
const selector = "MDEyMzQ1Njc4OWFiY2RlZg";

test("bootstrap challenge requests preserve the enumeration-safe selector contract", async () => {
  const client = await loadClient();
  const decoySelector = "ZmVkY2JhOTg3NjU0MzIxMA";
  const real = queuedFetch(json({ ok: true, selector }, 202));
  const decoy = queuedFetch(json({ ok: true, selector: decoySelector }, 202));

  assert.deepEqual(
    await client.requestAdminBootstrapCode(grant, real.implementation),
    { kind: "ACCEPTED", selector }
  );
  assert.deepEqual(
    await client.requestAdminBootstrapCode("invalid", decoy.implementation),
    { kind: "ACCEPTED", selector: decoySelector }
  );
  assert.equal(real.calls[0].input, "/api/auth/admin-bootstrap/challenges");
  assert.equal(real.calls[0].init?.method, "POST");
  assert.equal(real.calls[0].init?.cache, "no-store");
  assert.equal(real.calls[0].init?.credentials, "same-origin");
  assert.equal(
    new Headers(real.calls[0].init?.headers).get("content-type"),
    "application/json"
  );
  assert.deepEqual(JSON.parse(String(real.calls[0].init?.body)), { grant });
});

test("bootstrap challenge failures are bounded and malformed success fails closed", async () => {
  const client = await loadClient();
  assert.deepEqual(
    await client.requestAdminBootstrapCode(
      grant,
      queuedFetch(json({ ok: true }, 202)).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await client.requestAdminBootstrapCode(
      grant,
      queuedFetch(json({ error: "RATE_LIMITED" }, 429)).implementation
    ),
    { kind: "RATE_LIMITED" }
  );
  assert.deepEqual(
    await client.requestAdminBootstrapCode(
      grant,
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("bootstrap completion sends only grant, selector, and OTP", async () => {
  const client = await loadClient();
  const success = queuedFetch(
    json({ ok: true, user: { id: "admin-user" }, csrfToken: "csrf-token" })
  );
  assert.deepEqual(
    await client.completeAdminBootstrap(
      { grant, selector, otp: "ABCD-2345" },
      success.implementation
    ),
    { kind: "COMPLETED" }
  );
  assert.equal(success.calls[0].input, "/api/auth/admin-bootstrap/complete");
  assert.deepEqual(JSON.parse(String(success.calls[0].init?.body)), {
    grant,
    selector,
    otp: "ABCD-2345",
  });

  assert.deepEqual(
    await client.completeAdminBootstrap(
      { grant, selector, otp: "ABCD-2345" },
      queuedFetch(
        json({ error: "INVALID_OR_EXPIRED_BOOTSTRAP" }, 401)
      ).implementation
    ),
    { kind: "INVALID_OR_EXPIRED" }
  );
  assert.deepEqual(
    await client.completeAdminBootstrap(
      { grant, selector, otp: "ABCD-2345" },
      queuedFetch(json({ error: "RATE_LIMITED" }, 429)).implementation
    ),
    { kind: "RATE_LIMITED" }
  );
});

test("first-ADMIN page keeps every credential in memory and is not publicly linked", () => {
  const page = readFileSync("app/admin/bootstrap/page.tsx", "utf8");
  const client = readFileSync(
    "app/admin/bootstrap/admin-bootstrap-onboarding.tsx",
    "utf8"
  );
  assert.match(page, /robots:\s*\{\s*index:\s*false,\s*follow:\s*false/);
  assert.match(client, /requestAdminBootstrapCode/);
  assert.match(client, /completeAdminBootstrap/);
  assert.match(client, /restoreAuthenticationContext/);
  assert.match(client, /setSelector\(result\.selector\)/);
  assert.match(client, /autoComplete="one-time-code"/);
  assert.match(client, /type="password"/);
  assert.doesNotMatch(
    client,
    /localStorage|sessionStorage|document\.cookie|URLSearchParams|window\.location\.hash|console\.(?:log|error)|NEXT_PUBLIC|accessCode|numtAccount/
  );

  for (const path of [
    "app/page.tsx",
    "app/login/page.tsx",
    "app/activate/page.tsx",
    "app/admin/page.tsx",
    "components/trialtab-brand.tsx",
  ]) {
    assert.doesNotMatch(readFileSync(path, "utf8"), /\/admin\/bootstrap/);
  }
});

test("first-ADMIN interface uses natural headings and bounded generic failure copy", () => {
  const source = readFileSync(
    "app/admin/bootstrap/admin-bootstrap-onboarding.tsx",
    "utf8"
  );
  assert.match(source, /Set up the first administrator/);
  assert.match(source, /That credential or code is incorrect or has expired/);
  assert.match(source, /Send a new code/);
  assert.match(source, /Administrator access is ready/);
  assert.doesNotMatch(
    source,
    /<h[12][^>]*className="[^"]*(?:uppercase|tracking-)/i
  );
  assert.doesNotMatch(source, /grant.*invalid|grant.*expired/i);
});
