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

for (const viewport of [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
] as const) {
  test(`Admin dashboard renders the live tournament workflow on ${viewport.name}`, async ({
    browser,
  }, testInfo) => {
    const context = await authenticatedAdminContext(browser, viewport);
    try {
      const page = await context.newPage();
      await page.goto("/admin");

      const tournamentSelect = page.getByRole("combobox");
      await expect(tournamentSelect).toBeVisible();
      await tournamentSelect.selectOption(state.tournament.id);
      await expect(
        page.getByRole("heading", { name: state.tournament.name })
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Tournament workflow" })
      ).toBeVisible();

      for (const name of [
        "Teams",
        "Judges",
        "Pairings",
        "Ballot review",
        "Standings",
        "Individual awards",
        "Championship",
      ]) {
        await expect(
          page.getByRole("link", { name: new RegExp(`^${name}`) })
        ).toBeVisible();
      }
      for (const name of ["Ballots", "Roster review", "Courtroom schedule"]) {
        await expect(page.getByRole("link", { name: new RegExp(`^${name}`) })).toHaveCount(0);
      }
      // Official retired its read-only setup page (it redirects to this dashboard), so only Beta
      // links to /setup from here.
      await expect(
        page.getByRole("link", { name: /Review tournament setup/ })
      ).toHaveCount(
        process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE === "official" ? 0 : 1
      );

      const hasHorizontalOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(hasHorizontalOverflow).toBe(false);

      await testInfo.attach(`admin-dashboard-${viewport.name}`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    } finally {
      await context.close();
    }
  });
}
