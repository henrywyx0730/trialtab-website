import assert from "node:assert/strict";
import test from "node:test";

import { updateAdminCourtroomSchedule } from "../lib/authorization/admin-courtrooms-client";

type FetchCall = Readonly<{
  input: RequestInfo | URL;
  init: RequestInit | undefined;
}>;

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function queuedFetch(...responses: Response[]) {
  const calls: FetchCall[] = [];
  const implementation = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    calls.push({ input, init });
    const response = responses.shift();
    if (!response) throw new Error("Unexpected fetch call");
    return response;
  }) as typeof fetch;
  return { calls, implementation };
}

test("Courtroom Schedule saves through the current Session CSRF boundary", async () => {
  const fetcher = queuedFetch(
    json({ authenticated: true, csrfToken: "csrf-token" }),
    json({ id: "pairing-a" })
  );

  assert.deepEqual(
    await updateAdminCourtroomSchedule(
      {
        id: "pairing-a",
        room: "Courtroom 2",
        presidingJudgeName: "Judge One",
        scoringJudgeNames: "Judge Two",
      },
      fetcher.implementation
    ),
    { kind: "SUCCESS" }
  );
  assert.equal(fetcher.calls[0].input, "/api/auth/me");
  assert.equal(fetcher.calls[1].input, "/api/pairings");
  assert.equal(fetcher.calls[1].init?.method, "PATCH");
  assert.equal(
    new Headers(fetcher.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-token"
  );
});

test("Courtroom Schedule exposes bounded authorization and conflict failures", async () => {
  for (const [status, kind] of [
    [401, "ANONYMOUS"],
    [403, "FORBIDDEN"],
    [409, "CONFLICT"],
    [503, "UNAVAILABLE"],
  ] as const) {
    const fetcher = queuedFetch(
      json({ authenticated: true, csrfToken: "csrf-token" }),
      json({ error: "PRIVATE_DETAIL" }, status)
    );
    assert.deepEqual(
      await updateAdminCourtroomSchedule(
        {
          id: "pairing-a",
          room: "Courtroom 2",
          presidingJudgeName: "Judge One",
          scoringJudgeNames: "Judge Two",
        },
        fetcher.implementation
      ),
      { kind }
    );
  }
});
