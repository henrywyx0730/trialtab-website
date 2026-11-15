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

// Signs a browser in with a seeded Session. `legacyInterfaceCookie` adds the preference cookie
// the retired Classic/Modern switch used to write, to prove it no longer affects routing.
async function authenticatedContext(
  browser: Browser,
  token: string,
  legacyInterfaceCookie: "classic" | "modern" | null = null
) {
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
    ...(legacyInterfaceCookie
      ? [{ name: "trialtab_interface", value: legacyInterfaceCookie, url: state.baseURL, sameSite: "Lax" as const }]
      : []),
  ]);
  return context;
}

async function legacyCookie(context: Awaited<ReturnType<typeof authenticatedContext>>) {
  return (await context.cookies(state.baseURL)).find(({ name }) => name === "trialtab_interface")?.value ?? null;
}

// Records whether retired Classic content or the retired interface switch ever rendered.
async function watchForClassic(page: Page) {
  await page.addInitScript(() => {
    const marked = window as unknown as { __sawClassic?: boolean };
    marked.__sawClassic = false;
    new MutationObserver(() => {
      const text = document.body?.innerText ?? "";
      if (/Paper Ballot Tabulation System|Classic Tabulator|Official workflow/u.test(text)) {
        marked.__sawClassic = true;
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __sawClassic?: boolean }).__sawClassic === true);
}

const noOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("signed-out visitors get the Modern home with no interface switch or Beta link", async ({
  page,
}, testInfo) => {
  const responses = trackResponses(page);
  const sawClassic = await watchForClassic(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Sign in with email" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Activate an invitation" })).toBeVisible();
  await responses.atLeast("/api/auth/me", 1);
  await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
  await expect(page.getByLabel("TrialTab environment")).toHaveCount(0);
  await expect(page.locator('a[href^="http://127.0.0.1:3418"]')).toHaveCount(0);
  expect(await sawClassic()).toBe(false);
  await testInfo.attach("official-mode-signed-out", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
});

test("ADMINs land on the Modern dashboard on desktop and mobile without a Classic flash or loop", async ({
  browser,
}, testInfo) => {
  const tournament = state.sixBySix.tournament;
  for (const viewport of [
    { name: "desktop", width: 1280, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const sawClassic = await watchForClassic(page);
      await page.goto("/");
      await expect(page).toHaveURL(/\/admin(\?tournamentId=.*)?$/u);
      await expect(page.getByRole("heading", { name: "Tournament workflow" })).toBeVisible();
      await page.waitForTimeout(1000);
      await expect(page).toHaveURL(/\/admin(\?tournamentId=.*)?$/u);
      await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
      expect(await sawClassic()).toBe(false);
      expect(await noOverflow(page)).toBe(true);

      // The URL's tournament is carried when this account administers it.
      await page.goto(`/?tournamentId=${encodeURIComponent(tournament.id)}`);
      await expect(page).toHaveURL(`${new URL(state.baseURL).origin}/admin?tournamentId=${encodeURIComponent(tournament.id)}`);
      await expect(page.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toBeVisible();
      await testInfo.attach(`official-mode-dashboard-${viewport.name}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    } finally {
      await context.close();
    }
  }
});

test("legacy Classic cookies and URLs open Modern destinations and keep the Session", async ({ browser }) => {
  const tournament = state.sixBySix.tournament;
  const query = `?tournamentId=${encodeURIComponent(tournament.id)}`;
  const origin = new URL(state.baseURL).origin;
  for (const cookie of ["classic", "modern"] as const) {
    const context = await authenticatedContext(browser, state.users.admin.token, cookie);
    try {
      const page = await context.newPage();
      const sawClassic = await watchForClassic(page);
      await page.goto(`/${query}`);
      await expect(page).toHaveURL(`${origin}/admin${query}`);
      await expect(page.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toBeVisible();
      // The retired preference cookie is removed and never comes back.
      await expect.poll(() => legacyCookie(context)).toBe(null);

      // The retired Classic setup page opens the dashboard with the same tournament.
      await page.goto(`/setup${query}`);
      await expect(page).toHaveURL(`${origin}/admin${query}`);
      await expect(page.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toBeVisible();

      // Shared workflow pages are Modern, and reloads stay Modern.
      await page.goto(`/teams${query}`);
      await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute("href", "/admin");
      expect(await sawClassic(), `no Classic content with a legacy ${cookie} cookie`).toBe(false);
      expect(await legacyCookie(context)).toBe(null);
    } finally {
      await context.close();
    }
  }

  // Signed out, the legacy setup URL still lands on the dashboard's own sign-in state.
  const anonymous = await browser.newContext();
  try {
    const page = await anonymous.newPage();
    await page.goto(`/setup${query}`);
    await expect(page).toHaveURL(`${origin}/admin${query}`);
    await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
  } finally {
    await anonymous.close();
  }
});

test("the Modern dashboard offers the Judge Portal only for a live JUDGE grant", async ({
  browser,
}, testInfo) => {
  const tournament = state.sixBySix.tournament;
  const query = `?tournamentId=${encodeURIComponent(tournament.id)}`;
  for (const viewport of [
    { name: "desktop", width: 1280, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    // ADMIN-only (the seeded ADMIN has no JUDGE grant): no Judge Portal entry.
    const adminOnly = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await adminOnly.newPage();
      await page.setViewportSize(viewport);
      await page.goto(`/admin${query}`);
      await expect(page.getByRole("heading", { name: "Tournament workflow" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Judge Portal", exact: true })).toHaveCount(0);
    } finally {
      await adminOnly.close();
    }

    // ADMIN + JUDGE as reported by the tournament list: the entry appears in the header.
    const dual = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await dual.newPage();
      await page.setViewportSize(viewport);
      await page.route("**/api/tournaments", async (route) => {
        const response = await route.fetch();
        const list = (await response.json()) as Array<{ id: string; roles: string[] }>;
        await route.fulfill({
          response,
          json: list.map((item) =>
            item.id === tournament.id ? { ...item, roles: [...item.roles, "JUDGE"] } : item
          ),
        });
      });
      await page.goto(`/admin${query}`);
      await expect(page.getByRole("heading", { name: "Tournament workflow" })).toBeVisible();
      const header = page.locator("[data-official-header]");
      const judgePortal = header.getByRole("link", { name: "Judge Portal", exact: true });
      await expect(judgePortal).toBeVisible();
      await expect(judgePortal).toHaveAttribute("href", `/judge${query}`);
      // The ADMIN dashboard itself stays available alongside it; no interface switch remains.
      await expect(page.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await testInfo.attach(`official-mode-dual-role-${viewport.name}`, {
        body: await page.screenshot({ fullPage: false }),
        contentType: "image/png",
      });
      if (viewport.name === "desktop") {
        await page.screenshot({ path: "test-results/ux/dual-role-dashboard-desktop.png" });
      } else {
        await page.screenshot({ path: "test-results/ux/dual-role-dashboard-mobile.png" });
      }

      // The link grants nothing: without a real JUDGE grant the Judge Portal refuses on the server.
      await page.unroute("**/api/tournaments");
      await judgePortal.click();
      await expect(page).toHaveURL(new RegExp(`/judge\\?tournamentId=`, "u"));
      await expect(page.getByRole("heading", { name: "Tournament workflow" })).toHaveCount(0);
      await expect(page.locator("#judge-tournament")).toHaveCount(0);
    } finally {
      await dual.close();
    }
  }
});

test("Judge-only accounts reach only their Judge Portal, never ADMIN navigation", async ({
  browser,
}, testInfo) => {
  // judgeB judges exactly one tournament: "/" opens that Judge Portal directly.
  const single = await authenticatedContext(browser, state.users.judgeB.token);
  try {
    const page = await single.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`/judge\\?tournamentId=${encodeURIComponent(state.tournament.id)}$`, "u"));
    await expect(page.getByRole("heading", { name: "Judge Portal", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
    await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute("href", "/");
    await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Tournament workflow" })).toHaveCount(0);
  } finally {
    await single.close();
  }

  // judgeA judges two tournaments: "/" lists both Judge Portals and nothing administrative.
  const multiple = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await multiple.newPage();
    const responses = trackResponses(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Your tournaments" })).toBeVisible();
    await expect(page).toHaveURL(/\/$/u);
    await expect(
      page.getByRole("link").filter({ hasText: state.sixBySix.tournament.name })
    ).toHaveAttribute("href", `/judge?tournamentId=${state.sixBySix.tournament.id}`);
    await expect(page.getByRole("link", { name: /Manage tournament/u })).toHaveCount(0);
    await responses.atLeast("/api/tournaments", 1);
    await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
    await testInfo.attach("official-mode-judge-home-mobile", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  } finally {
    await multiple.close();
  }
});

test("every Modern workflow page opens for the authorized tournament and saves courtrooms", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    const tournamentId = state.sixBySix.tournament.id;
    for (const [path, heading] of [
      ["/teams", "Teams"],
      ["/judges", "Judges"],
      ["/pairings", "Pairings"],
      ["/courtrooms", "Courtroom Schedule"],
      ["/ballots", "Ballot Entry"],
      ["/ballot-review", "Ballot Review"],
      ["/standings", "Standings"],
      ["/awards", "Individual Awards"],
      ["/championship", "Championship Round"],
      ["/rosters", "Official Roster"],
    ] as const) {
      await page.goto(`${path}?tournamentId=${encodeURIComponent(tournamentId)}`);
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      expect(new URL(page.url()).searchParams.get("tournamentId")).toBe(tournamentId);
      await expect(page.getByRole("link", { name: "TrialTab home" })).toHaveAttribute("href", "/admin");
      await expect(page.getByRole("navigation", { name: "TrialTab interface" })).toHaveCount(0);
    }

    await page.goto(`/courtrooms?tournamentId=${encodeURIComponent(tournamentId)}`);
    await page.getByLabel(/^Room for Round 1,/u).first().fill("Official E2E Room");
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await expect(page.getByText("Saved courtroom schedule.")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(/^Room for Round 1,/u).first()).toHaveValue("Official E2E Room");
    await testInfo.attach("official-mode-courtroom", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  } finally {
    await context.close();
  }
});

test("Modern workflow pages return to the dashboard by keyboard on desktop and mobile", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const tournament = state.sixBySix.tournament;
  const origin = new URL(state.baseURL).origin;
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const context = await authenticatedContext(browser, state.users.admin.token);
    try {
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      for (const [path, heading] of [
        ["/teams", "Teams"],
        ["/pairings", "Pairings"],
        ["/ballots", "Ballot Entry"],
      ] as const) {
        await page.goto(`${path}?tournamentId=${encodeURIComponent(tournament.id)}`);
        await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
        const dashboard = page
          .getByRole("navigation", { name: "Tournament operations" })
          .getByRole("link", { name: "Dashboard", exact: true });
        await expect(dashboard).toHaveAttribute("href", "/admin");
        const backLink = page.getByRole("link", { name: "← Admin dashboard", exact: true });
        await expect(backLink).toHaveAttribute("href", "/admin");
        await expect(page.getByText(/Official workflow|Classic Tabulator/u)).toHaveCount(0);
        let reached = false;
        for (let step = 0; step < 20 && !reached; step += 1) {
          await page.keyboard.press("Tab");
          reached = await backLink.evaluate((element) => element === document.activeElement);
        }
        expect(reached, `${path} back link is keyboard reachable`).toBe(true);
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(new RegExp(`${origin}/admin`, "u"));
        await expect(page.getByRole("heading", { name: "Tournament workflow" })).toBeVisible();
        expect(await noOverflow(page)).toBe(true);
      }
      await page.goto(`/teams?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`);
      await expect(page.getByRole("link", { name: "Return to dashboard", exact: true })).toHaveAttribute("href", "/admin");
    } finally {
      await context.close();
    }
  }
});

test("ADMIN workflow pages stay scoped and usable on mobile", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    const tournamentId = state.sixBySix.tournament.id;
    for (const path of ["/admin", "/teams", "/pairings", "/courtrooms", "/ballots", "/ballot-review", "/standings", "/awards", "/championship"]) {
      await page.goto(`${path}?tournamentId=${encodeURIComponent(tournamentId)}`);
      expect(await noOverflow(page), path).toBe(true);
    }
    await page.goto(`/courtrooms?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`);
    await expect(page.getByText("This tournament is unavailable or your ADMIN access has changed.")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("the Modern dashboard refuses anonymous visitors, unauthorized tournaments, and expired Sessions", async ({
  page,
  browser,
}) => {
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();

  const tournament = state.sixBySix.tournament;
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const admin = await context.newPage();
    await admin.goto(`/admin?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`);
    await expect(admin.getByRole("heading", { name: "Admin access required" })).toBeVisible();

    await admin.goto(`/admin?tournamentId=${encodeURIComponent(tournament.id)}`);
    await expect(admin.getByRole("heading", { level: 1, name: tournament.name, exact: true })).toBeVisible();
    // The Session disappears (expiry, sign-out elsewhere, revocation) while the page is open.
    await context.clearCookies();
    await admin.goto(`/?tournamentId=${encodeURIComponent(tournament.id)}`);
    await expect(admin.getByRole("link", { name: "Sign in with email" })).toBeVisible();
    await admin.goto(`/admin?tournamentId=${encodeURIComponent(tournament.id)}`);
    await expect(admin.getByRole("heading", { name: "Sign in to continue" })).toBeVisible();
    await expect(admin.getByText("Tournament workflow")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
