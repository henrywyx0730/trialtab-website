import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { calculateBallotResult } from "../../lib/ballots/ballot-result";
import {
  parseReconciliationSnapshot,
  reconciliationScoreKeys,
  type ReconciliationSnapshot,
  type SnapshotBallot,
} from "../../lib/reconciliation/snapshot-format";
import { calculateStandings } from "../../lib/standings";
import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");
const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
const officialMode = process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE === "official";
const passphrase = "rehearsal comparison passphrase";
const BETA_JUDGE = "Henry Wu (Beta re-entry)";
const OFFICIAL_JUDGE = "Caldecott Yuan";

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends object ? Mutable<T[K]> : T[K] };

async function authenticatedContext(browser: Browser, token: string) {
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: state.cookieName,
      value: token,
      url: state.baseURL,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  return context;
}

async function mutate(page: Page, method: string, url: string, body: unknown) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const me = await fetch("/api/auth/me", { cache: "no-store" });
      const { csrfToken } = (await me.json()) as { csrfToken?: string };
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json", "x-numt-csrf": csrfToken ?? "" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    },
    { method, url, body }
  );
}

async function requestSnapshot(page: Page, tournamentId: string, secret = passphrase) {
  return mutate(page, "POST", "/api/reconciliation/snapshot", { tournamentId, passphrase: secret });
}

async function betaSnapshot(page: Page, tournamentId: string) {
  const response = await requestSnapshot(page, tournamentId);
  expect(response.status).toBe(200);
  const parsed = parseReconciliationSnapshot(response.body);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.snapshot;
}

function sixBySixPairing(snapshot: ReconciliationSnapshot) {
  const pairing = snapshot.pairings.find(
    (entry) =>
      entry.prosecutionTeamNumber === state.sixBySix.teams.prosecution.teamNumber &&
      entry.defenseTeamNumber === state.sixBySix.teams.defense.teamNumber
  );
  if (!pairing) throw new Error("The 6v6 fixture pairing is missing from the snapshot.");
  return pairing;
}

// Records a real, disposable paper Ballot in Beta through the ADMIN API.
async function ensureBetaBallot(page: Page) {
  const existing = await betaSnapshot(page, state.sixBySix.tournament.id);
  if (sixBySixPairing(existing).ballots.some((entry) => entry.judgeName === BETA_JUDGE)) return;
  const scores = reconciliationScoreKeys("6v6").map((key) => {
    const [side, category, slot] = key.split(":");
    return {
      side,
      category,
      slot: slot === "none" ? null : Number(slot),
      value: side === "P" ? 8 : 7,
      comment: key === "P:opening:none" ? "Beta reviewer note" : null,
    };
  });
  const created = await mutate(page, "POST", "/api/ballots", {
    pairingId: state.sixBySix.pairing.id,
    judgeName: BETA_JUDGE,
    scores,
    awardNominations: [],
  });
  expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
}

function withStandings(snapshot: Mutable<ReconciliationSnapshot>) {
  const calculation = calculateStandings(
    "opponent_adjusted_v2",
    snapshot.teams.map((team) => ({ id: team.teamNumber, teamNumber: team.teamNumber, name: team.name })),
    snapshot.pairings
      .filter((entry) => !entry.championship)
      .map((entry) => ({
        prosecutionId: entry.prosecutionTeamNumber,
        defenseId: entry.defenseTeamNumber,
        prosecutionAllLossPenalty: entry.prosecutionAllLossPenalty,
        defenseAllLossPenalty: entry.defenseAllLossPenalty,
        ballots: entry.ballots
          .filter((candidate) => candidate.counted)
          .map((candidate) => ({
            submitted: true,
            prosecutionTotal: candidate.prosecutionTotal,
            defenseTotal: candidate.defenseTotal,
          })),
      }))
  );
  snapshot.standings = {
    status: "AVAILABLE",
    rows: calculation.standings.map((standing, index) => ({
      rank: index + 1,
      teamNumber: standing.teamNumber,
      rankingWins: standing.rankingWins,
      rawWins: standing.rawWins,
      rawLosses: standing.rawLosses,
      allLossPenaltyCount: standing.allLossPenaltyCount,
      PD: standing.PD,
      OAP: standing.OAP,
      S: standing.S,
      opponents: [...standing.opponents],
    })),
  };
  return snapshot;
}

