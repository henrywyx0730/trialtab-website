import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { formatStandingCell } from "../lib/standings/presentation";

const repositoryRoot = process.cwd();

test("root layout uses locally packaged Geist fonts with the existing CSS variables", () => {
  const rootLayout = readFileSync(
    join(repositoryRoot, "app", "layout.tsx"),
    "utf8"
  );
  const geistSans = readFileSync(
    join(repositoryRoot, "node_modules", "geist", "dist", "sans.js"),
    "utf8"
  );
  const geistMono = readFileSync(
    join(repositoryRoot, "node_modules", "geist", "dist", "mono.js"),
    "utf8"
  );

  assert.match(rootLayout, /import \{ GeistSans \} from "geist\/font\/sans"/);
  assert.match(rootLayout, /import \{ GeistMono \} from "geist\/font\/mono"/);
  assert.match(rootLayout, /GeistSans\.variable/);
  assert.match(rootLayout, /GeistMono\.variable/);
  assert.match(geistSans, /variable: "--font-geist-sans"/);
  assert.match(geistMono, /variable: "--font-geist-mono"/);
  assert.doesNotMatch(rootLayout, /next\/font\/google/);
});

test("standings UI and PNG consume API formula metadata", () => {
  const standingsPage = readFileSync(
    join(repositoryRoot, "app", "standings", "page.tsx"),
    "utf8"
  );

  assert.match(standingsPage, /formula\.columns\.map/);
  assert.match(standingsPage, /formula\.fullExplanation/);
  assert.match(standingsPage, /formula\.displayName/);
  assert.match(standingsPage, /formula\.primaryFormula/);
  assert.match(standingsPage, /formula\.rankingOrder/);
  assert.ok(
    standingsPage.match(
      /standingCell\(standing, column\.key, formula\.version\)/g
    )?.length === 1 &&
      standingsPage.includes(
        "standingCell(\n                            standing,\n                            column.key,\n                            formula.version"
      ),
    "the table and PNG paths must share the production formatter"
  );
});

test("standings presentation preserves Legacy precision and v2 display rounding", () => {
  const legacyValue = 100.66666666666667;
  const v2Value = 100.66666666666667;

  const legacyTableValue = formatStandingCell("legacy_v1", "S", legacyValue);
  const legacyPngValue = formatStandingCell("legacy_v1", "S", legacyValue);
  const v2DisplayValue = formatStandingCell(
    "opponent_adjusted_v2",
    "S",
    v2Value
  );

  assert.equal(legacyTableValue, "100.666667");
  assert.equal(legacyPngValue, "100.666667");
  assert.equal(legacyTableValue, legacyPngValue);
  assert.equal(v2DisplayValue, "100.6667");
  assert.equal(legacyValue, 100.66666666666667);
  assert.equal(v2Value, 100.66666666666667);
  assert.equal(formatStandingCell("legacy_v1", "PD", 10), "10");
  assert.equal(formatStandingCell("legacy_v1", "CS", 1.5), "1.5");
});

test("Setup displays active and created formulas read-only without a version selector", () => {
  const setupPage = readFileSync(
    join(repositoryRoot, "app", "setup", "page.tsx"),
    "utf8"
  );

  assert.match(setupPage, /localStorage\.getItem\("activeTournamentId"\)/);
  assert.match(setupPage, /fetch\("\/api\/tournaments"\)/);
  assert.match(
    setupPage,
    /getRankingFormulaMetadata\(activeTournament\.rankingFormulaVersion\)/
  );
  assert.match(setupPage, /activeFormula\.displayName/);
  assert.match(setupPage, /Loading active tournament/);
  assert.match(setupPage, /No active tournament selected/);
  assert.match(setupPage, /Active tournament could not be found/);
  assert.match(setupPage, /Failed to load active tournament/);
  assert.match(setupPage, /formula\.displayName/);
  assert.doesNotMatch(setupPage, /rankingFormulaVersion[^\n]*<select/);
});
