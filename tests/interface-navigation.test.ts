import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { selectAuthorizedAdminTournament } from "../lib/authorization/admin-dashboard-client";
import {
  impliedInterfaceForPath,
  INTERFACE_COOKIE_NAME,
  interfaceForPath,
  interfaceHomeLink,
  interfaceHref,
  interfacePreferenceCookie,
  parseInterfacePreference,
  readActiveTournamentId,
  switchDestinationPath,
  TRIALTAB_INTERFACES,
} from "../lib/interface-navigation";

const read = (path: string) => readFileSync(path, "utf8");
const OFFICIAL = "https://trialtab.org";

function storage(values: Record<string, string>) {
  return { getItem: (key: string) => values[key] ?? null };
}

test("the interfaces are Classic Tabulator at / and Modern TrialTab at /admin", () => {
  assert.deepEqual(
    TRIALTAB_INTERFACES.map(({ id, path, label }) => [id, path, label]),
    [
      ["classic", "/", "Classic Tabulator"],
      ["modern", "/admin", "Modern TrialTab"],
    ]
  );
  for (const { label } of TRIALTAB_INTERFACES) {
    assert.doesNotMatch(label, /Official|Beta/u);
  }
});

test("homes fix their interface; shared workflow pages keep the selected one", () => {
  assert.equal(impliedInterfaceForPath("/"), "classic");
  assert.equal(impliedInterfaceForPath("/setup"), "classic");
  assert.equal(impliedInterfaceForPath("/admin"), "modern");
  for (const path of [
    "/teams",
    "/judges",
    "/pairings",
    "/ballots",
    "/courtrooms",
    "/ballot-review",
    "/standings",
    "/awards",
    "/championship",
    "/rosters",
    "/admin/bootstrap",
    null,
  ]) {
    assert.equal(impliedInterfaceForPath(path), null, String(path));
    assert.equal(interfaceForPath(path, "modern"), "modern", String(path));
    assert.equal(interfaceForPath(path, "classic"), "classic", String(path));
  }
});

test("switching opens the other home from a home, or the same workflow page otherwise", () => {
  assert.equal(switchDestinationPath("/", "modern"), "/admin");
  assert.equal(switchDestinationPath("/setup", "modern"), "/admin");
  assert.equal(switchDestinationPath("/admin", "classic"), "/");
  assert.equal(switchDestinationPath(null, "classic"), "/");
  assert.equal(switchDestinationPath("/teams", "classic"), "/teams");
  assert.equal(switchDestinationPath("/pairings", "modern"), "/pairings");
});

test("each interface has its own home link", () => {
  assert.deepEqual(interfaceHomeLink("classic"), {
    href: "/",
    navigationLabel: "Official workflow",
    backLabel: "Official workflow",
    returnLabel: "Return to Official workflow",
  });
  assert.deepEqual(interfaceHomeLink("modern"), {
    href: "/admin",
    navigationLabel: "Dashboard",
    backLabel: "Admin dashboard",
    returnLabel: "Return to dashboard",
  });
});

