import { readFileSync } from "node:fs";

import { expect, test, type Browser } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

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

test("Pairings workspace organizes populated and empty rounds", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 1440,
    height: 1000,
  });
  try {
    const page = await context.newPage();
    await page.goto("/pairings");

    const tournamentSelect = page.getByRole("combobox", {
      name: "Selected tournament",
    });
    await expect(tournamentSelect).toBeVisible();
    await tournamentSelect.selectOption(state.tournament.id);
    await expect(page.getByRole("heading", { name: "Pairings" })).toBeVisible();
    const officialMode =
      process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE === "official";
    await expect(page.getByLabel("P Team")).toHaveCount(officialMode ? 1 : 0);

    const rounds = page.getByRole("navigation", { name: "Tournament rounds" });
    for (const round of [1, 2, 3, 4]) {
      await expect(
        rounds.getByRole("button", { name: new RegExp(`Round ${round}`) })
      ).toBeVisible();
    }
    const populatedPairing = page.getByRole("listitem").filter({
      has: page.getByText("Team 101 · Prosecution Academy"),
    });
    await expect(populatedPairing).toBeVisible();
    await expect(
      populatedPairing.getByText("Team 202 · Defense Institute")
    ).toBeVisible();
    await expect(populatedPairing.getByText("Courtroom 1")).toBeVisible();

    await rounds.getByRole("button", { name: /Round 3/ }).click();
    await expect(
      page.getByRole("heading", { name: "No Round 3 pairings yet" })
    ).toBeVisible();

    const prosecution = page.getByLabel("P Team");
    const defense = page.getByLabel("D Team");
    const roundSelect = page.getByRole("combobox", {
      name: "Round",
      exact: true,
    });
    if (!officialMode) {
      await page.getByRole("button", { name: "Add pairing" }).click();
      await expect(prosecution).toBeFocused();
    } else {
      await expect(prosecution).toBeVisible();
    }
    await expect(roundSelect).toHaveValue("3");
    await prosecution.selectOption(state.teams.defense.id);
    await defense.selectOption(state.teams.defense.id);
    await page.getByRole("button", { name: "Create pairing" }).click();
    await expect(
      page.getByText("P Team and D Team must be different teams.")
    ).toBeVisible();

    await roundSelect.selectOption("4");
    if (!officialMode) {
      await page.getByRole("button", { name: "Close form" }).click();
      const reopen = page.getByRole("button", { name: "Add pairing" });
      await expect(reopen).toBeFocused();
      await reopen.click();
      await expect(prosecution).toBeFocused();
    }
    await expect(roundSelect).toHaveValue("4");
    await expect(prosecution).toHaveValue(state.teams.defense.id);

    const foreignResponse = await page.request.get(
      `/api/pairings?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`
    );
    expect(foreignResponse.status()).toBe(403);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);
    await testInfo.attach("pairings-round-workspace-desktop", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("Pairings workspace blocks creation without teams on mobile", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 390,
    height: 844,
  });
  try {
    const page = await context.newPage();
    await page.goto("/pairings");
    await page
      .getByRole("combobox", { name: "Selected tournament" })
      .selectOption(state.emptyTournament.id);

    await expect(
      page.getByRole("heading", { name: "Add teams before pairing" })
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage teams" })).toHaveAttribute(
      "href",
      "/teams"
    );
    await expect(page.getByRole("button", { name: "Add pairing" })).toHaveCount(
      0
    );
    await expect(page.getByLabel("P Team")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);
    await testInfo.attach("pairings-empty-mobile", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});
