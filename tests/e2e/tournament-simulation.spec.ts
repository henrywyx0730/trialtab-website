import { readFileSync } from "node:fs";

import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

// One complete four-team, one-round tournament driven through the real Teams,
// Pairings, Judge Portal, Ballot Review, and Standings workspaces.

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");
const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
const officialMode = process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE === "official";

test.skip(
  officialMode,
  "The simulation drives the Beta Testing workspaces; Official Scoring uses the same APIs."
);

const simulation = state.simulation;
const tournamentId = simulation.tournament.id;
const [judgeOne, judgeTwo, judgeThree, judgeFour] = simulation.judges;

const TEAMS = [
  { number: "111", name: "Ashford Academy" },
  { number: "222", name: "Brookline High" },
  { number: "333", name: "Cedar Prep" },
  { number: "444", name: "Dunmore School" },
] as const;

type ApiResult = { status: number; body: unknown };
type Standing = {
  rank: number;
  teamNumber: string;
  rankingWins: number;
  rawWins: number;
  rawLosses: number;
  PD: number;
  OAP: number;
  S: number;
};
type AdminPairing = {
  id: string;
  roundNumber: number;
  prosecutionId: string;
  defenseId: string;
  prosecutionTeam: { teamNumber: string };
  defenseTeam: { teamNumber: string };
};

async function authenticatedContext(
  browser: Browser,
  token: string,
  viewport = { width: 1280, height: 900 }
) {
  const context = await browser.newContext({ viewport });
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

async function browserGet(page: Page, path: string): Promise<ApiResult> {
  return page.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, {
      cache: "no-store",
      credentials: "same-origin",
    });
    return { status: response.status, body: await response.json() };
  }, path);
}