test("Classic to Modern and Modern to Classic carry the active tournament", () => {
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

test("every switch destination stays on the current origin", () => {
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

test("the interface preference is a strict, host-only presentation cookie", () => {
  assert.equal(parseInterfacePreference("modern"), "modern");
  for (const value of [undefined, "", "classic", "Modern", "admin", "modern;", "beta"]) {
    assert.equal(parseInterfacePreference(value), "classic", String(value));
  }
  assert.equal(
    interfacePreferenceCookie("modern", true),
    `${INTERFACE_COOKIE_NAME}=modern; Path=/; Max-Age=31536000; SameSite=Lax; Secure`
  );
  assert.equal(
    interfacePreferenceCookie("classic", false),
    `${INTERFACE_COOKIE_NAME}=classic; Path=/; Max-Age=31536000; SameSite=Lax`
  );
  assert.doesNotMatch(interfacePreferenceCookie("modern", true), /Domain|session/iu);
  assert.notEqual(INTERFACE_COOKIE_NAME, "__Host-numt_session");

  const layout = read("app/layout.tsx");
  assert.match(
    layout,
    /mode\.mode === "official"\s*\? parseInterfacePreference\(\(await cookies\(\)\)\.get\(INTERFACE_COOKIE_NAME\)\?\.value\)\s*: "modern"/u
  );
  assert.match(layout, /assertBuildMatchesRuntimeMode\(mode\)/u);
  assert.match(layout, /<TrialTabInterfaceProvider initial=\{initialInterface\}>/u);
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

  const classic = read("components/official-scoring-home.tsx");
  assert.match(classic, /admins\.find\(\(\{ id \}\) => id === requested\)/u);
  assert.match(classic, /roles\.includes\("ADMIN"\)/u);
});

test("only a Session with live Official ADMIN access sees the interface switch", () => {
  const context = read("components/trialtab-interface-context.tsx");
  assert.match(context, /loadAdminDashboard\(\)/u);
  assert.match(context, /const authorized = result\.kind === "AUTHORIZED";/u);
  assert.match(context, /canSwitch: official && canSwitch/u);
  assert.match(context, /useState\(false\)/u);
  assert.doesNotMatch(context, /localStorage|sessionStorage/u);

  const switcher = read("components/interface-switcher.tsx");
  assert.match(switcher, /if \(!canSwitch\) return null;/u);
  assert.match(switcher, /aria-label="TrialTab interface"/u);
  assert.match(switcher, /aria-current="page"/u);
  assert.doesNotMatch(
    switcher,
    /officialOrigin|betaOrigin|https?:|window\.location\.(?:assign|replace|href\s*=)|fetch\(|method:/u
  );

  const classicHome = read("components/official-scoring-home.tsx");
  assert.match(classicHome, /if \(result\.kind !== "SIGNED_OUT"\) return;\s*forgetAdminAccess\(\);/u);
});

test("Official renders the interface switch and never links to the Beta deployment", () => {
  const switcher = read("components/application-mode-switcher.tsx");
  const officialBranch = switcher.indexOf(
    'if (configuration.mode === "official") return <InterfaceSwitcher />;'
  );
  assert.ok(officialBranch > 0, "Official returns the interface switch");
  assert.ok(
    officialBranch < switcher.indexOf("configuration.officialOrigin"),
    "Official returns before any environment origin is used"
  );
  assert.doesNotMatch(switcher, /betaOrigin/u);

  // Every Official page reaches the switch through the one shared header.
  assert.match(read("components/official-header-bar.tsx"), /<ApplicationModeSwitcher \/>/u);
  for (const path of [
    "components/official-scoring-home.tsx",
    "components/official-operations-header.tsx",
    "components/tournament-operations-shell.tsx",
    "app/setup/page.tsx",
  ]) {
    const source = read(path);
    assert.match(source, /<OfficialHeaderBar\b/u, path);
    assert.doesNotMatch(source, /<ApplicationModeSwitcher \/>/u, path);
  }
});

test("Beta shows its environment, not an interface version, and promises no shared sign-in", () => {
  const switcher = read("components/application-mode-switcher.tsx");
  const beta = switcher.slice(switcher.indexOf("return <InterfaceSwitcher />;"));
  assert.match(beta, /aria-label="TrialTab environment"/u);
  assert.match(beta, /Public Beta/u);
  assert.match(beta, /Separate test site with its own accounts, sign-in, and data\./u);
  assert.match(beta, /Go to the Official site \(separate sign-in\)/u);
  assert.doesNotMatch(beta, /Beta Testing|Official Scoring|aria-current|Classic|Modern/u);
});

test("Modern presentation carries through every shared workflow page in Official", () => {
  const shell = read("components/tournament-operations-shell.tsx");
  assert.match(shell, /useTrialTabInterface\(\)/u);
  assert.match(
    shell,
    /official && \(presentation \? presentation === "classic" : selectedInterface\.classic\)/u
  );
  assert.match(shell, /<TrialTabBrand href="\/admin" onNavigate=\{onNavigate\} \/>/u);
  assert.match(shell, /<ClassicTabulatorBrand onNavigate=\{onNavigate\} \/>/u);
  // Beta keeps its own header unchanged, with the brand linking to "/".
  assert.match(shell, /<TrialTabBrand onNavigate=\{onNavigate\} \/>/u);

  const header = read("components/official-operations-header.tsx");
  assert.match(header, /classic \? <ClassicTabulatorBrand \/> : <TrialTabBrand href="\/admin" \/>/u);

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
    assert.doesNotMatch(source, /^const navigation = /mu, path);
  }
  for (const path of ["app/teams/page.tsx", "app/pairings/page.tsx"]) {
    const source = read(path);
    assert.match(source, /const \{ classic: classicLayout \} = useTrialTabInterface\(\);/u, path);
    assert.doesNotMatch(source, /officialMode/u, path);
  }
  for (const path of [
    "app/courtrooms/page.tsx",
    "app/ballot-review/page.tsx",
    "app/standings/page.tsx",
    "app/awards/page.tsx",
    "app/championship/page.tsx",
    "app/rosters/page.tsx",
  ]) {
    const source = read(path);
    // Rendered before the page's own padded <main>, never inside it.
    assert.match(source, /return \(\s*<>\s*<OfficialOperationsHeader \/>\s*<main /u, path);
    assert.match(source, /const \{ backHref \} = useOperationsNavigation\(\);/u, path);
    assert.match(source, /<Link href=\{backHref\}/u, path);
    assert.doesNotMatch(source, /<Link href="\/" className="text-sm text-black hover:underline">/u, path);
  }

  const context = read("components/trialtab-interface-context.tsx");
  // Beta keeps its established links exactly.
  assert.match(context, /interfaceHomeLink\(official \? selected : "modern"\)/u);
  assert.match(context, /backHref: official \? homeLink\.href : "\/"/u);

  const admin = read("app/admin/page.tsx");
  assert.match(admin, /presentation="modern"/u);
  assert.match(admin, /mode === "beta"\s*\? \(\[\{ href: "\/", label: "Home" \}\] as const\)/u);
  assert.match(admin, /\{ action: "SIGN_OUT", label: "Sign out" \}/u);
});

test("Official policy branches stay bound to the deployment mode, not the interface", () => {
  const setup = read("app/setup/page.tsx");
  assert.match(setup, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "official" \? \(\s*<OfficialSetupPage \/>/u);
  const home = read("app/page.tsx");
  assert.match(home, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "official" \? \(\s*<OfficialScoringHome \/>/u);
  const reconciliation = read("app/reconciliation/page.tsx");
  assert.match(reconciliation, /mode === "official" \? <OfficialModeNotice \/>/u);
  const standings = read("app/standings/page.tsx");
  assert.match(standings, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "official" && selectedTournamentId \?/u);
  const admin = read("app/admin/page.tsx");
  assert.match(admin, /PUBLIC_TRIALTAB_APPLICATION_MODE\.mode === "beta"\s*\? \(\[\s*\{\s*href: "\/reconciliation"/u);
});

test("one shared Official header fixes the switch position independently of the page", () => {
  const bar = read("components/official-header-bar.tsx");
  // Desktop: brand, flexible gap, page links, the switch, then a fixed-width Sign out slot, so the
  // switch sits at the upper right directly left of Sign out on every page.
  assert.match(bar, /md:grid-cols-\[minmax\(0,1fr\)_auto_auto_auto\]/u);
  assert.match(bar, /col-span-3 row-start-2 flex min-h-11 items-center justify-end empty:hidden md:col-span-1 md:col-start-3 md:row-start-1/u);
  assert.match(bar, /col-start-3 row-start-1 flex min-h-11 min-w-16 items-center justify-end md:col-start-4/u);
  assert.match(bar, /\{links\}[\s\S]*<ApplicationModeSwitcher \/>[\s\S]*\{signOut\}/u);
  assert.match(bar, /mx-auto grid max-w-6xl/u);

  // Each Official header site places the bar outside its own content container.
  const shell = read("components/tournament-operations-shell.tsx");
  assert.match(shell, /<div className="min-h-screen bg-white text-black">\s*<OfficialHeaderBar/u);
  const classicHome = read("components/official-scoring-home.tsx");
  assert.match(classicHome, /<div className="min-h-screen bg-white text-black">\s*<OfficialHeaderBar/u);
  assert.match(classicHome, /className=\{OFFICIAL_HEADER_ACTION_CLASS\}/u);
  const setup = read("app/setup/page.tsx");
  assert.match(setup, /<div className="min-h-screen bg-white text-black">\s*<OfficialHeaderBar brand=\{<ClassicTabulatorBrand \/>\} \/>/u);
  // The shell passes its page links and its Sign out to separate slots.
  assert.match(shell, /signOut=\{signOutItem \? signOutButton\(signOutItem\.label\) : null\}/u);
  assert.match(shell, /<nav aria-label="Tournament operations" className=\{OFFICIAL_HEADER_LINKS_CLASS\}>/u);
});