// A file claiming to be Official in which Caldecott scored the same pairing
// as the Beta re-entry. Its stored results are consistent with its scores.
function officialCopy(
  beta: ReconciliationSnapshot,
  change: (ballot: Mutable<SnapshotBallot>) => void = (ballot) => {
    ballot.scores[0].value = 9;
    ballot.scores[0].commentFingerprint = "a".repeat(64);
  }
) {
  const official = structuredClone(beta) as Mutable<ReconciliationSnapshot>;
  official.source = { ...official.source, mode: "official", dataPartition: "official", origin: "https://trialtab.org" };
  const ballot = sixBySixPairing(official).ballots.find((entry) => entry.judgeName === BETA_JUDGE) as Mutable<SnapshotBallot>;
  ballot.judgeName = OFFICIAL_JUDGE;
  ballot.position = "PRESIDING";
  ballot.provenance = "JUDGE_ONLINE";
  change(ballot);
  const result = calculateBallotResult(ballot.scores.map(({ key, value }) => ({ side: key[0], value })));
  ballot.prosecutionTotal = result.prosecutionTotal;
  ballot.defenseTotal = result.defenseTotal;
  ballot.winner = result.winnerSide ?? "TIE";
  ballot.margin = result.margin;
  return withStandings(official);
}

function officialBallot(snapshot: ReconciliationSnapshot) {
  return sixBySixPairing(snapshot).ballots.find((entry) => entry.judgeName === OFFICIAL_JUDGE) as Mutable<SnapshotBallot>;
}

async function upload(page: Page, snapshot: unknown, name = "official.json") {
  await page.getByLabel("Official snapshot file").setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot)),
  });
  await page.getByLabel("Comparison passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Load and check", exact: true }).click();
}

function withoutTimestamp(snapshot: ReconciliationSnapshot) {
  return { ...snapshot, source: { ...snapshot.source, generatedAt: "" } };
}

function rowFor(page: Page, scope: ReturnType<Page["getByRole"]>, label: string | RegExp) {
  return scope.getByRole("row").filter({
    has: page.getByRole("rowheader", typeof label === "string" ? { name: label, exact: true } : { name: label }),
  });
}

