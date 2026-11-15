import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadAdminDashboard } from "../lib/authorization/admin-dashboard-client";
import { loadHomepage } from "../lib/identity/homepage-client";
import {
  forgetRecentAccessResults,
  RECENT_ACCESS_RESULT_MS,
  recentAdminDashboardResult,
  recentHomepageResult,
  rememberAdminDashboardResult,
  rememberHomepageResult,
  subscribeToAdminAccess,
} from "../lib/identity/recent-access-results";

const read = (path: string) => readFileSync(path, "utf8");

const authorized = {
  kind: "AUTHORIZED",
  tournaments: [
    {
      id: "numt-2026-fall",
      name: "NUMT 2026 Fall",
      rounds: 4,
      format: "4v4",
      rankingFormulaVersion: "opponent_adjusted_v2",
      judge: false,
    },
  ],
} as const;
const authenticated = {
  kind: "AUTHENTICATED",
  userId: "user-a",
  tournaments: [{ ...authorized.tournaments[0], roles: ["ADMIN"] }],
} as const;

async function inBrowser(run: () => Promise<void> | void) {
  const global = globalThis as { window?: unknown };
  const previous = global.window;
  global.window = {};
  forgetRecentAccessResults();
  try {
    await run();
  } finally {
    forgetRecentAccessResults();
    if (previous === undefined) delete global.window;
    else global.window = previous;
  }
}

test("verified results are never kept outside the browser (no shared server memory)", () => {
  forgetRecentAccessResults();
  rememberAdminDashboardResult(authorized, 1_000);
  rememberHomepageResult(authenticated, 1_000);
  assert.equal(recentAdminDashboardResult(1_000), null);
  assert.equal(recentHomepageResult(1_000), null);
});

test("only authorized results are reused, and only for a few seconds", () =>
  inBrowser(() => {
    rememberAdminDashboardResult(authorized, 1_000);
    rememberHomepageResult(authenticated, 1_000);
    assert.deepEqual(recentAdminDashboardResult(1_000 + RECENT_ACCESS_RESULT_MS), authorized);
    assert.deepEqual(recentHomepageResult(1_000 + RECENT_ACCESS_RESULT_MS), authenticated);
    assert.equal(recentAdminDashboardResult(1_001 + RECENT_ACCESS_RESULT_MS), null);
    assert.equal(recentHomepageResult(1_001 + RECENT_ACCESS_RESULT_MS), null);
    // A clock that moved backwards never revives an old result.
    assert.equal(recentAdminDashboardResult(999), null);
    assert.equal(RECENT_ACCESS_RESULT_MS, 15_000);
  }));

test("an expired, revoked or failed check clears the reusable result immediately", () =>
  inBrowser(() => {
    for (const denied of [
      { kind: "ANONYMOUS" },
      { kind: "FORBIDDEN" },
      { kind: "EMPTY" },
      { kind: "UNAVAILABLE" },
    ] as const) {
      rememberAdminDashboardResult(authorized, 1_000);
      rememberAdminDashboardResult(denied, 1_001);
      assert.equal(recentAdminDashboardResult(1_002), null, denied.kind);
    }
    for (const denied of [{ kind: "ANONYMOUS" }, { kind: "FORBIDDEN" }, { kind: "UNAVAILABLE" }] as const) {
      rememberHomepageResult(authenticated, 1_000);
      rememberHomepageResult(denied, 1_001);
      assert.equal(recentHomepageResult(1_002), null, denied.kind);
    }
    rememberAdminDashboardResult(authorized);
    rememberHomepageResult(authenticated);
    forgetRecentAccessResults();
    assert.equal(recentAdminDashboardResult(), null);
    assert.equal(recentHomepageResult(), null);
  }));

test("the live check is shared while in flight and every page still asks the server", () =>
  inBrowser(async () => {
    const realFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      await new Promise((resolve) => setTimeout(resolve, 5));
      return String(input) === "/api/auth/me"
        ? Response.json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf" })
        : Response.json([{ ...authorized.tournaments[0], roles: ["ADMIN"] }]);
    }) as typeof fetch;
    try {
      const [first, second] = await Promise.all([loadAdminDashboard(), loadAdminDashboard()]);
      assert.deepEqual(first, authorized);
      assert.equal(first, second);
      assert.deepEqual(calls, ["/api/auth/me", "/api/tournaments"]);
      assert.deepEqual(recentAdminDashboardResult(), authorized);

      // Once settled, the next call is a new server request, never a cached answer.
      await loadAdminDashboard();
      assert.deepEqual(calls, ["/api/auth/me", "/api/tournaments", "/api/auth/me", "/api/tournaments"]);

      await loadHomepage();
      assert.equal(recentHomepageResult()?.kind, "AUTHENTICATED");

      // Expired Session: the check answers ANONYMOUS and the reusable result disappears.
      globalThis.fetch = (async () => Response.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 401 })) as typeof fetch;
      assert.deepEqual(await loadAdminDashboard(), { kind: "ANONYMOUS" });
      assert.deepEqual(await loadHomepage(), { kind: "ANONYMOUS" });
      assert.equal(recentAdminDashboardResult(), null);
      assert.equal(recentHomepageResult(), null);
    } finally {
      globalThis.fetch = realFetch;
    }
  }));

