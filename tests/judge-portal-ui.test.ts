import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync("app/judge/judge-portal.tsx", "utf8");

test("Judge Portal initializes authorized tournament context and scopes assignment states", () => {
  assert.match(source, /TournamentOperationsShell/);
  assert.match(source, /selectAuthorizedJudgeTournament/);
  assert.match(source, /URLSearchParams/);
  assert.match(source, /url\.searchParams\.set\("tournamentId", tournamentId\)/);
  assert.match(source, /setSelectedTournamentId\(initialTournament\?\.id \?\? ""\)/);
  assert.match(source, /void loadTournamentRef\.current\(initialTournament\.id/);
  assert.match(source, /assignmentState === "LOADING"/);
  assert.match(source, /assignmentState === "EMPTY"/);
  assert.match(source, /assignmentState === "ERROR"/);
  assert.match(source, /No current pairings are assigned to you/);
  // Judge Portal landing lists rounds; the Ballot opens full width with no sidebar.
  assert.match(source, /Select the round you are scoring to open its Ballot\./);
  assert.match(source, /Back to Judge Portal/);
  assert.match(source, /window\.history\.pushState\(/);
  assert.doesNotMatch(source, /<aside/);
  assert.doesNotMatch(source, /Select a tournament to view your Pairings/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|numtAccount|accessCode/);
});

test("Judge Portal invalidates stale tournament loads before replacing assignments", () => {
  assert.match(source, /const loadGeneration = useRef\(0\)/);
  assert.match(source, /const generation = \+\+loadGeneration\.current/);
  assert.match(source, /if \(generation !== loadGeneration\.current\) return;/);
});

test("Judge Portal initial loading remains safe under React Strict Mode", () => {
  assert.match(source, /const loadTournamentRef = useRef\(loadTournament\)/);
  assert.match(source, /loadTournamentRef\.current = loadTournament/);
  assert.doesNotMatch(source, /initialLoadStarted/);
});

test("Judge Portal guards asynchronous Ballot results and request-time navigation", () => {
  assert.match(source, /const editorRequestGeneration = useRef\(0\)/);
  assert.match(source, /selectedPairingIdRef/);
  assert.match(source, /isCurrentEditorRequest/);
  assert.match(source, /disabled=\{requestState !== "IDLE"\}/);
  assert.match(source, /onNavigate=\{guardUnsavedNavigation\}/);
  assert.match(source, /allowUnloadRef/);
});

test("Judge Portal uses an accessible modal and explicit notices", () => {
  assert.match(source, /<dialog/);
  assert.match(source, /showModal\(\)/);
  assert.match(source, /aria-live="polite"/);
  assert.match(source, /notice\.kind === "ERROR"/);
  assert.match(source, /\{props\.entries\.length\} assigned/);
});