test.describe("Beta Scoring Reconciliation", () => {
  test.skip(officialMode, "Scoring Reconciliation comparison runs only in Beta Testing.");

  test("compares an independent Official Judge with a real Beta Ballot", async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/reconciliation?tournamentId=${encodeURIComponent(state.sixBySix.tournament.id)}`);
      await expect(page.getByRole("heading", { name: "Scoring Reconciliation", exact: true })).toBeVisible();
      await expect(page.getByRole("note")).toContainText("Official Scoring is the authoritative live record.");
      await expect(page.getByRole("note")).toContainText("unsigned copy");

      await ensureBetaBallot(page);
      const before = await betaSnapshot(page, state.sixBySix.tournament.id);
      const official = officialCopy(before);

      const requests: Array<{ path: string; body: string | null }> = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith("/api/")) requests.push({ path, body: request.postData() });
      });
      await upload(page, official);

      const correspondence = page.getByRole("region", { name: "Tournament correspondence" });
      await expect(correspondence).toBeVisible();
      await expect(correspondence.getByText("Uploaded file labelled Official · unsigned", { exact: true })).toBeVisible();
      await expect(correspondence.getByText("Beta Testing · read live from this deployment", { exact: true })).toBeVisible();
      await expect(correspondence.getByText(state.sixBySix.tournament.name, { exact: true })).toHaveCount(2);
      await expect(
        correspondence.getByRole("listitem").filter({ hasText: "Team names for each team number" })
      ).toContainText("Consistent");
      await expect(page.getByRole("heading", { name: "Scoring agreement" })).toHaveCount(0);

      const integrity = page.getByRole("region", { name: "Calculation integrity" });
      await expect(integrity.getByText("Calculations verified", { exact: true })).toHaveCount(2);

      await correspondence.getByRole("checkbox", { name: /describe the same event/u }).check();
      await expect(page.getByRole("heading", { name: "Scoring agreement" })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Across the two datasets" })).toContainText(
        "Independent scoring differences"
      );

      const comparison = page.getByRole("article", { name: `Ballot comparison: ${OFFICIAL_JUDGE} ↔ ${BETA_JUDGE}` });
      await expect(comparison).toBeVisible();
      await expect(comparison).toContainText("Independent scoring difference");
      await expect(comparison).toContainText("Uploaded file: calculations verified");
      await expect(comparison).toContainText("Beta: calculations verified");
      await expect(comparison).not.toContainText("Calculation mismatch");
      const opening = rowFor(page, comparison, "Prosecution · Opening Statement");
      await expect(opening.getByRole("cell").nth(0)).toHaveText("9");
      await expect(opening.getByRole("cell").nth(1)).toHaveText("8");
      await expect(opening.getByRole("cell").nth(2)).toHaveText("Different");
      const judge = rowFor(page, comparison, /^Judge/u);
      await expect(judge).toContainText(OFFICIAL_JUDGE);
      await expect(judge).toContainText(BETA_JUDGE);
      await expect(judge).toContainText("Different Judges");
      await expect(rowFor(page, comparison, "Prosecution · Opening Statement · comment")).toContainText("Different");
      await expect(rowFor(page, comparison, "Prosecution total")).toContainText("Different");
      await expect(page.getByText("Beta reviewer note")).toHaveCount(0);

      expect(requests.map(({ path }) => path).sort()).toEqual(["/api/auth/me", "/api/reconciliation/snapshot"]);
      const sent = requests.find(({ path }) => path === "/api/reconciliation/snapshot");
      expect(Object.keys(JSON.parse(sent?.body ?? "{}")).sort()).toEqual(["passphrase", "tournamentId"]);
      expect(withoutTimestamp(await betaSnapshot(page, state.sixBySix.tournament.id))).toEqual(
        withoutTimestamp(before)
      );

      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await testInfo.attach("beta-reconciliation-independent-judges-desktop", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });

      await page.setViewportSize({ width: 390, height: 844 });
      const mobileOpening = comparison
        .getByRole("listitem")
        .filter({ has: page.getByText("Prosecution · Opening Statement", { exact: true }) });
      await expect(mobileOpening.getByText("Uploaded Official", { exact: true })).toBeVisible();
      await expect(mobileOpening.getByText("Beta", { exact: true })).toBeVisible();
      await expect(mobileOpening.getByText("9", { exact: true })).toBeVisible();
      await expect(mobileOpening.getByText("8", { exact: true })).toBeVisible();
      await expect(mobileOpening.getByText("Different", { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await testInfo.attach("beta-reconciliation-independent-judges-mobile", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    } finally {
      await context.close();
    }
  });

  test("requires explicit Ballot selection and isolates calculation mismatches", async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.goto(`/reconciliation?tournamentId=${encodeURIComponent(state.sixBySix.tournament.id)}`);
      await ensureBetaBallot(page);
      const beta = await betaSnapshot(page, state.sixBySix.tournament.id);

      // A second Official Judge in the same pairing makes correspondence ambiguous.
      const ambiguous = officialCopy(beta);
      const extra = structuredClone(officialBallot(ambiguous));
      extra.judgeName = "Second Official Judge";
      extra.position = null;
      (sixBySixPairing(ambiguous).ballots as Mutable<SnapshotBallot>[]).push(extra);
      withStandings(ambiguous);
      await upload(page, ambiguous);
      await page.getByRole("checkbox", { name: /describe the same event/u }).check();
      const pairing = page
        .getByRole("region", { name: "Per-pairing comparison" })
        .locator("details")
        .filter({ hasText: `P ${state.sixBySix.teams.prosecution.teamNumber} v D ${state.sixBySix.teams.defense.teamNumber}` });
      await expect(pairing.locator("summary")).toContainText("Ambiguous correspondence");
      const selection = pairing.getByLabel(new RegExp(`^Beta Ballot for ${OFFICIAL_JUDGE}`, "u"));
      await expect(selection).toHaveValue("");
      await selection.selectOption({ label: `${BETA_JUDGE} · Submitted` });
      await expect(
        pairing.getByRole("article", { name: `Ballot comparison: ${OFFICIAL_JUDGE} ↔ ${BETA_JUDGE}` })
      ).toContainText("Selected explicitly");
      await expect(
        pairing.getByRole("article", { name: "Ballot comparison: Second Official Judge ↔ No Beta Ballot" })
      ).toContainText("No corresponding Beta Ballot");
      await testInfo.attach("beta-reconciliation-explicit-selection", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });

      // A stored total that contradicts otherwise valid scores.
      const corrupted = officialCopy(beta);
      officialBallot(corrupted).prosecutionTotal! += 1;
      await upload(page, corrupted);
      const integrity = page.getByRole("region", { name: "Calculation integrity" });
      await expect(integrity.getByText("Calculation mismatch", { exact: true })).toHaveCount(1);
      await expect(integrity).toContainText("do not equal the score sums");
      await page.getByRole("checkbox", { name: /describe the same event/u }).check();
      await expect(
        page.getByRole("article", { name: `Ballot comparison: ${OFFICIAL_JUDGE} ↔ ${BETA_JUDGE}` })
      ).toContainText("Calculation mismatch");

      // A different tournament with overlapping team numbers is rejected.
      const otherTournament = officialCopy(beta) as Mutable<ReconciliationSnapshot>;
      otherTournament.teams[0].name = "A Different School";
      await upload(page, otherTournament);
      await expect(page.getByRole("alert").filter({ hasText: "These datasets cannot be compared" })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: /describe the same event/u })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Scoring agreement" })).toHaveCount(0);

      // Prototype-polluting keys are rejected before any comparison.
      const hostile = JSON.stringify(beta).replace('"schema":', '"__proto__":{"polluted":true},"schema":');
      await upload(page, hostile, "hostile.json");
      await expect(page.getByText(/^The Official snapshot could not be read:/u)).toContainText("is not allowed");
      expect(await page.evaluate(() => ({}) as Record<string, unknown>)).not.toHaveProperty("polluted");
    } finally {
      await context.close();
    }
  });

  test("rejects foreign tournaments and non-ADMIN members", async ({ browser }) => {
    const admin = await authenticatedContext(browser, state.users.admin.token);
    const judge = await authenticatedContext(browser, state.users.judgeA.token);
    try {
      const page = await admin.newPage();
      await page.goto(`/reconciliation?tournamentId=${encodeURIComponent(state.tournament.id)}`);
      expect((await requestSnapshot(page, state.foreign.tournament.id)).status).toBe(403);
      expect((await requestSnapshot(page, state.tournament.id, "short")).status).toBe(400);
      await page.goto(`/reconciliation?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`);
      await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();

      const judgePage = await judge.newPage();
      await judgePage.goto("/");
      expect((await requestSnapshot(judgePage, state.tournament.id)).status).toBe(403);
    } finally {
      await admin.close();
      await judge.close();
    }
  });
});

test.describe("Official reconciliation snapshot export", () => {
  test.skip(!officialMode, "The snapshot export action appears only in Official Scoring.");

  test("downloads a fingerprinted, unsigned Official snapshot without comment text", async ({
    browser,
  }, testInfo) => {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.goto(`/standings?tournamentId=${encodeURIComponent(state.tournament.id)}`);
      const section = page.getByRole("region", { name: "Reconciliation snapshot" });
      await expect(section).toBeVisible();
      await expect(section).toContainText("Official Scoring remains the authoritative record.");
      await expect(section).toContainText("The file is not signed");
      await section.getByLabel("Comparison passphrase").fill(passphrase);
      const downloadPromise = page.waitForEvent("download");
      await section.getByRole("button", { name: "Download reconciliation snapshot" }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^trialtab-official-reconciliation-.+\.json$/u);
      const contents = readFileSync(await download.path(), "utf8");
      const parsed = parseReconciliationSnapshot(JSON.parse(contents));
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.snapshot.source.mode).toBe("official");
        expect(parsed.snapshot.source.dataPartition).toBe("official");
      }
      expect(contents).not.toMatch(/"comment"\s*:/u);
      expect(contents).not.toMatch(/generalComments/u);
      expect(contents.includes(state.tournament.id)).toBe(false);
      await expect(section.getByRole("status")).toContainText("Downloaded the reconciliation snapshot.");
      await expect(section.getByLabel("Comparison passphrase")).toHaveValue("");

      await testInfo.attach("official-reconciliation-export", {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });

      await page.goto("/reconciliation");
      await expect(
        page.getByRole("heading", { name: "Scoring Reconciliation runs in Beta Testing" })
      ).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
