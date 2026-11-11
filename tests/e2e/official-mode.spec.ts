import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

test.skip(
  process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE !== "official",
  "Official-mode browser coverage runs only in an explicitly configured Official process."
);

// Counts responses per API path so a test can wait until the page's own access checks and the
// interface provider's ADMIN check have both answered, then assert that no switch appeared.
function trackResponses(page: Page) {
  const counts = new Map<string, number>();
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    counts.set(path, (counts.get(path) ?? 0) + 1);
  });
  return {
    async atLeast(path: string, count: number) {
      await expect.poll(() => counts.get(path) ?? 0).toBeGreaterThanOrEqual(count);
      await page.waitForTimeout(500);
    },
    reset() {
      counts.clear();
    },
  };
}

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
  const responses = trackResponses(page);
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Paper Ballot Tabulation System" })
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true })).toBeVisible();
  // Signed-out visitors are offered no ADMIN interface choice and no cross-environment link.
  await responses.atLeast("/api/auth/me", 2);
  await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
  await expect(page.getByText("Beta Testing", { exact: true })).toHaveCount(0);
  await expect(page.locator('a[href^="http://127.0.0.1:3418"]')).toHaveCount(0);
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
    const responses = trackResponses(page);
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
    // A Judge-only Session never sees the Classic/Modern ADMIN switch.
    await responses.atLeast("/api/tournaments", 2);
    await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
    await expect(page.locator('a[href="/admin"]')).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);

    responses.reset();
    await page.goto(`/judge?tournamentId=${encodeURIComponent(state.sixBySix.tournament.id)}`);
    await responses.atLeast("/api/tournaments", 1);
    await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
    await expect(page.locator('a[href="/admin"]')).toHaveCount(0);
    await page.goto("/");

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
        // Classic has no dashboard link; the switch reopens this same page in Modern.
        await expect(
          page
            .getByRole("navigation", { name: "TrialTab interface" })
            .getByRole("link", { name: "Modern TrialTab", exact: true })
        ).toHaveAttribute("href", path);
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

