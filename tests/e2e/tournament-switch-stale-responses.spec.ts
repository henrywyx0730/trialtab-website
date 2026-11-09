import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

// The remembered tournament (6v6) answers slowly; the operator switches to the
// Invitational before it does. The late 6v6 response must never replace the
// selected tournament's data (both modes use these July workflow pages).
async function switchingAdmin(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([
    {
      name: state.cookieName,
      value: state.users.admin.token,
      url: state.baseURL,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  await page.goto("/login");
  await page.evaluate(
    ({ id, name }) => {
      window.localStorage.setItem("activeTournamentId", id);
      window.localStorage.setItem("activeTournamentName", name);
    },
    { id: state.sixBySix.tournament.id, name: state.sixBySix.tournament.name }
  );
  const slow = state.sixBySix.tournament.id;
  await page.route(/\/api\/(pairings|ballots|championship|awards)\?/, async (route) => {
    if (new URL(route.request().url()).searchParams.get("tournamentId") === slow) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
    await route.continue();
  });
  return { context, page };
}

// Ballot Review labels its selector; the older July pages use an unlabelled
// first select for the tournament.
function tournamentSelect(page: Page, path: string) {
  return path === "/ballot-review"
    ? page.getByRole("combobox", { name: "Tournament", exact: true })
    : page.locator("main select").first();
}

async function switchToInvitational(page: Page, path: string) {
  await page.goto(path);
  const tournament = tournamentSelect(page, path);
  await expect(tournament.locator(`option[value="${state.tournament.id}"]`)).toBeAttached();
  await expect(tournament).toHaveValue(state.sixBySix.tournament.id);
  await tournament.selectOption(state.tournament.id);
  await expect(tournament).toHaveValue(state.tournament.id);
  // Let every delayed 6v6 response arrive (Ballot Review loads two in sequence).
  await page.waitForTimeout(6000);
  await expect(tournament).toHaveValue(state.tournament.id);
}

test("Ballot Review keeps the selected tournament's pairings after a late response", async ({ browser }) => {
  const { context, page } = await switchingAdmin(browser);
  try {
    await switchToInvitational(page, "/ballot-review");
    const pairing = page.getByRole("combobox", { name: "Filter Ballots by pairing" });
    await expect(pairing.locator(`option[value="${state.pairing.id}"]`)).toBeAttached();
    await expect(pairing.locator(`option[value="${state.sixBySix.pairing.id}"]`)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("Courtroom Schedule keeps the selected tournament's pairings after a late response", async ({ browser }) => {
  const { context, page } = await switchingAdmin(browser);
  try {
    await switchToInvitational(page, "/courtrooms");
    await expect(page.getByLabel(/^Room for Round 1, .*101.* versus .*202/).first()).toBeVisible();
    await expect(page.getByLabel(/^Room for Round \d+, .*301.* versus .*302/)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("Championship keeps the selected tournament's finalists after a late response", async ({ browser }) => {
  const { context, page } = await switchingAdmin(browser);
  try {
    await switchToInvitational(page, "/championship");
    const prosecution = page.locator('label:has-text("Prosecution Finalist") + select');
    await expect(prosecution.locator(`option[value="${state.teams.prosecution.id}"]`)).toBeAttached();
    await expect(prosecution.locator(`option[value="${state.sixBySix.teams.prosecution.id}"]`)).toHaveCount(0);
  } finally {
    await context.close();
  }
});
