import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const repositoryRoot = process.cwd();

test("normal and historical tournament creation paths set explicit versions", () => {
  const tournamentRoute = readFileSync(
    join(repositoryRoot, "app", "api", "tournaments", "route.ts"),
    "utf8"
  );
  const historicalImporter = readFileSync(
    join(repositoryRoot, "scripts", "import-participants.ts"),
    "utf8"
  );

  assert.match(
    tournamentRoute,
    /rankingFormulaVersion:\s*["']opponent_adjusted_v2["']/
  );
  assert.match(
    historicalImporter,
    /rankingFormulaVersion:\s*["']legacy_v1["']/
  );

  const existingTournamentBranch = historicalImporter.slice(
    historicalImporter.indexOf("if (existing)"),
    historicalImporter.indexOf("return prisma.tournament.create")
  );
  assert.doesNotMatch(existingTournamentBranch, /rankingFormulaVersion\s*:/);
});
