import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
const UNAVAILABLE = "This tournament is unavailable or your ADMIN access has changed.";

async function adminPage(browser: Browser) {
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
  return { context, page: await context.newPage() };
}

async function remember(page: Page, tournamentId: string) {
  await page.goto("/login");
  await page.evaluate((id) => window.localStorage.setItem("activeTournamentId", id), tournamentId);
}

const tournamentSelect = (page: Page) => page.locator("main select").nth(0);
const pairingSelect = (page: Page) => page.locator("main select").nth(1);
const saveButton = (page: Page) => page.getByRole("button", { name: /Save Official Roster|Saving/ });

test("Official Roster honors an explicit tournamentId over the remembered tournament", async ({ browser }) => {
  const { context, page } = await adminPage(browser);
  try {
    await remember(page, state.simulation.tournament.id);
    await page.goto(`/rosters?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(tournamentSelect(page)).toHaveValue(state.tournament.id);
    await expect(pairingSelect(page).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
    expect(await page.evaluate(() => window.localStorage.getItem("activeTournamentId"))).toBe(state.tournament.id);
  } finally {
    await context.close();
  }
});

test("Official Roster opens the remembered tournament and lists only ADMIN tournaments", async ({ browser }) => {
  const { context, page } = await adminPage(browser);
  try {
    await remember(page, state.sixBySix.tournament.id);
    await page.goto("/rosters");
    await expect(tournamentSelect(page)).toHaveValue(state.sixBySix.tournament.id);
    const values = await tournamentSelect(page).locator("option").evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value)
    );
    expect(values).not.toContain("");
    expect(values).not.toContain(state.bootstrap.tournament.id);
    expect(values).toContain(state.tournament.id);
  } finally {
    await context.close();
  }
});

test("Official Roster fails closed for a missing or unauthorized explicit tournamentId", async ({ browser }) => {
  const { context, page } = await adminPage(browser);
  try {
    for (const requested of ["tournament-that-does-not-exist", state.bootstrap.tournament.id]) {
      await remember(page, state.tournament.id);
      await page.goto(`/rosters?tournamentId=${encodeURIComponent(requested)}`);
      await expect(page.getByText(UNAVAILABLE)).toBeVisible();
      await expect(saveButton(page)).toHaveCount(0);
      await expect(page.locator("main select")).toHaveCount(0);
      expect(await page.evaluate(() => window.localStorage.getItem("activeTournamentId"))).toBe(state.tournament.id);
    }
  } finally {
    await context.close();
  }
});

test("Official Roster never shows another tournament's pairings while a switch is in flight", async ({ browser }) => {
  const { context, page } = await adminPage(browser);
  try {
    const target = state.sixBySix.tournament.id;
    let releaseTarget: () => void = () => {};
    const targetHeld = new Promise<void>((resolve) => { releaseTarget = resolve; });
    await page.route(/\/api\/pairings\?/, async (route) => {
      if (new URL(route.request().url()).searchParams.get("tournamentId") === target) {
        await targetHeld;
      }
      await route.continue();
    });
    await page.goto(`/rosters?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(pairingSelect(page).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
    await expect(saveButton(page)).toBeEnabled();

    // Switch to the 6v6 tournament while its pairings are still loading.
    await tournamentSelect(page).selectOption(target);
    await expect(pairingSelect(page).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(0);
    await expect(saveButton(page)).toBeDisabled();
    expect(await page.evaluate(() => window.localStorage.getItem("activeTournamentId"))).toBe(target);

    // Switch back before the held response arrives; the late response must not win.
    await tournamentSelect(page).selectOption(state.tournament.id);
    await expect(pairingSelect(page).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
    releaseTarget();
    await page.waitForTimeout(1500);
    await expect(tournamentSelect(page)).toHaveValue(state.tournament.id);
    await expect(pairingSelect(page).locator(`option[value="${state.sixBySix.pairing.id}"]`)).toHaveCount(0);
    await expect(pairingSelect(page).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
  } finally {
    await context.close();
  }
});

test("Official Roster keeps Save disabled until the selected pairing's roster has loaded", async ({ browser }) => {
  const { context, page } = await adminPage(browser);
  try {
    let releaseRoster: () => void = () => {};
    const rosterHeld = new Promise<void>((resolve) => { releaseRoster = resolve; });
    await page.route(/\/api\/rosters\?/, async (route) => {
      await rosterHeld;
      await route.continue();
    });
    await page.goto(`/rosters?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(pairingSelect(page).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
    await expect(saveButton(page)).toBeDisabled();
    releaseRoster();
    await expect(saveButton(page)).toBeEnabled();
  } finally {
    await context.close();
  }
});

test("Official Roster re-selecting the current tournament or pairing keeps the saved roster", async ({ browser }) => {
  const { context, page } = await adminPage(browser);
  try {
    await page.goto(`/rosters?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(pairingSelect(page).locator(`option[value="${state.pairing.id}"]`)).toHaveCount(1);
    await pairingSelect(page).selectOption(state.pairing.id);
    // Opening is the first roster selector inside the form.
    const opening = page.locator("form select").first();
    const memberId = await opening
      .locator("option", { hasText: "Browser Test Student" })
      .getAttribute("value");
    await expect(opening).toHaveValue(memberId ?? "missing");
    await expect(saveButton(page)).toBeEnabled();

    await tournamentSelect(page).selectOption(state.tournament.id);
    await pairingSelect(page).selectOption(state.pairing.id);
    await expect(opening).toHaveValue(memberId ?? "missing");
    await expect(saveButton(page)).toBeEnabled();
  } finally {
    await context.close();
  }
});
