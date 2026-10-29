import { readFileSync } from "node:fs";

import { expect, test, type Browser } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
const selector = "MDEyMzQ1Njc4OWFiY2RlZg";

test.skip(
  process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE === "official",
  "The authenticated homepage entry tests cover the Beta interface."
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

test("email OTP sign-in replaces the login route and logout restores signed-out state", async ({
  page,
}) => {
  let authenticated = false;

  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") {
      await route.fulfill({
        status: authenticated ? 200 : 401,
        contentType: "application/json",
        body: JSON.stringify(
          authenticated
            ? {
                authenticated: true,
                user: { id: "browser-user" },
                csrfToken: "browser-csrf",
              }
            : { authenticated: false }
        ),
      });
      return;
    }
    if (path === "/api/auth/challenges") {
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, selector }),
      });
      return;
    }
    if (path === "/api/auth/challenges/verify") {
      expect(route.request().postDataJSON()).toEqual({
        selector,
        otp: "ABCD-2345",
      });
      authenticated = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          user: { id: "browser-user" },
          csrfToken: "browser-csrf",
        }),
      });
      return;
    }
    if (path === "/api/auth/logout") {
      authenticated = false;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true }),
      });
      return;
    }
    if (path === "/api/tournaments") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([]),
      });
      return;
    }
    await route.continue();
  });

  await page.goto("/");
  await page.getByRole("link", { name: "Sign in with email" }).click();
  await page.getByLabel("Email address").fill("judge@example.test");
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await page.getByLabel("Sign-in code").fill("ABCD-2345");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Your tournaments" })).toBeVisible();
  await expect(page.getByText("Your TrialTab session is active")).toHaveCount(0);

  await page.goBack();
  await expect(page).not.toHaveURL(/\/login$/);
  await expect(page.getByText("Your TrialTab session is active")).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in with email" })).toBeVisible();
});

test("a live ADMIN membership opens its exact tournament workspace", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    await page.evaluate(
      ({ id, name }) => {
        window.localStorage.setItem("activeTournamentId", id);
        window.localStorage.setItem("activeTournamentName", name);
      },
      state.sixBySix.tournament
    );
    const manageTournament = page
      .getByRole("link", { name: /Manage tournament/ })
      .filter({ hasText: state.tournament.name });
    await expect(manageTournament).toBeVisible();
    await expect(page.getByRole("link", { name: /Open Judge Portal/ })).toHaveCount(0);
    await manageTournament.focus();
    await expect(manageTournament).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      new RegExp(`/admin\\?tournamentId=${state.tournament.id}$`)
    );
    await expect(
      page.getByRole("heading", { name: state.tournament.name })
    ).toBeVisible();
    await expect(page.getByRole("combobox")).toHaveValue(
      state.tournament.id
    );
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "Your tournaments" })
    ).toBeVisible();
    const screenshot = "/tmp/trialtab-authenticated-home-admin-desktop.png";
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach("authenticated-home-admin-desktop", {
      path: screenshot,
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("a live JUDGE membership opens its exact tournament workspace on mobile", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    const openJudgePortal = page
      .getByRole("link", { name: /Open Judge Portal/ })
      .filter({ hasText: state.tournament.name });
    await expect(openJudgePortal).toBeVisible();
    await expect(page.getByRole("link", { name: /Manage tournament/ })).toHaveCount(0);
    await openJudgePortal.click();
    await expect(page).toHaveURL(
      new RegExp(`/judge\\?tournamentId=${state.tournament.id}$`)
    );
    await expect(page.locator("#judge-tournament")).toHaveValue(
      state.tournament.id
    );
    await expect(page.getByRole("button", { name: /Round 1/ })).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "Your tournaments" })
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    const screenshot = "/tmp/trialtab-authenticated-home-judge-mobile.png";
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach("authenticated-home-judge-mobile", {
      path: screenshot,
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("membership removal between homepage and destination fails closed", async ({
  page,
}) => {
  let membershipRevoked = false;
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authenticated: true,
        user: { id: "revoked-admin" },
        csrfToken: "browser-csrf",
      }),
    });
  });
  await page.route("**/api/tournaments", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        !membershipRevoked
          ? [
              {
                id: "revoked-tournament",
                name: "Revoked Tournament",
                rounds: 4,
                format: "4v4",
                rankingFormulaVersion: "legacy_v1",
                role: "ADMIN",
              },
            ]
          : []
      ),
    });
  });

  await page.goto("/");
  const manageTournament = page
    .getByRole("link", { name: /Manage tournament/ })
    .filter({ hasText: "Revoked Tournament" });
  await expect(manageTournament).toBeVisible();
  membershipRevoked = true;
  await manageTournament.click();
  await expect(page.getByRole("heading", { name: "No tournaments available" })).toBeVisible();
  await expect(page.getByText("Revoked Tournament")).toHaveCount(0);
});

test("an expired Session remains on the signed-out login flow without looping", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.expiredSessionToken);
  try {
    const page = await context.newPage();
    await page.goto("/login");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "Request a sign-in code" })).toBeVisible();
    await expect(page.getByText("Your TrialTab session is active")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
