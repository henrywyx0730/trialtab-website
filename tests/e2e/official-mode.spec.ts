import { readFileSync } from "node:fs";

import { expect, test, type Browser } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

test.skip(
  process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE !== "official",
  "Official-mode browser coverage runs only in an explicitly configured Official process."
);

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

test("Official Scoring presents the recovered July entry workflow", async ({
  page,
}, testInfo) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Paper Ballot Tabulation System" })
  ).toBeVisible();
  await expect(page.getByText("NUMT Tabulator v0.1")).toBeVisible();
  await expect(page.getByText("Official Scoring", { exact: true })).toHaveAttribute(
    "aria-current",
    "page"
  );
  await expect(page.getByRole("link", { name: "Beta Testing" })).toHaveAttribute(
    "href",
    "http://127.0.0.1:3418"
  );
  await expect(page.getByText("Official scoring requires an authorized account.")).toBeVisible();

  await testInfo.attach("official-mode-signed-out-desktop", {
    body: await page.screenshot({ fullPage: true }),
    contentType: "image/png",
  });
});

test("an authorized ADMIN receives the exact nine-step current-scoring workflow", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.goto("/");

    const tournament = page.getByLabel("Active Tournament");
    await expect(tournament).toBeVisible();
    await tournament.selectOption(state.sixBySix.tournament.id);
    await expect(
      page.getByText(`Active Tournament: ${state.sixBySix.tournament.name}`)
    ).toBeVisible();
    await expect(page.getByText("This tournament is blocked from Official Scoring.")).toHaveCount(0);

    const workflow = page.getByRole("region", {
      name: "Official tournament workflow",
    });
    await expect(workflow.getByRole("link")).toHaveCount(9);
    await expect(workflow.getByRole("link", { name: "Enter Ballots" })).toHaveAttribute(
      "href",
      `/ballots?tournamentId=${state.sixBySix.tournament.id}`
    );
    await expect(workflow.getByText("Standings / Export", { exact: true })).toBeVisible();

    await testInfo.attach("official-mode-admin-desktop", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("Official Scoring opens every July workflow for the authorized tournament", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    const tournamentId = state.sixBySix.tournament.id;
    const destinations = [
      ["/setup", "Setup Tournament"],
      ["/teams", "Teams"],
      ["/pairings", "Pairings"],
      ["/courtrooms", "Courtroom Schedule"],
      ["/ballots", "Ballot Entry"],
      ["/ballot-review", "Ballot Review"],
      ["/standings", "Standings"],
      ["/awards", "Individual Awards"],
      ["/championship", "Championship Round"],
    ] as const;

    for (const [path, heading] of destinations) {
      await page.goto(`${path}?tournamentId=${encodeURIComponent(tournamentId)}`);
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      expect(new URL(page.url()).searchParams.get("tournamentId")).toBe(
        tournamentId
      );
    }

    await page.goto(`/courtrooms?tournamentId=${encodeURIComponent(tournamentId)}`);
    await page.getByLabel(/^Room for Round 1,/u).first().fill("Official E2E Room");
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await expect(page.getByText("Saved courtroom schedule.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(/^Room for Round 1,/u).first()).toHaveValue("Official E2E Room");

    await testInfo.attach("official-mode-courtroom-desktop", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("Judge-only Official access stays scoped and responsive", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await expect(page.getByText("No official tab-room access")).toBeVisible();
    await expect(
      page.getByRole("link", {
        name: `Open ${state.sixBySix.tournament.name} Judge Portal`,
      })
    ).toHaveAttribute(
      "href",
      `/judge?tournamentId=${state.sixBySix.tournament.id}`
    );
    await expect(page.getByLabel("Active Tournament")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);

    await testInfo.attach("official-mode-judge-mobile", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("Official ADMIN navigation stays scoped and usable on mobile", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    const tournamentId = state.sixBySix.tournament.id;
    const destinations = [
      "/setup",
      "/teams",
      "/pairings",
      "/courtrooms",
      "/ballots",
      "/ballot-review",
      "/standings",
      "/awards",
      "/championship",
    ] as const;

    await page.goto("/");
    await page.getByLabel("Active Tournament").selectOption(tournamentId);
    await expect(
      page.getByRole("region", { name: "Official tournament workflow" })
    ).toBeVisible();

    for (const path of destinations) {
      await page.goto(`${path}?tournamentId=${encodeURIComponent(tournamentId)}`);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);
    }

    await page.goto(
      `/courtrooms?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`
    );
    await expect(
      page.getByText(
        "This tournament is unavailable or your ADMIN access has changed."
      )
    ).toBeVisible();
    await expect(page.getByText("Active Tournament:")).toHaveCount(0);

    await testInfo.attach("official-mode-admin-mobile-authorization", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("Official Teams, Pairings, and Ballot Entry return to the nine-step workflow", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const tournament = state.sixBySix.tournament;
  const destinations = [
    ["/teams", "Teams"],
    ["/pairings", "Pairings"],
    ["/ballots", "Ballot Entry"],
  ] as const;

  for (const viewport of [
    { name: "desktop", width: 1280, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize(viewport);

      for (const [path, heading] of destinations) {
        await page.goto(`${path}?tournamentId=${encodeURIComponent(tournament.id)}`);
        await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();

        const navigationLink = page
          .getByRole("navigation", { name: "Tournament operations" })
          .getByRole("link", { name: "Official workflow", exact: true });
        const backLink = page.getByRole("link", { name: "← Official workflow", exact: true });
        await expect(navigationLink).toBeVisible();
        await expect(navigationLink).toHaveAttribute("href", "/");
        await expect(backLink).toBeVisible();
        await expect(backLink).toHaveAttribute("href", "/");
        await expect(page.locator('a[href="/admin"]')).toHaveCount(0);
        await expect(page.getByText(/Admin dashboard|Dashboard/u)).toHaveCount(0);

        let reached = false;
        for (let step = 0; step < 20 && !reached; step += 1) {
          await page.keyboard.press("Tab");
          reached = await backLink.evaluate((element) => element === document.activeElement);
        }
        expect(reached, `${path} back link is keyboard reachable`).toBe(true);
        expect(
          await backLink.evaluate((element) => element.matches(":focus-visible"))
        ).toBe(true);

        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/\/$/u);
        await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);
        await expect(
          page.getByRole("region", { name: "Official tournament workflow" })
        ).toBeVisible();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        ).toBe(true);
      }

      await page.goto(
        `/teams?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`
      );
      const returnLink = page.getByRole("link", {
        name: "Return to Official workflow",
        exact: true,
      });
      await expect(returnLink).toHaveAttribute("href", "/");
      await returnLink.click();
      await expect(page).toHaveURL(/\/$/u);
      await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);

      await testInfo.attach(`official-mode-return-navigation-${viewport.name}`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
    } finally {
      await context.close();
    }
  }
});

test("Official Judges management returns to the nine-step workflow, never the Beta dashboard", async ({
  browser,
}) => {
  const tournament = state.sixBySix.tournament;
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      await page.goto(`/judges?tournamentId=${encodeURIComponent(tournament.id)}`);
      await expect(page.getByRole("heading", { name: "Judges", exact: true })).toBeVisible();
      const navigationLink = page
        .getByRole("navigation", { name: "Tournament operations" })
        .getByRole("link", { name: "Official workflow", exact: true });
      await expect(navigationLink).toBeVisible();
      await expect(navigationLink).toHaveAttribute("href", "/");
      await expect(page.locator('a[href="/admin"]')).toHaveCount(0);
      await expect(page.getByText(/Admin dashboard|Dashboard/u)).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      ).toBe(true);
    } finally {
      await context.close();
    }
  }
});
