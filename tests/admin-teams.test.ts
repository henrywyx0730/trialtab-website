import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createAdminTeam,
  loadAdminTeams,
  updateAdminTeamName,
} from "../lib/authorization/admin-teams-client";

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

const team = {
  id: "team-a",
  teamNumber: "101",
  name: "Advocacy Academy",
  members: [{ id: "member-a", name: "Student A" }],
};

const authenticated = {
  authenticated: true,
  user: { id: "admin-a" },
  csrfToken: "csrf-token",
};

test("Teams loader accepts only a bounded, minimally projected team list", async () => {
  const fetcher = queuedFetch(json([team]));
  assert.deepEqual(await loadAdminTeams("tournament/a", fetcher.implementation), {
    kind: "SUCCESS",
    teams: [team],
  });
  assert.equal(fetcher.calls[0].input, "/api/teams?tournamentId=tournament%2Fa");
  assert.equal(fetcher.calls[0].init?.cache, "no-store");
  assert.equal(fetcher.calls[0].init?.credentials, "same-origin");

  assert.deepEqual(
    await loadAdminTeams(
      "tournament-a",
      queuedFetch(json([{ ...team, members: [{ id: "member-a" }] }]))
        .implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadAdminTeams(
      "tournament-a",
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("Teams loader keeps authentication and tournament failures bounded", async () => {
  assert.deepEqual(
    await loadAdminTeams("tournament-a", queuedFetch(json({}, 401)).implementation),
    { kind: "ANONYMOUS" }
  );
  assert.deepEqual(
    await loadAdminTeams("tournament-a", queuedFetch(json({}, 403)).implementation),
    { kind: "FORBIDDEN" }
  );
  assert.deepEqual(
    await loadAdminTeams("tournament-a", queuedFetch(json({}, 503)).implementation),
    { kind: "UNAVAILABLE" }
  );
});

test("Team creation and naming use current Session CSRF context", async () => {
  const createFetch = queuedFetch(json(authenticated), json({ ...team, members: undefined }));
  assert.deepEqual(
    await createAdminTeam(
      {
        tournamentId: "tournament-a",
        teamNumber: "101",
        name: "Advocacy Academy",
      },
      createFetch.implementation
    ),
    { kind: "SUCCESS", team: { ...team, members: [] } }
  );
  assert.equal(createFetch.calls[0].input, "/api/auth/me");
  assert.equal(createFetch.calls[1].input, "/api/teams");
  assert.equal(createFetch.calls[1].init?.method, "POST");
  assert.equal(
    new Headers(createFetch.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-token"
  );

  const updateFetch = queuedFetch(json(authenticated), json(team));
  assert.equal(
    (
      await updateAdminTeamName(
        { id: team.id, name: "Advocacy Academy" },
        updateFetch.implementation
      )
    ).kind,
    "SUCCESS"
  );
  assert.equal(updateFetch.calls[1].init?.method, "PATCH");
  assert.equal(
    new Headers(updateFetch.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-token"
  );
});

test("Teams page uses the shared operations shell and no legacy authority", () => {
  const teamsPage = readFileSync("app/teams/page.tsx", "utf8");
  const adminPage = readFileSync("app/admin/page.tsx", "utf8");
  const shell = readFileSync(
    "components/tournament-operations-shell.tsx",
    "utf8"
  );

  assert.match(teamsPage, /TournamentOperationsShell/);
  assert.match(adminPage, /TournamentOperationsShell/);
  assert.match(teamsPage, /loadAdminDashboard/);
  assert.match(teamsPage, /authenticatedMutationFetch|createAdminTeam/);
  assert.match(teamsPage, /aria-expanded/);
  assert.match(teamsPage, /No teams yet/);
  assert.match(teamsPage, /pageState\.tournaments\.length > 1/);
  assert.match(teamsPage, /const formOpen = classicLayout \|\| createOpen;/);
  assert.match(teamsPage, /!formOpen \? \(/);
  assert.match(shell, /Tournament operations/);
  assert.doesNotMatch(
    teamsPage,
    /numtAccount|accessCode|\/api\/login|role\s*===\s*["']ADMIN/
  );
  assert.doesNotMatch(
    teamsPage,
    /<h[1-6][^>]*className="[^"]*(?:uppercase|tracking-\[)/i
  );
});
