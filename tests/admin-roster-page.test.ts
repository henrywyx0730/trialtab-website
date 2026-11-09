import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Official Roster page uses the shared ADMIN tournament selection and fails closed", () => {
  const source = readFileSync("app/rosters/page.tsx", "utf8");
  // Tournament context: ADMIN-only list, explicit ?tournamentId, then remembered.
  assert.match(source, /loadAdminDashboard\(\)/);
  assert.match(source, /selectAuthorizedAdminTournament\(/);
  assert.match(source, /get\("tournamentId"\)/);
  assert.match(source, /localStorage\.getItem\("activeTournamentId"\)/);
  assert.match(source, /localStorage\.setItem\("activeTournamentId"/);
  assert.match(source, /This tournament is unavailable or your ADMIN access has changed\./);
  assert.doesNotMatch(source, /fetch\("\/api\/tournaments"/);
  assert.doesNotMatch(source, /setSelectedTournamentId\(data\[0\]/);
  // Pairings come from the validated loader and are bound to their tournament.
  assert.match(source, /loadAdminPairings\(tournamentId\)/);
  assert.match(source, /loadedPairings\.tournamentId === selectedTournamentId/);
  assert.doesNotMatch(source, /fetch\(`\/api\/pairings/);
  // Save waits for the selected pairing's saved roster.
  assert.match(source, /disabled=\{saving \|\| !rosterReady\}/);
  assert.match(source, /if \(id === selectedTournamentId\) return;/);
  assert.match(source, /if \(id === selectedPairingId\) return;/);
});

test("Official Roster tournament selector offers only real tournaments", () => {
  const source = readFileSync("app/rosters/page.tsx", "utf8");
  const start = source.indexOf("onChange={(e) => selectTournament(e.target.value)}");
  assert.ok(start > 0);
  const selectBody = source.slice(start, source.indexOf("</select>", start));
  assert.doesNotMatch(selectBody, /Please Select/);
});
