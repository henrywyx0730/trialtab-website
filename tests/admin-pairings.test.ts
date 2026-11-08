import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createAdminPairing,
  deleteAdminPairing,
  loadAdminPairings,
} from "../lib/authorization/admin-pairings-client";

type FetchCall = Readonly<{
  input: RequestInfo | URL;
  init: RequestInit | undefined;
}>;

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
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

const pairing = {
  id: "pairing-a",
  roundNumber: 2,
  prosecutionId: "team-p",
  defenseId: "team-d",
  room: "Courtroom 2",
  presidingJudgeName: "Judge One",
  scoringJudgeNames: null,
  prosecutionTeam: {
    id: "team-p",
    teamNumber: "101",
    name: "Prosecution Academy",
  },
  defenseTeam: {
    id: "team-d",
    teamNumber: "202",
    name: "Defense Institute",
  },
};

const authenticated = {
  authenticated: true,
  user: { id: "admin-a" },
  csrfToken: "csrf-token",
};

test("Pairings loader accepts only a bounded relational projection", async () => {
  const fetcher = queuedFetch(json([pairing]));
  assert.deepEqual(
    await loadAdminPairings("tournament/a", fetcher.implementation),
    { kind: "SUCCESS", pairings: [pairing] }
  );
  assert.equal(
    fetcher.calls[0].input,
    "/api/pairings?tournamentId=tournament%2Fa"
  );
  assert.equal(fetcher.calls[0].init?.cache, "no-store");
  assert.equal(fetcher.calls[0].init?.credentials, "same-origin");

  assert.deepEqual(
    await loadAdminPairings(
      "tournament-a",
      queuedFetch(
        json([
          {
            ...pairing,
            prosecutionTeam: { ...pairing.prosecutionTeam, id: "wrong-team" },
          },
        ])
      ).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadAdminPairings(
      "tournament-a",
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("Pairings loader keeps authorization and storage failures bounded", async () => {
  assert.deepEqual(
    await loadAdminPairings(
      "tournament-a",
      queuedFetch(json({}, 401)).implementation
    ),
    { kind: "ANONYMOUS" }
  );
  assert.deepEqual(
    await loadAdminPairings(
      "tournament-a",
      queuedFetch(json({}, 403)).implementation
    ),
    { kind: "FORBIDDEN" }
  );
  assert.deepEqual(
    await loadAdminPairings(
      "tournament-a",
      queuedFetch(json({}, 503)).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("Pairing creation and deletion use current Session CSRF context", async () => {
  const createFetch = queuedFetch(json(authenticated), json({ id: pairing.id }));
  assert.deepEqual(
    await createAdminPairing(
      {
        tournamentId: "tournament-a",
        roundNumber: 2,
        prosecutionId: "team-p",
        defenseId: "team-d",
      },
      createFetch.implementation
    ),
    { kind: "SUCCESS" }
  );
  assert.equal(createFetch.calls[0].input, "/api/auth/me");
  assert.equal(createFetch.calls[1].input, "/api/pairings");
  assert.equal(createFetch.calls[1].init?.method, "POST");
  assert.equal(
    new Headers(createFetch.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-token"
  );

  const deleteFetch = queuedFetch(json(authenticated), json({ ok: true }));
  assert.deepEqual(
    await deleteAdminPairing("pairing/a", deleteFetch.implementation),
    { kind: "SUCCESS" }
  );
  assert.equal(deleteFetch.calls[1].input, "/api/pairings?id=pairing%2Fa");
  assert.equal(deleteFetch.calls[1].init?.method, "DELETE");
  assert.equal(
    new Headers(deleteFetch.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-token"
  );
});

test("Pairings page uses live ADMIN scope and round-oriented controls", () => {
  const source = readFileSync("app/pairings/page.tsx", "utf8");
  const mutationSource = readFileSync(
    "lib/authorization/critical-admin-mutations.ts",
    "utf8"
  );

  assert.match(source, /TournamentOperationsShell/);
  assert.match(source, /loadAdminDashboard/);
  assert.match(source, /loadAdminPairings/);
  assert.match(source, /pageState\.tournaments\.length > 1/);
  assert.match(source, /aria-label="Tournament rounds"/);
  assert.match(source, /aria-current=/);
  assert.match(source, /aria-expanded=\{createOpen\}/);
  assert.match(source, /Add teams before pairing/);
  assert.match(source, /navigationVersion\.current !== expectedNavigationVersion/);
  assert.match(
    mutationSource,
    /if \(prosecutionId === defenseId\) reject\("INVALID_REQUEST"\);/
  );
  // Rounds are whole numbers within the tournament (behavior is covered in
  // critical-admin-mutations.test.ts).
  assert.match(mutationSource, /!Number\.isSafeInteger\(roundNumber\)/);
  assert.match(mutationSource, /roundNumber > tournament\.rounds/);
  assert.doesNotMatch(
    source,
    /numtAccount|accessCode|\/api\/login|role\s*===\s*["']ADMIN/
  );
  assert.doesNotMatch(
    source,
    /<h[1-6][^>]*className="[^"]*(?:uppercase|tracking-\[)/i
  );
});
