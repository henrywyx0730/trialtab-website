import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { selectAuthorizedAdminTournament } from "../lib/authorization/admin-dashboard-client";
import { officialHomeDestination, type HomepageTournament } from "../lib/identity/homepage-client";
import {
  expiredInterfacePreferenceCookie,
  INTERFACE_COOKIE_NAME,
  interfaceHomeLink,
  interfaceHref,
  readActiveTournamentId,
} from "../lib/interface-navigation";

const read = (path: string) => readFileSync(path, "utf8");
const OFFICIAL = "https://trialtab.org";

function storage(values: Record<string, string>) {
  return { getItem: (key: string) => values[key] ?? null };
}

function tournament(id: string, roles: HomepageTournament["roles"]): HomepageTournament {
  return { id, name: id, rounds: 4, format: "6v6", rankingFormulaVersion: "opponent_adjusted_v2", roles };
}

// ---------------------------------------------------------------------------
// Modern TrialTab is the only interface; Classic is retired from production routing.
// ---------------------------------------------------------------------------

test("Official: ADMINs open the Modern dashboard; a single-tournament Judge opens the Judge Portal", () => {
  const admin = tournament("numt-2026-fall", ["ADMIN"]);
  const dual = tournament("numt-2026-fall", ["ADMIN", "JUDGE"]);
  const judge = tournament("numt-2026-fall", ["JUDGE"]);
  const other = tournament("second", ["ADMIN"]);
  // Without a requested tournament the dashboard picks an authorized one itself.
  assert.equal(officialHomeDestination([admin], null), "/admin");
  // ADMIN + JUDGE lands on administration; the Judge Portal is one click away.
  assert.equal(officialHomeDestination([dual], null), "/admin");
  // A requested tournament is carried only if this account administers it.
  assert.equal(officialHomeDestination([admin, other], "second"), "/admin?tournamentId=second");
  assert.equal(officialHomeDestination([admin, other], "foreign"), "/admin");
  assert.equal(officialHomeDestination([judge], null), "/judge?tournamentId=numt-2026-fall");
  // A Judge never receives an ADMIN destination, even when asking for one.
  assert.equal(officialHomeDestination([judge], "numt-2026-fall"), "/judge?tournamentId=numt-2026-fall");
  // Several Judge tournaments, participants, or nothing: the authorized home list.
  assert.equal(officialHomeDestination([judge, tournament("other", ["JUDGE"])], null), null);
  assert.equal(officialHomeDestination([tournament("p", ["PARTICIPANT"])], null), null);
  assert.equal(officialHomeDestination([], null), null);
  assert.equal(
    officialHomeDestination([tournament("a&b=c", ["ADMIN"])], "a&b=c"),
    "/admin?tournamentId=a%26b%3Dc"
  );
});

