import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

async function openRound(page: Page, round: number) {
  await page.goto(
    `/pairings?tournamentId=${encodeURIComponent(state.availability.tournament.id)}`
  );
  const roundButton = page
    .getByRole("navigation", { name: "Tournament rounds" })
    .getByRole("button", { name: new RegExp(`^Round ${round}\\b`) });
  const roundHeading = page.getByRole("heading", { name: `Round ${round}`, level: 2 });
  await expect(async () => {
    await roundButton.click();
    await expect(roundHeading).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

function judgeSelect(page: Page, position: "Presiding" | "Scoring", round: number) {
  return page
    .getByRole("group", { name: `${position} Judge assignment controls for Round ${round}` })
    .getByRole("combobox", { name: new RegExp(`^${position} Judge for Round ${round}`) });
}

// The restricted Judge is stored as Presiding-only for Rounds 2 and 4. The
// unrestricted control Judge proves each dropdown is populated, so an absence
// is caused by availability and not by an empty list.
test("Pairings offers a Presiding-only Judge only as Round 2 Presiding", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: state.cookieName,
      value: state.availability.adminToken,
      url: state.baseURL,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  const { restrictedJudgeName, controlJudgeName } = state.availability;
  try {
    const page = await context.newPage();

    await openRound(page, 2);
    const roundTwoPresiding = judgeSelect(page, "Presiding", 2);
    const roundTwoScoring = judgeSelect(page, "Scoring", 2);
    await expect(roundTwoPresiding.locator("option", { hasText: controlJudgeName })).toHaveCount(1);
    await expect(roundTwoPresiding.locator("option", { hasText: restrictedJudgeName })).toHaveCount(1);
    await expect(roundTwoScoring.locator("option", { hasText: controlJudgeName })).toHaveCount(1);
    await expect(roundTwoScoring.locator("option", { hasText: restrictedJudgeName })).toHaveCount(0);

    await openRound(page, 3);
    const roundThreePresiding = judgeSelect(page, "Presiding", 3);
    await expect(roundThreePresiding.locator("option", { hasText: controlJudgeName })).toHaveCount(1);
    await expect(roundThreePresiding.locator("option", { hasText: restrictedJudgeName })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
