import { readFileSync } from "node:fs";

import { expect, test, type Browser } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
const officialMode =
  process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE === "official";

async function authenticatedAdminContext(
  browser: Browser,
  viewport: Readonly<{ width: number; height: number }>
) {
  const context = await browser.newContext({ viewport });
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
  return context;
}

test("Teams workspace preserves the populated management flow", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 1440,
    height: 1000,
  });
  try {
    const page = await context.newPage();
    await page.goto("/teams");

    const tournamentSelect = page.getByRole("combobox", {
      name: "Selected tournament",
    });
    await expect(tournamentSelect).toBeVisible();
    await tournamentSelect.selectOption(state.tournament.id);
    await expect(page.getByLabel("Team number")).toHaveCount(
      officialMode ? 1 : 0
    );
    await expect(page.getByRole("heading", { name: "Teams" })).toBeVisible();
    await expect(page.getByText("Team list")).toBeVisible();
    await expect(page.getByText("101", { exact: true })).toBeVisible();
    await expect(page.getByText("202", { exact: true })).toBeVisible();
    await expect(page.getByText("Browser Test Student")).toBeVisible();

    const firstTeam = page.getByRole("listitem").filter({
      has: page.getByText("101", { exact: true }),
    });
    const teamName = firstTeam.getByLabel("School or team name");
    await teamName.fill("Updated Browser Academy");
    await firstTeam.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("Team 101 updated.")).toBeVisible();
    await page.reload();
    await expect(teamName).toHaveValue("Updated Browser Academy");

    const teamNumber = page.getByLabel("Team number");
    if (!officialMode) {
      await page.getByRole("button", { name: "Add team" }).click();
      await expect(teamNumber).toBeFocused();
    } else {
      await expect(teamNumber).toBeVisible();
    }
    const createTeamName = page
      .locator("#create-team-form")
      .getByLabel("School or team name");
    await teamNumber.fill("909");
    await createTeamName.fill("Unsaved Academy");
    if (!officialMode) {
      await page.getByRole("button", { name: "Close form" }).click();
      const reopenButton = page.getByRole("button", { name: "Add team" });
      await expect(reopenButton).toBeFocused();
      await expect(teamNumber).toHaveCount(0);
      await reopenButton.click();
      await expect(teamNumber).toBeFocused();
    }
    await expect(teamNumber).toHaveValue("909");
    await expect(createTeamName).toHaveValue("Unsaved Academy");

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);
    await testInfo.attach("teams-populated-desktop", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("Teams workspace presents the empty state without mobile overflow", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 390,
    height: 844,
  });
  try {
    const page = await context.newPage();
    await page.goto("/teams");
    await page
      .getByRole("combobox", { name: "Selected tournament" })
      .selectOption(state.emptyTournament.id);

    await expect(page.getByRole("heading", { name: "No teams yet" })).toBeVisible();
    await expect(
      page.getByText(`Add the first team for ${state.emptyTournament.name}`)
    ).toBeVisible();
    const teamNumber = page.getByLabel("Team number");
    if (officialMode) {
      await expect(teamNumber).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Add the first team" })
      ).toHaveCount(0);
    } else {
      const emptyStateAction = page.getByRole("button", {
        name: "Add the first team",
      });
      await emptyStateAction.click();
      await expect(emptyStateAction).toHaveCount(0);
      await expect(teamNumber).toBeFocused();
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);

    await testInfo.attach("teams-empty-mobile", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});