test("Official Judges management returns to the nine-step workflow in Classic and offers the same page in Modern", async ({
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
      await expect(
        page
          .getByRole("navigation", { name: "TrialTab interface" })
          .getByRole("link", { name: "Modern TrialTab", exact: true })
      ).toHaveAttribute("href", "/judges");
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

test("an Official ADMIN switches between Classic Tabulator and Modern TrialTab on one origin and Session", async ({
  browser,
}) => {
  const tournament = state.sixBySix.tournament;
  const origin = new URL(state.baseURL).origin;
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    const requests: string[] = [];
    page.on("request", (request) => requests.push(new URL(request.url()).origin));

    await page.goto("/");
    await page.getByLabel("Active Tournament").selectOption(tournament.id);
    const interfaces = page.getByRole("navigation", { name: "TrialTab interface" });

    // Classic -> Modern keeps the tournament, the origin and the Session.
    await interfaces.getByRole("link", { name: "Modern TrialTab", exact: true }).click();
    await expect(page).toHaveURL(
      `${origin}/admin?tournamentId=${encodeURIComponent(tournament.id)}`
    );
    await expect(
      page.getByRole("heading", { level: 1, name: tournament.name, exact: true })
    ).toBeVisible();
    await expect(interfaces.getByText("Modern TrialTab", { exact: true })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute(
      "href",
      "/admin"
    );
    await expect(page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Scoring reconciliation" })).toHaveCount(0);
    await expect(page.locator('a[href^="http://127.0.0.1:3418"]')).toHaveCount(0);

    // Modern -> Classic keeps the tournament.
    await interfaces.getByRole("link", { name: "Classic Tabulator", exact: true }).click();
    await expect(page).toHaveURL(
      `${origin}/?tournamentId=${encodeURIComponent(tournament.id)}`
    );
    await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);
    await expect(
      page.getByRole("region", { name: "Official tournament workflow" })
    ).toBeVisible();

    // The Classic brand returns to the Classic home from a workflow page.
    await page.goto(`/teams?tournamentId=${encodeURIComponent(tournament.id)}`);
    await page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/`);
    await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);

    expect(new Set(requests)).toEqual(new Set([origin]));
  } finally {
    await context.close();
  }
});

test("Modern TrialTab in Official refuses anonymous visitors and unauthorized tournaments", async ({
  page,
  browser,
}) => {
  const responses = trackResponses(page);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
  // The page and the interface provider share one in-flight access check here.
  await responses.atLeast("/api/auth/me", 1);
  await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);

  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const admin = await context.newPage();
    await admin.goto(
      `/admin?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`
    );
    await expect(admin.getByRole("heading", { name: "Admin access required" })).toBeVisible();
    await expect(admin.getByRole("navigation", { name: "TrialTab interface" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("Modern TrialTab stays Modern through every shared workflow page and switches back in place", async ({
  browser,
}) => {
  const tournament = state.sixBySix.tournament;
  const origin = new URL(state.baseURL).origin;
  const query = `?tournamentId=${encodeURIComponent(tournament.id)}`;
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    const requests: string[] = [];
    page.on("request", (request) => requests.push(new URL(request.url()).origin));
    const interfaces = page.getByRole("navigation", { name: "TrialTab interface" });

    async function expectModern() {
      await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute("href", "/admin");
      await expect(page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true })).toHaveCount(0);
      await expect(interfaces.getByText("Modern TrialTab", { exact: true })).toHaveAttribute(
        "aria-current",
        "page"
      );
    }

    await page.goto(`/admin${query}`);
    await expect(page.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toBeVisible();
    await expectModern();

    // Dashboard -> Teams by client-side navigation keeps Modern.
    await page.getByRole("link", { name: /^Teams/u }).first().click();
    await expect(page).toHaveURL(new RegExp(`/teams`, "u"));
    await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
    await expectModern();
    const dashboard = page
      .getByRole("navigation", { name: "Tournament operations" })
      .getByRole("link", { name: "Dashboard", exact: true });
    await expect(dashboard).toHaveAttribute("href", "/admin");

    // A full reload keeps Modern (the preference is read on the server, not only in the browser).
    await page.reload();
    await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
    await expectModern();

    for (const [path, heading] of [
      ["/pairings", "Pairings"],
      ["/ballots", "Ballot Entry"],
      ["/judges", "Judges"],
    ] as const) {
      await page.goto(`${path}${query}`);
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await expectModern();
      await expect(dashboard).toHaveAttribute("href", "/admin");
    }
    for (const [path, heading] of [
      ["/courtrooms", "Courtroom Schedule"],
      ["/ballot-review", "Ballot Review"],
      ["/standings", "Standings"],
      ["/awards", "Individual Awards"],
      ["/championship", "Championship Round"],
      ["/rosters", "Official Roster"],
    ] as const) {
      await page.goto(`${path}${query}`);
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await expectModern();
      await expect(page.getByRole("link", { name: "← Back", exact: true })).toHaveAttribute("href", "/admin");
    }

    // Switching on a shared page reopens the same page in Classic, with the same tournament.
    await page.goto(`/teams${query}`);
    await interfaces.getByRole("link", { name: "Classic Tabulator", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/teams${query}`);
    await expect(page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true })).toBeVisible();
    await expect(interfaces.getByText("Classic Tabulator", { exact: true })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(
      page
        .getByRole("navigation", { name: "Tournament operations" })
        .getByRole("link", { name: "Official workflow", exact: true })
    ).toHaveAttribute("href", "/");
    await page.goto(`/standings${query}`);
    await expect(page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "← Back", exact: true })).toHaveAttribute("href", "/");

    // And back to Modern in place.
    await interfaces.getByRole("link", { name: "Modern TrialTab", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/standings${query}`);
    await expectModern();

    expect(new Set(requests)).toEqual(new Set([origin]));
  } finally {
    await context.close();
  }
});

test("switching stays inside one loaded application: no reload, no blank loading screen", async ({
  browser,
}) => {
  const tournament = state.sixBySix.tournament;
  const origin = new URL(state.baseURL).origin;
  const query = `?tournamentId=${encodeURIComponent(tournament.id)}`;
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    const interfaces = page.getByRole("navigation", { name: "TrialTab interface" });
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "document") documents.push(new URL(request.url()).pathname);
    });

    await page.goto(`/${query}`);
    await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);
    await expect(interfaces).toBeVisible();

    // Marks this document and records whether a full-page loading screen ever appears.
    await page.evaluate(() => {
      const marked = window as unknown as { __sameDocument?: boolean; __sawLoading?: boolean };
      marked.__sameDocument = true;
      marked.__sawLoading = false;
      new MutationObserver(() => {
        if (/Loading Admin access|Checking your session/u.test(document.body.innerText)) {
          marked.__sawLoading = true;
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const sameDocument = () =>
      page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true);
    const sawLoading = () =>
      page.evaluate(() => (window as unknown as { __sawLoading?: boolean }).__sawLoading === true);
    documents.length = 0;

    // Repeated home switching: Classic <-> Modern three times.
    for (let round = 0; round < 3; round += 1) {
      await interfaces.getByRole("link", { name: "Modern TrialTab", exact: true }).click();
      await expect(page).toHaveURL(`${origin}/admin${query}`);
      await expect(page.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toBeVisible();
      await expect(interfaces.getByText("Modern TrialTab", { exact: true })).toHaveAttribute("aria-current", "page");

      await interfaces.getByRole("link", { name: "Classic Tabulator", exact: true }).click();
      await expect(page).toHaveURL(`${origin}/${query}`);
      await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);
      await expect(page.getByRole("region", { name: "Official tournament workflow" })).toBeVisible();
    }

    // In-place switching on a workflow page keeps the page, its tournament and its form state.
    await page.getByRole("region", { name: "Official tournament workflow" })
      .getByRole("link", { name: "Manage Teams" })
      .click();
    await expect(page).toHaveURL(`${origin}/teams${query}`);
    await expect(page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true })).toBeVisible();
    const teamNumber = page.getByLabel("Team number", { exact: true });
    await expect(teamNumber).toBeVisible();
    for (let round = 0; round < 2; round += 1) {
      await interfaces.getByRole("link", { name: "Modern TrialTab", exact: true }).click();
      await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute("href", "/admin");
      await expect(page).toHaveURL(`${origin}/teams${query}`);
      await interfaces.getByRole("link", { name: "Classic Tabulator", exact: true }).click();
      await expect(page.getByRole("link", { name: "TrialTab Classic Tabulator", exact: true })).toBeVisible();
      // Classic always shows its create form, even after visiting Modern.
      await expect(teamNumber).toBeVisible();
    }
    await interfaces.getByRole("link", { name: "Modern TrialTab", exact: true }).click();
    await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute("href", "/admin");

    expect(documents, "no full-page navigation while switching").toEqual([]);
    expect(await sameDocument()).toBe(true);
    expect(await sawLoading(), "no full-page loading screen while switching").toBe(false);

    // A reload keeps the selected interface and the page.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute("href", "/admin");
    await expect(interfaces.getByText("Modern TrialTab", { exact: true })).toHaveAttribute("aria-current", "page");
  } finally {
    await context.close();
  }
});

test("an expired Session switching interfaces gets sign-in, never cached ADMIN data", async ({
  browser,
}) => {
  const tournament = state.sixBySix.tournament;
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    const interfaces = page.getByRole("navigation", { name: "TrialTab interface" });
    await page.goto(`/?tournamentId=${encodeURIComponent(tournament.id)}`);
    await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);
    await expect(interfaces).toBeVisible();

    // The Session disappears (expiry, sign-out elsewhere, revocation) while the page is open.
    await context.clearCookies();
    await interfaces.getByRole("link", { name: "Modern TrialTab", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\?tournamentId=/u);
    await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toHaveCount(0);
    await expect(page.getByText("Tournament workflow")).toHaveCount(0);
    // The switch disappears as soon as the live check fails.
    await expect(interfaces).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("the shared header keeps the switch and Sign out at identical coordinates in both interfaces", async ({
  browser,
}) => {
  const tournament = state.sixBySix.tournament;
  const query = `?tournamentId=${encodeURIComponent(tournament.id)}`;
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const interfaces = page.getByRole("navigation", { name: "TrialTab interface" });
      const header = page.locator("[data-official-header]");
      const classicPill = interfaces.getByText("Classic Tabulator", { exact: true });
      const modernPill = interfaces.getByText("Modern TrialTab", { exact: true });
      const signOut = header.getByRole("button", { name: "Sign out", exact: true });

      async function geometry() {
        const boxes = await Promise.all(
          [header, interfaces, classicPill, modernPill].map((locator) => locator.boundingBox())
        );
        const signOutBox = await signOut.boundingBox();
        return {
          boxes,
          signOutRight: signOutBox ? Math.round((signOutBox.x + signOutBox.width) * 10) / 10 : null,
          signOutY: signOutBox?.y ?? null,
        };
      }

      await page.goto(`/${query}`);
      await expect(page.getByLabel("Active Tournament")).toHaveValue(tournament.id);
      await expect(classicPill).toHaveAttribute("aria-current", "page");
      const classicHome = await geometry();
      expect(classicHome.boxes.every(Boolean)).toBe(true);

      // Switch by clicking fixed screen coordinates: the Modern pill's position on the Classic page.
      const modernBox = classicHome.boxes[3]!;
      await page.mouse.click(modernBox.x + modernBox.width / 2, modernBox.y + modernBox.height / 2);
      await expect(page).toHaveURL(new RegExp(`/admin\\?tournamentId=`, "u"));
      await expect(modernPill).toHaveAttribute("aria-current", "page");
      const modernHome = await geometry();
      expect(modernHome).toEqual(classicHome);

      // And back, again without moving to a different place on screen than the Classic pill was.
      const classicBox = classicHome.boxes[2]!;
      await page.mouse.click(classicBox.x + classicBox.width / 2, classicBox.y + classicBox.height / 2);
      await expect(page).toHaveURL(new RegExp(`/\\?tournamentId=`, "u"));
      await expect(classicPill).toHaveAttribute("aria-current", "page");
      expect(await geometry()).toEqual(classicHome);

      // Workflow pages share the same header geometry in both interfaces.
      await page.goto(`/teams${query}`);
      await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
      await expect(classicPill).toHaveAttribute("aria-current", "page");
      const classicTeams = await geometry();
      await page.mouse.click(modernBox.x + modernBox.width / 2, modernBox.y + modernBox.height / 2);
      await expect(modernPill).toHaveAttribute("aria-current", "page");
      const modernTeams = await geometry();
      expect(modernTeams.boxes.slice(1)).toEqual(classicTeams.boxes.slice(1));
      expect(classicTeams.boxes.slice(1)).toEqual(classicHome.boxes.slice(1));
      expect(modernTeams.signOutRight).toBe(classicHome.signOutRight);
      expect(modernTeams.signOutY).toBe(classicHome.signOutY);

      // A page with no Sign out keeps the switch in the same place too.
      await page.goto(`/standings${query}`);
      await expect(page.getByRole("heading", { name: "Standings", exact: true })).toBeVisible();
      await expect(modernPill).toHaveAttribute("aria-current", "page");
      expect(await interfaces.boundingBox()).toEqual(classicHome.boxes[1]);

      // Nothing overlaps and nothing scrolls sideways.
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      ).toBe(true);
      await expect(page.getByText(/NUMT Tabulator|July 7 operations interface|July operations interface/u)).toHaveCount(0);
    } finally {
      await context.close();
    }
  }
});
