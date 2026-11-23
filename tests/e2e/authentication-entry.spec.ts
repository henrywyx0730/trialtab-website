import { readFileSync } from "node:fs";

import { expect, test, type Browser } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";
import {
  e2eEmailMessageCount,
  waitForAuthenticationOtp,
} from "./support/email-sink";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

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
  const messageCount = e2eEmailMessageCount();
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in with email" }).click();
  await page.getByLabel("Email address").fill("judge-a@example.test");
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  const otp = await waitForAuthenticationOtp({
    recipientEmail: "judge-a@example.test",
    purpose: "SIGN_IN",
    after: messageCount,
  });
  await page.getByLabel("Sign-in code").fill(otp);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  // An account without a password is offered one once; declining continues as before.
  await expect(page.getByRole("heading", { name: "Sign in faster next time" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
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
                roles: ["ADMIN"],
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

test("password enrollment, password sign-in, and forgot-password reset keep email codes working", async ({
  page,
}, testInfo) => {
  // A password change signs out every session of the account, so this uses the Judge whose seeded
  // session no later spec reuses (only admin-pairing-judge-assignments, which runs earlier).
  const email = "judge-revocable@example.test";
  const first = "judges keep the record straight";
  const second = "a fresh phrase after reset";
  async function emailCodeSignIn() {
    const messageCount = e2eEmailMessageCount();
    await page.getByRole("button", { name: "Send sign-in code" }).click();
    const otp = await waitForAuthenticationOtp({ recipientEmail: email, purpose: "SIGN_IN", after: messageCount });
    await page.getByLabel("Sign-in code").fill(otp);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  async function signOut() {
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in with email" })).toBeVisible();
  }

  // 1. Email code, then set a password from the one-time offer.
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await emailCodeSignIn();
  await expect(page.getByRole("heading", { name: "Sign in faster next time" })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill("short");
  await page.getByLabel("Confirm new password", { exact: true }).fill("short");
  await page.getByRole("button", { name: "Save password and continue" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Use at least 8 characters." })).toBeVisible();
  await page.getByLabel("New password", { exact: true }).fill(first);
  await page.getByLabel("Confirm new password", { exact: true }).fill(first);
  await page.getByRole("button", { name: "Save password and continue" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Your tournaments" })).toBeVisible();
  await signOut();

  // 2. Password sign-in: a wrong password is refused generically, the right one signs in.
  await page.goto("/login");
  // Email code stays the default; nothing about the account is remembered in the browser.
  await expect(page.getByRole("button", { name: "Email code", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Password", exact: true }).click();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("not the password at all");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(/don.t match a TrialTab account with a password/u)).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(first);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Your tournaments" })).toBeVisible();
  await signOut();

  // 3. Forgot password: a single-use email code, then a new password.
  await page.goto("/login");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Password", exact: true }).click();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await expect(page.getByText(/send a one-time sign-in code/u)).toBeVisible();
  await page.getByLabel("Email address").fill(email);
  await emailCodeSignIn();
  await expect(page).toHaveURL(/\/account\/password\?reset=1$/);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await testInfo.attach("password-reset-mobile", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  await page.getByLabel("New password", { exact: true }).fill(second);
  await page.getByLabel("Confirm new password", { exact: true }).fill(second);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("heading", { name: "Password saved" })).toBeVisible();
  await page.getByRole("link", { name: "Continue to TrialTab" }).click();
  await signOut();

  // The old password no longer works; the new one does; email codes still work.
  await page.goto("/login");
  await page.getByRole("button", { name: "Password", exact: true }).click();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(first);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(/don.t match a TrialTab account with a password/u)).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(second);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your tournaments" })).toBeVisible();
  await signOut();
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await emailCodeSignIn();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Your tournaments" })).toBeVisible();
});