async function browserMutation(
  page: Page,
  path: string,
  method: string,
  body: Record<string, unknown>
): Promise<ApiResult> {
  return page.evaluate(
    async ({ path, method, body }) => {
      const authentication = await fetch("/api/auth/me", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const context = (await authentication.json()) as { csrfToken?: string };
      const response = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "x-numt-csrf": context.csrfToken ?? "",
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
    { path, method, body }
  );
}

async function standings(page: Page) {
  const result = await browserGet(
    page,
    `/api/standings?tournamentId=${encodeURIComponent(tournamentId)}`
  );
  expect(result.status).toBe(200);
  const rows = (result.body as { standings: Standing[] }).standings;
  return new Map(rows.map((row) => [row.teamNumber, row]));
}

async function adminPairings(page: Page) {
  const result = await browserGet(
    page,
    `/api/pairings?tournamentId=${encodeURIComponent(tournamentId)}`
  );
  expect(result.status).toBe(200);
  return result.body as AdminPairing[];
}

// One preliminary round: each team's only opponent has no other ballots, so
// every opponent rate is the neutral 0.5 and opponentFactor is 2/3.
function expectedOAP(margins: readonly number[]) {
  const total = margins.reduce(
    (sum, margin) => sum + (margin / (Math.abs(margin) + 20)) * (2 / 3),
    0
  );
  return total / margins.length;
}

function expectStanding(
  row: Standing | undefined,
  expected: { rank: number; wins: number; losses: number; margins: number[] }
) {
  expect(row).toBeDefined();
  if (!row) return;
  const pd = expected.margins.reduce((sum, margin) => sum + margin, 0);
  const oap = expectedOAP(expected.margins);
  expect(row.rank).toBe(expected.rank);
  expect(row.rankingWins).toBe(expected.wins);
  expect(row.rawWins).toBe(expected.wins);
  expect(row.rawLosses).toBe(expected.losses);
  expect(row.PD).toBe(pd);
  expect(row.OAP).toBeCloseTo(oap, 12);
  expect(row.S).toBeCloseTo(100 * expected.wins + 20 * oap, 10);
}

async function addTeam(page: Page, number: string, name: string) {
  await page.getByRole("button", { name: "Add team", exact: true }).click();
  const form = page.locator("#create-team-form");
  await page.getByLabel("Team number").fill(number);
  await form.getByLabel("School or team name").fill(name);
  await form.getByRole("button", { name: "Add team", exact: true }).click();
}

function pairingRow(page: Page, prosecutionNumber: string) {
  return page
    .getByRole("listitem")
    .filter({ hasText: `Team ${prosecutionNumber} ·` })
    .filter({ has: page.getByRole("button", { name: "Delete" }) });
}

async function openPairings(page: Page) {
  await page.goto(`/pairings?tournamentId=${encodeURIComponent(tournamentId)}`);
  const roundHeading = page.getByRole("heading", { name: "Round 1", level: 2 });
  await expect(async () => {
    await page
      .getByRole("navigation", { name: "Tournament rounds" })
      .getByRole("button", { name: /^Round 1\b/ })
      .click();
    await expect(roundHeading).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

async function createPairing(page: Page, prosecution: number, defense: number) {
  await page.getByRole("button", { name: "Add pairing", exact: true }).click();
  const selects = page.locator("#create-pairing-form select");
  await selects.nth(0).selectOption("1");
  await selects.nth(1).selectOption({
    label: `Team ${TEAMS[prosecution].number} · ${TEAMS[prosecution].name}`,
  });
  await selects.nth(2).selectOption({
    label: `Team ${TEAMS[defense].number} · ${TEAMS[defense].name}`,
  });
  await page
    .locator("#create-pairing-form")
    .getByRole("button", { name: "Create pairing" })
    .click();
}

async function assignJudge(
  row: Locator,
  position: "Presiding" | "Scoring",
  judgeName: string
) {
  const slot = row.getByRole("group", {
    name: `${position} Judge assignment controls for Round 1`,
  });
  await slot
    .getByRole("combobox", { name: new RegExp(`${position} Judge for Round 1`) })
    .selectOption({ label: judgeName });
  await slot.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(
    row.page().getByText(`${position} Judge assigned.`, { exact: true })
  ).toBeVisible();
  await expect(slot.getByRole("listitem").filter({ hasText: judgeName })).toHaveCount(1);
}

async function openOnlyBallot(page: Page, expectedTeams: readonly string[]) {
  await page.goto("/judge");
  await expect(page.getByRole("heading", { name: "Judge Portal" })).toBeVisible({
    timeout: 15_000,
  });
  const tournamentSelector = page.locator("#judge-tournament");
  if (await tournamentSelector.count()) {
    await tournamentSelector.selectOption(tournamentId);
  }
  const pairingButtons = page.getByRole("button", { name: /Round 1/ });
  await expect(pairingButtons).toHaveCount(1);
  for (const teamNumber of expectedTeams) {
    await expect(pairingButtons).toContainText(teamNumber);
  }
  await pairingButtons.click();
  await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible();
}

// Sets every score so the side totals are exactly the requested values.
async function fillTotals(page: Page, prosecution: number, defense: number) {
  for (const [side, total] of [
    // Judge Portal accessible names spell out the civil case sides.
    ["Plaintiff", prosecution],
    ["Defendant", defense],
  ] as const) {
    const inputs = page.locator(`input[data-score-key][aria-label^="${side} "]`);
    await expect(inputs).toHaveCount(10);
    const base = Math.floor(total / 10);
    const extra = total % 10;
    for (let index = 0; index < 10; index += 1) {
      await inputs.nth(index).fill(String(base + (index < extra ? 1 : 0)));
    }
  }
  await expect(
    page.getByText(new RegExp(`P ${prosecution} · D ${defense} · Differential`))
  ).toBeVisible();
}

async function submitBallot(page: Page) {
  await page.getByRole("button", { name: "Review & Submit" }).click();
  const dialog = page.getByRole("dialog", { name: "Submit this Ballot?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Submit Ballot" }).click();
  await expect(page.getByText("Ballot Submitted Successfully")).toBeVisible();
  await expect(page.locator('input[data-score-key]:enabled')).toHaveCount(0);
}

async function judgeBallot(
  browser: Browser,
  token: string,
  teams: readonly string[],
  totals: readonly [number, number],
  options: { checkIncomplete?: boolean } = {}
) {
  const context = await authenticatedContext(browser, token);
  try {
    const page = await context.newPage();
    await openOnlyBallot(page, teams);
    if (options.checkIncomplete) {
      await page.locator('input[data-score-key]').first().fill("9");
      await page.getByRole("button", { name: "Review & Submit" }).click();
      await expect(
        page.getByText(/Complete every score with a whole number from 0 to 10/)
      ).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Submit this Ballot?" })).toHaveCount(0);
    }
    await fillTotals(page, totals[0], totals[1]);
    await submitBallot(page);
  } finally {
    await context.close();
  }
}

test("a four-team, one-round tournament runs from teams to final rankings", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  const admin = await adminContext.newPage();
  let pairingA: AdminPairing | undefined;
  let pairingB: AdminPairing | undefined;

  try {
    await test.step("register four teams and reject a duplicate number", async () => {
      await admin.goto("/teams");
      await admin
        .getByRole("combobox", { name: "Selected tournament" })
        .selectOption(tournamentId);
      await expect(
        admin.getByText(`Add the first team for ${simulation.tournament.name}`)
      ).toBeVisible();
      for (const team of TEAMS) {
        await addTeam(admin, team.number, team.name);
        await expect(admin.getByText(`Team ${team.number} created.`)).toBeVisible();
      }
      await expect(admin.getByText("4 teams", { exact: true })).toBeVisible();

      await addTeam(admin, "111", "Duplicate Academy");
      await expect(
        admin.getByText("That team could not be saved. Check for a duplicate team number.")
      ).toBeVisible();
      const padded = await browserMutation(admin, "/api/teams", "POST", {
        tournamentId,
        teamNumber: " 222 ",
      });
      expect(padded.status).toBe(409);
      await admin.reload();
      await expect(admin.getByText("4 teams", { exact: true })).toBeVisible();
    });

    await test.step("pair Round 1 and reject conflicting matchups", async () => {
      await openPairings(admin);
      await createPairing(admin, 0, 1);
      await expect(admin.getByText("Pairing created.")).toBeVisible();
      await createPairing(admin, 0, 2);
      await expect(
        admin.getByText("One of these teams is already paired in this round.")
      ).toBeVisible();
      await admin.getByRole("button", { name: "Close form" }).click();
      await createPairing(admin, 2, 3);
      await expect(admin.getByText("Pairing created.")).toBeVisible();

      const pairings = await adminPairings(admin);
      expect(pairings).toHaveLength(2);
      pairingA = pairings.find((pairing) => pairing.prosecutionTeam.teamNumber === "111");
      pairingB = pairings.find((pairing) => pairing.prosecutionTeam.teamNumber === "333");
      expect(pairingA?.defenseTeam.teamNumber).toBe("222");
      expect(pairingB?.defenseTeam.teamNumber).toBe("444");
      if (!pairingA || !pairingB) throw new Error("Expected both Round 1 pairings.");

      // The server enforces the same rules as the page.
      const base = { tournamentId, prosecutionId: pairingA.prosecutionId };
      for (const [roundNumber, status] of [
        [1, 409],
        [2, 400],
        [1.5, 400],
      ] as const) {
        const result = await browserMutation(admin, "/api/pairings", "POST", {
          ...base,
          roundNumber,
          defenseId: pairingB.prosecutionId,
        });
        expect(result.status, `round ${roundNumber}`).toBe(status);
      }
      expect(await adminPairings(admin)).toHaveLength(2);
    });

    await test.step("assign Presiding and Scoring Judges in Pairings", async () => {
      await openPairings(admin);
      await assignJudge(pairingRow(admin, "111"), "Presiding", judgeOne.name);
      await assignJudge(pairingRow(admin, "111"), "Scoring", judgeTwo.name);
      await assignJudge(pairingRow(admin, "333"), "Presiding", judgeThree.name);
      await assignJudge(pairingRow(admin, "333"), "Scoring", judgeFour.name);
    });

    await test.step("each Judge sees only the assigned pairing and submits", async () => {
      await judgeBallot(browser, judgeOne.token, ["111", "222"], [83, 80], {
        checkIncomplete: true,
      });
      await judgeBallot(browser, judgeTwo.token, ["111", "222"], [80, 81]);
      await judgeBallot(browser, judgeThree.token, ["333", "444"], [84, 80]);

      // Before the last Ballot, Pairing B counts one ballot.
      const partial = await standings(admin);
      expect(partial.get("333")?.rawWins).toBe(1);
      expect(partial.get("444")?.rawLosses).toBe(1);

      await judgeBallot(browser, judgeFour.token, ["333", "444"], [83, 80]);

      // A Judge cannot read another pairing's Ballot or change a submitted one.
      const context = await authenticatedContext(browser, judgeThree.token);
      try {
        const page = await context.newPage();
        await page.goto("/judge");
        const other = await browserGet(
          page,
          `/api/judge/ballots?pairingId=${encodeURIComponent(pairingA!.id)}`
        );
        expect([403, 404]).toContain(other.status);
        const own = await browserGet(
          page,
          `/api/judge/ballots?pairingId=${encodeURIComponent(pairingB!.id)}`
        );
        expect(own.status).toBe(200);
        const ballot = (own.body as {
          ballot: { id: string; revisionNumber: number; lifecycleStatus: string };
        }).ballot;
        expect(ballot.lifecycleStatus).toBe("SUBMITTED");
        const resave = await browserMutation(page, "/api/judge/ballots", "PATCH", {
          action: "SAVE",
          ballotId: ballot.id,
          expectedRevisionNumber: ballot.revisionNumber,
          scores: [],
          awardNominations: [],
        });
        expect(resave.status).toBeGreaterThanOrEqual(400);
      } finally {
        await context.close();
      }
    });

    await test.step("standings rank the submitted Ballots by the published formula", async () => {
      const rows = await standings(admin);
      expectStanding(rows.get("333"), { rank: 1, wins: 2, losses: 0, margins: [4, 3] });
      expectStanding(rows.get("111"), { rank: 2, wins: 1, losses: 1, margins: [3, -1] });
      expectStanding(rows.get("222"), { rank: 3, wins: 1, losses: 1, margins: [-3, 1] });
      expectStanding(rows.get("444"), { rank: 4, wins: 0, losses: 2, margins: [-4, -3] });

      await admin.goto(`/standings?tournamentId=${encodeURIComponent(tournamentId)}`);
      const table = admin.getByRole("table");
      await expect(table.getByRole("row")).toHaveCount(5);
      const order = await table.locator("tbody tr").evaluateAll((trs) =>
        trs.map((tr) => [tr.children[0]?.textContent, tr.children[1]?.textContent])
      );
      expect(order.map(([rank]) => rank)).toEqual(["#1", "#2", "#3", "#4"]);
      expect(order.map(([, team]) => team?.match(/\d{3}/)?.[0])).toEqual([
        "333",
        "111",
        "222",
        "444",
      ]);
    });

    await test.step("a reopened Ballot leaves the standings until it is resubmitted", async () => {
      await admin.goto("/ballot-review");
      const tournamentSelector = admin.getByRole("combobox", {
        name: "Tournament",
        exact: true,
      });
      await expect(
        tournamentSelector.locator(`option[value="${tournamentId}"]`)
      ).toBeAttached();
      await tournamentSelector.selectOption(tournamentId);
      const card = admin
        .getByText(`Judge: ${judgeTwo.name}`, { exact: true })
        .locator("xpath=ancestor::div[@data-ballot-id][1]");
      await expect(card.getByText("Submitted · counted", { exact: true })).toBeVisible();
      admin.once("dialog", (dialog) =>
        dialog.accept("Simulation correction: transcription error on the Defense total")
      );
      await card.getByRole("button", { name: "Reopen for Judge" }).click();
      await expect(card.getByText("Reopened · not counted", { exact: true })).toBeVisible();

      const reopened = await standings(admin);
      expectStanding(reopened.get("333"), { rank: 1, wins: 2, losses: 0, margins: [4, 3] });
      expectStanding(reopened.get("111"), { rank: 2, wins: 1, losses: 0, margins: [3] });
      expectStanding(reopened.get("222"), { rank: 3, wins: 0, losses: 1, margins: [-3] });
      expectStanding(reopened.get("444"), { rank: 4, wins: 0, losses: 2, margins: [-4, -3] });
    });

    await test.step("the corrected Ballot produces exact shared ranks", async () => {
      await judgeBallot(browser, judgeTwo.token, ["111", "222"], [84, 80]);
      const rows = await standings(admin);
      // 111 won by 3 and 4, 333 by 4 and 3: identical metrics share rank 1,
      // and their opponents share rank 3. Team Number does not break the tie.
      expectStanding(rows.get("111"), { rank: 1, wins: 2, losses: 0, margins: [3, 4] });
      expectStanding(rows.get("333"), { rank: 1, wins: 2, losses: 0, margins: [4, 3] });
      expectStanding(rows.get("222"), { rank: 3, wins: 0, losses: 2, margins: [-3, -4] });
      expectStanding(rows.get("444"), { rank: 3, wins: 0, losses: 2, margins: [-4, -3] });
      expect(rows.get("111")?.S).toBe(rows.get("333")?.S);
      expect(rows.get("222")?.S).toBe(rows.get("444")?.S);

      await admin.goto(`/standings?tournamentId=${encodeURIComponent(tournamentId)}`);
      const ranks = await admin
        .getByRole("table")
        .locator("tbody tr td:first-child")
        .allTextContents();
      expect(ranks).toEqual(["#1", "#1", "#3", "#3"]);
    });
  } finally {
    await adminContext.close();
  }
});
