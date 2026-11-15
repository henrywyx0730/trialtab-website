import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const officialHome = readFileSync("components/official-scoring-home.tsx", "utf8");
const applicationHome = readFileSync("app/page.tsx", "utf8");
const operationsShell = readFileSync(
  "components/tournament-operations-shell.tsx",
  "utf8"
);
const officialOperationsHeader = readFileSync(
  "components/official-operations-header.tsx",
  "utf8"
);
const officialHeaderBar = readFileSync("components/official-header-bar.tsx", "utf8");

test("Official Scoring recovers the authentic July 7 tab-room workflow order", () => {
  const labels = [
    "Setup Tournament",
    "Teams",
    "Pairings",
    "Courtroom Schedule",
    "Paper Ballot Entry",
    "Ballot Review",
    "Standings / Export",
    "Individual Awards",
    "Championship Round",
  ];
  let previous = -1;
  for (const label of labels) {
    const index = officialHome.indexOf(label);
    assert.ok(index > previous, `${label} is missing or out of order`);
    previous = index;
  }
  // The Classic brand lives in the shared Official header; the July workflow page is unchanged.
  assert.match(officialHome, /<ClassicTabulatorBrand \/>/);
  assert.match(officialHeaderBar, /<TrialTabBrand href="\/" onNavigate=\{onNavigate\} \/>/);
  assert.match(officialHome, /Paper Ballot Tabulation System/);
});

test("Official mode uses current authenticated tournament data and refuses legacy rankings", () => {
  assert.match(officialHome, /loadHomepage/);
  assert.match(officialHome, /opponent_adjusted_v2/);
  assert.match(officialHome, /Current opponent-adjusted scoring is required/);
  assert.doesNotMatch(officialHome, /numtAccount/);
  assert.doesNotMatch(officialHome, /accessCode/);
});

test("the root serves the Modern home in both modes; the Classic home is no longer routed", () => {
  assert.doesNotMatch(applicationHome, /OfficialScoringHome/);
  assert.match(applicationHome, /PUBLIC_TRIALTAB_APPLICATION_MODE/);
  assert.match(applicationHome, /function ModernHome/);
  assert.match(applicationHome, /officialHomeDestination/);
});

test("Official workflow pages use the shared Modern header and keep the current scoring identity", () => {
  assert.match(operationsShell, /PUBLIC_TRIALTAB_APPLICATION_MODE/u);
  assert.match(operationsShell, /<OfficialHeaderBar/u);
  assert.match(officialOperationsHeader, /<OfficialHeaderBar/u);
  assert.match(officialHeaderBar, /<ApplicationModeSwitcher \/>/u);
  for (const source of [officialHeaderBar, operationsShell, officialOperationsHeader]) {
    assert.doesNotMatch(source, /NUMT Tabulator|July 7 operations interface|July operations interface/u);
  }

  // The retired Official setup page only redirects; tournament creation stays operator-controlled.
  const setup = readFileSync("app/setup/page.tsx", "utf8");
  const officialSetup = setup.slice(setup.indexOf("function RetiredOfficialSetupRedirect"), setup.indexOf("export default function SetupPage"));
  assert.doesNotMatch(officialSetup, /createTournament\(|fetch\(/u);
  assert.match(officialSetup, /router\.replace\(/u);

  for (const path of ["app/teams/page.tsx", "app/pairings/page.tsx", "app/ballots/page.tsx"]) {
    assert.match(readFileSync(path, "utf8"), /TournamentOperationsShell/u);
  }
  for (const path of [
    "app/courtrooms/page.tsx",
    "app/ballot-review/page.tsx",
    "app/standings/page.tsx",
    "app/awards/page.tsx",
    "app/championship/page.tsx",
  ]) {
    assert.match(readFileSync(path, "utf8"), /OfficialOperationsHeader/u);
  }
});

test("Official Judges management uses the mode-aware workflow link", () => {
  const judges = readFileSync("app/judges/page.tsx", "utf8");
  assert.match(judges, /const \{ homeLink, navigation \} = useOperationsNavigation\(\);/u);
  assert.match(judges, /homeLink\.returnLabel/u);
  assert.doesNotMatch(judges, /"\/admin"/u);
  assert.doesNotMatch(judges, /Return to dashboard/u);
});

test("Judges shows one left-aligned Back to Dashboard link that keeps the tournament", () => {
  const judges = readFileSync("app/judges/page.tsx", "utf8");
  assert.match(
    judges,
    /href=\{`\$\{homeLink\.href\}\?tournamentId=\$\{encodeURIComponent\(selectedTournament\.id\)\}`\}[^>]*>\s*← Back to Dashboard\s*<\/Link>/u
  );
  // The header keeps Sign out but not a second Dashboard link.
  assert.match(judges, /const headerNavigation = navigation\.filter\(\(item\) => "action" in item\);/u);
  assert.match(judges, /<TournamentOperationsShell navigation=\{headerNavigation\}>/u);
  assert.doesNotMatch(judges, /<TournamentOperationsShell navigation=\{navigation\}>/u);
});

test("July workflow pages ignore responses for a tournament that is no longer selected", () => {
  for (const path of [
    "app/ballot-review/page.tsx",
    "app/courtrooms/page.tsx",
    "app/awards/page.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /let current = true;/u, path);
    assert.match(source, /if \(!current\) return;/u, path);
    assert.match(source, /return \(\) => \{\n\s+current = false;\n\s+\};\n\s+\}, \[selectedTournamentId\]\);/u, path);
  }
  const championship = readFileSync("app/championship/page.tsx", "utf8");
  assert.match(championship, /loadChampionship\(selectedTournamentId, \(\) => current\)/u);
  assert.match(championship, /if \(!isCurrent\(\)\) return;/u);
  const standings = readFileSync("app/standings/page.tsx", "utf8");
  assert.match(standings, /if \(cancelled\) return;/u);
});

test("the active UI carries only the TrialTab brand: no legacy product name or July copy", () => {
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (path !== join("app", "generated")) walk(path);
      } else if (/\.(tsx|ts)$/u.test(entry.name)) {
        files.push(path);
      }
    }
  };
  walk("app");
  walk("components");
  assert.ok(files.length > 20);
  for (const path of files) {
    assert.doesNotMatch(
      readFileSync(path, "utf8"),
      /NUMT Tabulator|July 7 operations interface|July operations interface/u,
      path
    );
  }
});