test("the root serves the Modern home in both modes and never routes the Classic home", () => {
  const home = read("app/page.tsx");
  assert.match(home, /export default function Home\(\) \{\s*return <ModernHome \/>;\s*\}/u);
  assert.doesNotMatch(home, /OfficialScoringHome|official-scoring-home"/u);
  assert.match(home, /if \(official && result\.kind === "AUTHENTICATED"\) \{/u);
  assert.match(home, /router\.replace\(destination\);/u);
  // Official has no interface switch row; Beta keeps its environment notice.
  assert.match(home, /\{official \? null : \(\s*<div className="flex justify-end border-b border-neutral-200 py-3">\s*<ApplicationModeSwitcher \/>/u);
});

test("the legacy Classic setup URL opens the Modern dashboard with the same tournament", () => {
  const setup = read("app/setup/page.tsx");
  assert.match(setup, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "official" \? \(\s*<RetiredOfficialSetupRedirect \/>/u);
  assert.match(setup, /router\.replace\(interfaceHref\("\/admin", readActiveTournamentId\(window\.location\.search, storage\)\)\);/u);
  assert.doesNotMatch(setup, /ClassicTabulatorBrand|Official workflow/u);
  // The Modern dashboard no longer links to the retired page in Official.
  const admin = read("app/admin/page.tsx");
  assert.match(admin, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "beta" \? \(\s*<section aria-label="Beta tools">[\s\S]*?<Link\s+href="\/setup"/u);
  assert.equal(admin.match(/href="\/setup"/gu)?.length, 1);
});

test("no interface switch is rendered and no presentation cookie is read; old cookies are removed", () => {
  const switcher = read("components/application-mode-switcher.tsx");
  assert.match(switcher, /if \(configuration\.mode === "official"\) return null;/u);
  assert.doesNotMatch(switcher, /InterfaceSwitcher/u);

  const layout = read("app/layout.tsx");
  assert.doesNotMatch(layout, /cookies\(\)|INTERFACE_COOKIE_NAME|parseInterfacePreference|initial=/u);
  assert.match(layout, /<TrialTabInterfaceProvider>/u);

  const context = read("components/trialtab-interface-context.tsx");
  // A legacy Classic cookie is expired, never read, and never written again.
  assert.match(context, /document\.cookie = expiredInterfacePreferenceCookie\(/u);
  assert.equal(context.match(/document\.cookie =/gu)?.length, 1);
  assert.doesNotMatch(context, /interfacePreferenceCookie\(|impliedInterfaceForPath|setPreference/u);
  assert.match(context, /selected: "modern",\s*recorded: "modern",/u);
  assert.match(context, /return \{ \.\.\.value, classic: false \};/u);
  assert.equal(
    expiredInterfacePreferenceCookie(true),
    `${INTERFACE_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax; Secure`
  );
  assert.doesNotMatch(expiredInterfacePreferenceCookie(true), /Domain/iu);

  // Nothing routed in production imports the retired switch or Classic home.
  for (const path of [
    "app/page.tsx",
    "app/layout.tsx",
    "app/setup/page.tsx",
    "app/admin/page.tsx",
    "components/official-header-bar.tsx",
    "components/tournament-operations-shell.tsx",
  ]) {
    const source = read(path);
    assert.doesNotMatch(source, /from "@\/components\/(?:interface-switcher|official-scoring-home)"/u, path);
  }
});

test("ADMIN access only redirects links; it is a live server check that grants nothing", () => {
  const context = read("components/trialtab-interface-context.tsx");
  assert.match(context, /loadAdminDashboard\(\)/u);
  assert.match(context, /const authorized = result\.kind === "AUTHORIZED";/u);
  assert.match(context, /hasAdminAccess: official && hasAdminAccess/u);
  assert.match(context, /useState\(false\)/u);
  assert.doesNotMatch(context, /localStorage|sessionStorage/u);

  const shell = read("components/tournament-operations-shell.tsx");
  assert.match(shell, /<TrialTabBrand\s+href=\{selectedInterface\.hasAdminAccess \? "\/admin" : "\/"\}\s+onNavigate=\{onNavigate\}\s+\/>/u);
  const header = read("components/official-operations-header.tsx");
  assert.match(header, /<TrialTabBrand href=\{hasAdminAccess \? "\/admin" : "\/"\} \/>/u);
});

test("ADMIN + JUDGE moves between administration and judging without signing out", () => {
  const admin = read("app/admin/page.tsx");
  assert.match(admin, /selectedTournament\?\.judge\s*\? \[\{ href: judgePortalHref\(selectedTournament\.id\), label: "Judge Portal" \}\]/u);
  const portal = read("app/judge/judge-portal.tsx");
  assert.match(
    portal,
    /hasAdminAccess\s*\? \{ href: "\/admin", label: "Admin dashboard" \}\s*: \{ href: "\/", label: "Home" \}/u
  );
});

test("Modern workflow pages return to the dashboard", () => {
  for (const path of [
    "app/teams/page.tsx",
    "app/pairings/page.tsx",
    "app/ballots/page.tsx",
    "app/judges/page.tsx",
    "app/reconciliation/page.tsx",
  ]) {
    const source = read(path);
    assert.match(source, /useOperationsNavigation\(\)/u, path);
    assert.doesNotMatch(source, /OPERATIONS_HOME_LINK/u, path);
  }
  for (const path of [
    "app/standings/page.tsx",
    "app/courtrooms/page.tsx",
    "app/ballot-review/page.tsx",
    "app/awards/page.tsx",
    "app/championship/page.tsx",
    "app/rosters/page.tsx",
    "app/setup/page.tsx",
  ]) {
    const source = read(path);
    assert.match(source, /const \{ homeLink, navigation \} = useOperationsNavigation\(\);/u, path);
    assert.doesNotMatch(source, /OPERATIONS_HOME_LINK/u, path);
    // These pages share the Modern shell and its "← Admin dashboard" link.
    assert.match(source, /<TournamentOperationsShell navigation=\{navigation\}>/u, path);
    assert.match(source, /← \{homeLink\.backLabel\}/u, path);
    assert.doesNotMatch(source, /OfficialOperationsHeader/u, path);
  }
  const context = read("components/trialtab-interface-context.tsx");
  assert.match(context, /const homeLink = interfaceHomeLink\("modern"\);/u);
  assert.match(context, /backHref: official \? homeLink\.href : "\/"/u);
  assert.deepEqual(interfaceHomeLink("modern"), {
    href: "/admin",
    navigationLabel: "Dashboard",
    backLabel: "Admin dashboard",
    returnLabel: "Return to dashboard",
  });
});

test("Official policy branches stay bound to the deployment mode", () => {
  const reconciliation = read("app/reconciliation/page.tsx");
  assert.match(reconciliation, /mode === "official" \? <OfficialModeNotice \/>/u);
  const standings = read("app/standings/page.tsx");
  assert.match(standings, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "official" && selectedTournamentId \?/u);
  const admin = read("app/admin/page.tsx");
  assert.match(admin, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "beta"\s*\? \(\[\s*\{\s*href: "\/reconciliation"/u);
  // The Classic home's legacy-formula warning is carried onto the Modern dashboard.
  assert.match(admin, /selectedTournament\.rankingFormulaVersion !== "opponent_adjusted_v2"/u);
  assert.match(admin, /This tournament is blocked from\s+Official Scoring\./u);
});

test("Beta shows its environment and promises no shared sign-in", () => {
  const switcher = read("components/application-mode-switcher.tsx");
  const beta = switcher.slice(switcher.indexOf('return null;'));
  assert.match(beta, /aria-label="TrialTab environment"/u);
  assert.match(beta, /Public Beta/u);
  assert.match(beta, /Separate test site with its own accounts, sign-in, and data\./u);
  assert.doesNotMatch(beta, /Classic|Modern/u);
});

test("carried tournaments become a single, encoded tournamentId parameter", () => {
  assert.equal(
    interfaceHref("/admin", "numt-2026-fall"),
    "/admin?tournamentId=numt-2026-fall"
  );
  assert.equal(interfaceHref("/", "numt-2026-fall"), "/?tournamentId=numt-2026-fall");
  assert.equal(interfaceHref("/teams", "numt-2026-fall"), "/teams?tournamentId=numt-2026-fall");
  assert.equal(interfaceHref("/admin", null), "/admin");
  assert.equal(interfaceHref("/", ""), "/");
  assert.equal(interfaceHref("/", " padded "), "/");
  assert.equal(interfaceHref("/", "x".repeat(129)), "/");
});

test("every carried destination stays on the current origin", () => {
  for (const hostile of [
    "//beta.trialtab.org",
    "https://beta.trialtab.org/admin",
    "a&tournamentId=other#x",
    "../../evil",
    "numt-2026-fall?x=//evil.example",
  ]) {
    for (const path of ["/", "/admin", "/teams"]) {
      const href = interfaceHref(path, hostile);
      assert.match(href, /^\/(?!\/)/u, href);
      const url = new URL(href, OFFICIAL);
      assert.equal(url.origin, OFFICIAL, href);
      assert.equal(url.pathname, path, href);
      assert.equal(url.searchParams.get("tournamentId"), hostile);
      assert.deepEqual([...url.searchParams.keys()], ["tournamentId"]);
    }
  }
});

test("the URL tournament wins over the remembered tournament", () => {
  const remembered = storage({ activeTournamentId: "remembered" });
  assert.equal(readActiveTournamentId("?tournamentId=current", remembered), "current");
  assert.equal(readActiveTournamentId("", remembered), "remembered");
  assert.equal(readActiveTournamentId("?tournamentId=", remembered), "remembered");
  assert.equal(readActiveTournamentId("", storage({})), null);
  assert.equal(readActiveTournamentId("", null), null);
  assert.equal(
    readActiveTournamentId("", {
      getItem() {
        throw new Error("storage blocked");
      },
    }),
    null
  );
});

test("a carried tournament grants nothing: Modern re-authorizes it and refuses others", () => {
  const authorized = [
    { id: "numt-2026-fall", name: "NUMT 2026 Fall" },
    { id: "second", name: "Second" },
  ] as unknown as Parameters<typeof selectAuthorizedAdminTournament>[0];
  assert.equal(
    selectAuthorizedAdminTournament(authorized, "numt-2026-fall", "second")?.id,
    "numt-2026-fall"
  );
  assert.equal(selectAuthorizedAdminTournament(authorized, "foreign", "second"), null);
  assert.equal(selectAuthorizedAdminTournament(authorized, null, "second")?.id, "second");
  assert.equal(selectAuthorizedAdminTournament([], null, null), undefined);

});

