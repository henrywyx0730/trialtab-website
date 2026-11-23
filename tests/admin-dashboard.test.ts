import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
} from "../lib/authorization/admin-dashboard-client";

type FetchCall = {
  input: RequestInfo | URL;
  init: RequestInit | undefined;
};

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

const authenticated = {
  authenticated: true,
  user: { id: "user-a" },
  csrfToken: "csrf-token",
};

const tournament = {
  id: "tournament-a",
  name: "TrialTab Invitational",
  rounds: 4,
  format: "4v4",
  rankingFormulaVersion: "opponent_adjusted_v2",
  roles: ["ADMIN"],
  judge: false,
} as const;

test("Admin navigation prefers an authorized requested tournament over remembered state", () => {
  const tournamentB = {
    ...tournament,
    id: "tournament-b",
    name: "Tournament B",
  };
  assert.equal(
    selectAuthorizedAdminTournament(
      [tournament, tournamentB],
      tournament.id,
      tournamentB.id
    )?.id,
    tournament.id
  );
  assert.equal(
    selectAuthorizedAdminTournament(
      [tournament, tournamentB],
      "foreign-tournament",
      tournamentB.id
    ),
    null
  );
});

test("Admin dashboard loads only live ADMIN tournaments", async () => {
  const fetcher = queuedFetch(
    json(authenticated),
    json([
      tournament,
      { ...tournament, id: "tournament-b", roles: ["JUDGE"] },
      { ...tournament, id: "tournament-c", roles: ["PARTICIPANT"] },
    ])
  );

  assert.deepEqual(await loadAdminDashboard(fetcher.implementation), {
    kind: "AUTHORIZED",
    tournaments: [
      {
        id: tournament.id,
        name: tournament.name,
        rounds: tournament.rounds,
        format: tournament.format,
        rankingFormulaVersion: tournament.rankingFormulaVersion,
        judge: false,
      },
    ],
  });
  assert.equal(fetcher.calls[0].input, "/api/auth/me");
  assert.equal(fetcher.calls[1].input, "/api/tournaments");
  assert.equal(fetcher.calls[1].init?.cache, "no-store");
  assert.equal(fetcher.calls[1].init?.credentials, "same-origin");
});

test("Admin dashboard distinguishes anonymous, forbidden, and unavailable states", async () => {
  assert.deepEqual(
    await loadAdminDashboard(
      queuedFetch(json({ authenticated: false }, 401)).implementation
    ),
    { kind: "ANONYMOUS" }
  );
  assert.deepEqual(
    await loadAdminDashboard(
      queuedFetch(
        json(authenticated),
        json([{ ...tournament, roles: ["JUDGE"] }])
      ).implementation
    ),
    { kind: "FORBIDDEN" }
  );
  assert.deepEqual(
    await loadAdminDashboard(
      queuedFetch(json(authenticated), json([])).implementation
    ),
    { kind: "EMPTY" }
  );
  assert.deepEqual(
    await loadAdminDashboard(
      queuedFetch(
        json(authenticated),
        json({ error: "SERVICE_UNAVAILABLE" }, 503)
      ).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadAdminDashboard(
      queuedFetch(
        json(authenticated),
        json([{ ...tournament, rounds: "four" }])
      ).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadAdminDashboard(
      queuedFetch(
        json(authenticated),
        json([{ ...tournament, roles: ["SUPERADMIN"] }])
      ).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadAdminDashboard(
      queuedFetch(json(authenticated), new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("Admin dashboard presents the operational workflow without legacy authority", () => {
  const page = readFileSync("app/admin/page.tsx", "utf8");

  for (const destination of [
    "/setup",
    "/teams",
    "/judges",
    "/pairings",
    "/standings",
    "/ballot-review",
    "/awards",
    "/championship",
  ]) {
    assert.ok(page.includes(`\"${destination}\"`), destination);
  }
  // Paper Ballot entry, the Official Roster, and the Courtroom Schedule are not dashboard
  // entries; their pages remain reachable directly.
  for (const destination of ["/ballots", "/rosters", "/courtrooms"]) {
    assert.ok(!page.includes(`\"${destination}\"`), destination);
  }

  assert.match(page, /loadAdminDashboard/);
  assert.match(page, /selectedTournament\.name/);
  assert.match(page, /URLSearchParams\(window\.location\.search\)/);
  assert.match(page, /selectAuthorizedAdminTournament/);
  assert.match(page, /replaceTournamentPreference/);
  assert.match(page, /Admin access required/);
  assert.match(page, /No tournaments available/);
  assert.doesNotMatch(page, /numtAccount|accessCode|\/api\/login/);
  assert.doesNotMatch(
    page,
    /<h[1-6][^>]*className="[^"]*(?:uppercase|tracking-\[)/i
  );
});

test("the Judge Portal link follows live server JUDGE grants only", async () => {
  const { judge: _unused, ...server } = tournament;
  void _unused;
  const fetcher = queuedFetch(
    json(authenticated),
    json([
      { ...server, id: "admin-only", roles: ["ADMIN"] },
      { ...server, id: "admin-judge", roles: ["ADMIN", "JUDGE"] },
      { ...server, id: "judge-only", roles: ["JUDGE"] },
    ])
  );
  const result = await loadAdminDashboard(fetcher.implementation);
  assert.equal(result.kind, "AUTHORIZED");
  if (result.kind !== "AUTHORIZED") return;
  // ADMIN-only gets no Judge Portal; ADMIN + JUDGE keeps the dashboard and gets the link;
  // a JUDGE-only tournament never appears on the ADMIN dashboard at all.
  assert.deepEqual(
    result.tournaments.map(({ id, judge }) => ({ id, judge })),
    [
      { id: "admin-only", judge: false },
      { id: "admin-judge", judge: true },
    ]
  );

  const source = readFileSync("app/admin/page.tsx", "utf8");
  assert.match(
    source,
    /\.\.\.\(pageState\.kind === "AUTHORIZED" && selectedTournament\?\.judge\s*\? \[\{ href: judgePortalHref\(selectedTournament\.id\), label: "Judge Portal" \}\]\s*: \[\]\)/u
  );
  assert.match(source, /return `\/judge\?tournamentId=\$\{encodeURIComponent\(tournamentId\)\}`;/u);
});
