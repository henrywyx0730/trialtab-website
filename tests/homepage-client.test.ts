import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  homepageTournamentDestinations,
  loadHomepage,
} from "../lib/identity/homepage-client";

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
  rankingFormulaVersion: "legacy_v1",
  roles: ["ADMIN"],
} as const;

test("homepage destinations derive only from validated live membership roles", () => {
  assert.deepEqual(homepageTournamentDestinations(tournament), [
    { href: "/admin?tournamentId=tournament-a", label: "Manage tournament" },
  ]);
  assert.deepEqual(
    homepageTournamentDestinations({ ...tournament, roles: ["JUDGE"] }),
    [{
      href: "/judge?tournamentId=tournament-a",
      label: "Open Judge Portal",
    }]
  );
  assert.deepEqual(
    homepageTournamentDestinations({ ...tournament, roles: ["PARTICIPANT"] }),
    [{
      href: "/team?tournamentId=tournament-a",
      label: "Open Team Portal",
    }]
  );
  assert.deepEqual(
    homepageTournamentDestinations({ ...tournament, roles: ["ADMIN", "JUDGE"] }),
    [
      { href: "/admin?tournamentId=tournament-a", label: "Manage tournament" },
      { href: "/judge?tournamentId=tournament-a", label: "Open Judge Portal" },
    ]
  );
});

test("homepage remains public when there is no modern Session", async () => {
  const fetcher = queuedFetch(json({ authenticated: false }, 401));

  assert.deepEqual(await loadHomepage(fetcher.implementation), {
    kind: "ANONYMOUS",
  });
  assert.equal(fetcher.calls.length, 1);
  assert.equal(fetcher.calls[0].input, "/api/auth/me");
});

test("homepage returns only validated membership-scoped tournaments", async () => {
  const fetcher = queuedFetch(json(authenticated), json([tournament]));

  assert.deepEqual(await loadHomepage(fetcher.implementation), {
    kind: "AUTHENTICATED",
    userId: "user-a",
    tournaments: [{ ...tournament, status: "IN_PROGRESS", createdAt: null }],
    canCreateTournament: false,
  });
  assert.equal(fetcher.calls[1].input, "/api/tournaments");
  assert.equal(fetcher.calls[1].init?.cache, "no-store");
  assert.equal(fetcher.calls[1].init?.credentials, "same-origin");
});

test("authenticated homepage distinguishes an empty membership list", async () => {
  const fetcher = queuedFetch(json(authenticated), json([]));

  assert.deepEqual(await loadHomepage(fetcher.implementation), {
    kind: "AUTHENTICATED",
    userId: "user-a",
    tournaments: [],
    canCreateTournament: false,
  });
});

test("homepage handles expired sessions and forbidden tournament reads", async () => {
  assert.deepEqual(
    await loadHomepage(
      queuedFetch(json(authenticated), json({ error: "AUTHENTICATION_REQUIRED" }, 401))
        .implementation
    ),
    { kind: "ANONYMOUS" }
  );
  assert.deepEqual(
    await loadHomepage(
      queuedFetch(json(authenticated), json({ error: "FORBIDDEN" }, 403))
        .implementation
    ),
    { kind: "FORBIDDEN" }
  );
});

test("homepage keeps infrastructure and network failures visible", async () => {
  assert.deepEqual(
    await loadHomepage(
      queuedFetch(json({ error: "SERVICE_UNAVAILABLE" }, 503)).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadHomepage(
      queuedFetch(json(authenticated), json({ error: "SERVICE_UNAVAILABLE" }, 503))
        .implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadHomepage(
      queuedFetch(json(authenticated), new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("homepage rejects unexpected tournament response shapes", async () => {
  assert.deepEqual(
    await loadHomepage(
      queuedFetch(json(authenticated), json({ tournaments: [tournament] }))
        .implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadHomepage(
      queuedFetch(json(authenticated), json([{ ...tournament, rounds: "four" }]))
        .implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("homepage uses modern authentication and contains no browser-stored authority", () => {
  const source = readFileSync("app/page.tsx", "utf8");

  assert.match(source, /loadHomepage/);
  assert.match(source, /logoutAuthenticatedUser/);
  assert.match(source, /Signing out\.\.\.[\s\S]*Sign out/);
  assert.match(source, /homepageTournamentDestinations/);
  assert.match(source, /STATUS_GROUPS/);
  assert.doesNotMatch(source, />\s*Open Judge Portal\s*<\/Link>/);
  assert.match(source, /href="\/login"/);
  assert.match(source, /pageState\.tournaments\.filter/);
  assert.match(
    source,
    /localStorage\.removeItem\("activeTournamentId"\)/
  );
  assert.match(
    source,
    /localStorage\.removeItem\("activeTournamentName"\)/
  );
  assert.doesNotMatch(
    source.replaceAll(/window\.localStorage\.removeItem\([^\n]+\);/g, ""),
    /localStorage|sessionStorage|numtAccount|accessCode|\/api\/login/
  );
});
