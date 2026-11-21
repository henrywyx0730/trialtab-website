import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  officialRosterSaveMessage,
  saveOfficialRoster,
  type OfficialRosterSaveInput,
} from "../lib/authorization/admin-roster-client";

type FetchCall = Readonly<{ input: RequestInfo | URL; init: RequestInit | undefined }>;

function json(body: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(body, { status, headers });
}

function queuedFetch(...responses: Array<Response | Error>) {
  const calls: FetchCall[] = [];
  const implementation = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init });
    const next = responses.shift();
    if (!next) throw new Error("Unexpected fetch call");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { calls, implementation };
}

const authenticated = () =>
  json({ authenticated: true, user: { id: "admin" }, csrfToken: "session-csrf-token" });

const input: OfficialRosterSaveInput = {
  pairingId: "pairing-a",
  teamId: "team-a",
  side: "P",
  expectedRosterVersion: '"sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
  assignments: [
    { memberId: "member-a", side: "P", role: "opening", witnessSlot: null },
    { memberId: "", side: "P", role: "witness", witnessSlot: 1 },
    { memberId: "member-b", side: "P", role: "closing", witnessSlot: null },
  ],
};

test("Official Roster save sends the current Session CSRF token with same-origin credentials", async () => {
  const { calls, implementation } = queuedFetch(
    authenticated(),
    json(
      [
        { memberId: "member-b", role: "closing", witnessSlot: null },
        { memberId: "member-a", role: "opening", witnessSlot: null },
      ],
      200,
      { ETag: '"sha256-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"' }
    )
  );
  const result = await saveOfficialRoster(input, implementation);
  assert.equal(result.kind, "SUCCESS");
  assert.equal(officialRosterSaveMessage(result), "Saved 2 roster assignments.");

  assert.equal(calls.length, 2);
  assert.equal(String(calls[0].input), "/api/auth/me");
  assert.equal(calls[0].init?.cache, "no-store");
  assert.equal(String(calls[1].input), "/api/rosters");
  assert.equal(calls[1].init?.method, "POST");
  assert.equal(calls[1].init?.credentials, "same-origin");
  const headers = new Headers(calls[1].init?.headers);
  assert.equal(headers.get("x-numt-csrf"), "session-csrf-token");
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("if-match"), input.expectedRosterVersion);
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    pairingId: input.pairingId,
    teamId: input.teamId,
    side: input.side,
    assignments: input.assignments,
  });
});

test("Official Roster save never writes without an authenticated CSRF context", async () => {
  for (const context of [
    json({ authenticated: false }, 401),
    json({ authenticated: true, user: { id: "admin" } }),
  ]) {
    const { calls, implementation } = queuedFetch(context);
    const result = await saveOfficialRoster(input, implementation);
    assert.notEqual(result.kind, "SUCCESS");
    assert.equal(calls.length, 1, "no roster POST without a CSRF token");
    assert.doesNotMatch(officialRosterSaveMessage(result), /Saved/);
  }
  const anonymous = await saveOfficialRoster(
    input,
    queuedFetch(json({ authenticated: false }, 401)).implementation
  );
  assert.equal(
    officialRosterSaveMessage(anonymous),
    "Your session has ended. Sign in again, then save the roster."
  );
});

test("Official Roster save failures map to bounded messages and never report success", async () => {
  const cases: Array<[Response | Error, string]> = [
    [json({ error: "FORBIDDEN" }, 403), "This roster could not be saved. Reload the page, then try again."],
    [json({ error: "RESOURCE_NOT_FOUND" }, 404), "This pairing, team, or student is no longer available. Reload the page, then try again."],
    [json({ error: "INVALID_REQUEST" }, 400), "Check the roster assignments, then try again."],
    [json({ error: "PAYLOAD_TOO_LARGE" }, 413), "Check the roster assignments, then try again."],
    [json({ error: "CONCURRENT_MODIFICATION" }, 409), "This roster changed after you opened it. Reload the roster before saving again."],
    [json({ error: "SERVICE_UNAVAILABLE" }, 503), "TrialTab could not save this roster. No change was confirmed. Try again."],
    [new Response("<html>gateway</html>", { status: 502 }), "TrialTab could not save this roster. No change was confirmed. Try again."],
    [new Response("not json", { status: 200 }), "TrialTab could not save this roster. No change was confirmed. Try again."],
    [json({ saved: 3 }), "TrialTab could not save this roster. No change was confirmed. Try again."],
    [json([{ memberId: "", role: "opening", witnessSlot: null }], 200, { ETag: '"sha256-cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"' }), "TrialTab could not save this roster. No change was confirmed. Try again."],
    [new TypeError("network down"), "TrialTab could not save this roster. No change was confirmed. Try again."],
  ];
  for (const [response, message] of cases) {
    const result = await saveOfficialRoster(input, queuedFetch(authenticated(), response).implementation);
    assert.notEqual(result.kind, "SUCCESS");
    assert.equal(officialRosterSaveMessage(result), message);
  }
});

test("Official Roster page saves only through the CSRF-aware roster client", () => {
  const source = readFileSync("app/rosters/page.tsx", "utf8");
  assert.match(source, /saveOfficialRoster\(/);
  assert.match(source, /officialRosterSaveMessage\(/);
  // Reads may use fetch; no direct write to /api/rosters may remain.
  assert.doesNotMatch(source, /fetch\("\/api\/rosters"/);
  assert.doesNotMatch(source, /method:\s*"POST"/);
  assert.doesNotMatch(source, /data\.error \|\| "Something went wrong"/);
  assert.match(source, /disabled=\{saving[ }]/);
  assert.match(source, /cross_attorney/);
  assert.match(source, /selectedTournament\?\.format === "6v6" \? 3 : 2/);
  assert.match(source, />Unassigned<\/option>/);
  assert.doesNotMatch(source, /STATE_WITNESSES|DEFENSE_WITNESSES|selectedWitnesses/);
});