test("injected fetch implementations (tests, tools) neither share nor record results", () =>
  inBrowser(async () => {
    const fetcher = (async (input: RequestInfo | URL) =>
      String(input) === "/api/auth/me"
        ? Response.json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf" })
        : Response.json([{ ...authorized.tournaments[0], roles: ["ADMIN"] }])) as typeof fetch;
    assert.deepEqual(await loadAdminDashboard(fetcher), authorized);
    assert.equal(recentAdminDashboardResult(), null);
  }));

test("sign-out forgets reusable results, and pages always revalidate on mount", () => {
  const entry = read("lib/identity/authentication-entry-client.ts");
  assert.match(
    entry,
    /if \(response\.ok \|\| response\.status === 401\) \{\s*forgetRecentAccessResults\(\);\s*return \{ kind: "SIGNED_OUT" \};/u
  );

  const admin = read("app/admin/page.tsx");
  assert.match(admin, /const recent = recentAdminDashboardResult\(\);/u);
  assert.match(admin, /return selected \? \{ state: recent, selectedId: selected\.id \} : null;/u);
  assert.match(admin, /initial\?\.state \?\? \{ kind: "LOADING" \}/u);
  // The mount effect still asks the server and replaces the initial state.
  assert.match(admin, /useEffect\(\(\) => \{\s*let active = true;\s*void loadAdminDashboard\(\)\.then\(\(result\) => \{\s*if \(!active\) return;\s*setPageState\(result\);/u);

  const classic = read("components/official-scoring-home.tsx");
  // Classic starts from the recent result unless "/" is about to open Modern for an ADMIN.
  assert.match(classic, /const recent = recentHomepageResult\(\);\s*return recent && !\(opensModern && chooseInitialTournament\(recent\.tournaments\)\)\s*\? recent\s*: \{ kind: "LOADING" \};/u);
  // It still always revalidates on mount before rendering or redirecting.
  assert.match(classic, /void loadHomepage\(\)\.then\(\(result\) => \{\s*if \(!active\) return;/u);
  assert.match(classic, /\n\s*setState\(result\);\n\s*if \(result\.kind === "AUTHENTICATED"\) \{/u);

  const store = read("lib/identity/recent-access-results.ts");
  assert.doesNotMatch(store, /localStorage|sessionStorage|document\.cookie|indexedDB/u);
});

test("switching changes presentation in place on shared pages and navigates client-side between homes", () => {
  const switcher = read("components/interface-switcher.tsx");
  assert.match(switcher, /if \(path === pathname\) \{\s*selectInterface\(target\);\s*return;\s*\}/u);
  assert.match(switcher, /await \(target === "modern" \? loadAdminDashboard\(\) : loadHomepage\(\)\);/u);
  assert.match(switcher, /router\.push\(destination\);/u);
  assert.match(switcher, /event\.preventDefault\(\);/u);
  assert.match(switcher, /if \(event\.button === 1\) void open\(event, id\);/u);
  assert.doesNotMatch(switcher, /window\.location\.(?:assign|replace|reload|href\s*=)/u);

  for (const path of ["app/teams/page.tsx", "app/pairings/page.tsx"]) {
    const source = read(path);
    assert.match(source, /const formOpen = classicLayout \|\| createOpen;/u, path);
  }
});

test("every live check updates ADMIN link visibility; expiry, revocation and sign-out hide it", () =>
  inBrowser(() => {
    const seen: boolean[] = [];
    const unsubscribe = subscribeToAdminAccess((value) => seen.push(value));
    rememberAdminDashboardResult(authorized);
    rememberAdminDashboardResult({ kind: "FORBIDDEN" });
    rememberHomepageResult(authenticated);
    rememberHomepageResult({ kind: "ANONYMOUS" });
    rememberHomepageResult({
      ...authenticated,
      tournaments: [{ ...authenticated.tournaments[0], roles: ["JUDGE"] }],
    });
    rememberHomepageResult({ kind: "UNAVAILABLE" }); // no information: no change
    rememberAdminDashboardResult({ kind: "UNAVAILABLE" }); // fails closed
    forgetRecentAccessResults();
    unsubscribe();
    rememberAdminDashboardResult(authorized);
    assert.deepEqual(seen, [true, false, true, false, false, false, false]);

    const context = read("components/trialtab-interface-context.tsx");
    assert.match(context, /return subscribeToAdminAccess\(\(access\) => \{\s*authorizedAt\.current = access \? Date\.now\(\) : 0;\s*setHasAdminAccess\(access\);/u);
  }));
