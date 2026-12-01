import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const repositoryRoot = process.cwd();

test("public provisioning is disabled while trusted defaults and historical imports remain versioned", () => {
  const tournamentRoute = readFileSync(
    join(repositoryRoot, "app", "api", "tournaments", "route.ts"),
    "utf8"
  );
  const adminMutations = readFileSync(
    join(
      repositoryRoot,
      "lib",
      "authorization",
      "critical-admin-mutations.ts"
    ),
    "utf8"
  );
  const schema = readFileSync(
    join(repositoryRoot, "prisma", "schema.prisma"),
    "utf8"
  );
  const historicalImporter = readFileSync(
    join(repositoryRoot, "scripts", "import-participants.ts"),
    "utf8"
  );

  assert.match(tournamentRoute, /handleTournamentCreation/);
  const provisioningHandler = adminMutations.slice(
    adminMutations.indexOf("async function createTournament"),
    adminMutations.indexOf("async function updateTournament")
  );
  assert.match(provisioningHandler, /isPlatformAdminUser\(/);
  assert.match(provisioningHandler, /error:\s*["']FORBIDDEN["']/);
  assert.match(
    provisioningHandler,
    /rankingFormulaVersion:\s*["']opponent_adjusted_v2["']/
  );
  assert.match(
    schema,
    /rankingFormulaVersion\s+RankingFormulaVersion\s+@default\(opponent_adjusted_v2\)/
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
