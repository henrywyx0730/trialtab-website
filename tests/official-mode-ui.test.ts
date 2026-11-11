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

test("the root selects the Official home without replacing the Beta implementation", () => {
  assert.match(applicationHome, /OfficialScoringHome/);
  assert.match(applicationHome, /PUBLIC_TRIALTAB_APPLICATION_MODE/);
  assert.match(applicationHome, /function BetaHome/);
});

test("Official workflow pages retain the July operations identity", () => {
  assert.match(operationsShell, /<ClassicTabulatorBrand onNavigate=\{onNavigate\} \/>/u);
  assert.match(operationsShell, /Official Scoring · Current opponent-adjusted scoring engine/u);
  assert.match(operationsShell, /PUBLIC_TRIALTAB_APPLICATION_MODE/u);
  assert.match(officialOperationsHeader, /<ClassicTabulatorBrand \/>/u);
  assert.match(officialHeaderBar, /<TrialTabBrand href="\/" onNavigate=\{onNavigate\} \/>/u);
  assert.match(officialHeaderBar, /<ApplicationModeSwitcher \/>/u);
  // The obsolete July date copy is gone from the shared navigation.
  for (const source of [officialHeaderBar, operationsShell, officialOperationsHeader, officialHome]) {
    assert.doesNotMatch(source, /NUMT Tabulator|July 7 operations interface|July operations interface/u);
  }

  const setup = readFileSync("app/setup/page.tsx", "utf8");
  assert.match(setup, /operator-controlled provisioning action/u);
  const officialSetup = setup.slice(setup.indexOf("function OfficialSetupPage"));
  assert.doesNotMatch(officialSetup, /createTournament\(/u);
  assert.match(officialSetup, /rankingFormulaVersion === "opponent_adjusted_v2"/u);
  assert.match(officialSetup, /This tournament is\s+blocked from Official Scoring/u);

  for (const path of [
    "app/teams/page.tsx",
    "app/pairings/page.tsx",
    "app/ballots/page.tsx",
  ]) {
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
  assert.match(judges, /const \{ navigation \} = useOperationsNavigation\(\);/u);
  assert.match(judges, /homeLink\.returnLabel/u);
  assert.doesNotMatch(judges, /"\/admin"/u);
  assert.doesNotMatch(judges, /Return to dashboard/u);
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
