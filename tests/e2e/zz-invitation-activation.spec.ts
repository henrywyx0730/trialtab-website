import { readFileSync } from "node:fs";

import { expect, test, type Browser } from "@playwright/test";

import {
  e2eEmailMessageCount,
  waitForActivationUrl,
  waitForAuthenticationOtp,
} from "./support/email-sink";
import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");
const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

test.skip(
  process.env.NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE === "official",
  "The test-only delivery sink is deliberately unavailable in Official mode."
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

test("a Judge invitation establishes a verified account and tournament membership", async ({
  browser,
}) => {
  const recipientEmail = "pending-judge@example.test";
  const invitationCount = e2eEmailMessageCount();
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const adminPage = await adminContext.newPage();
    await adminPage.goto(
      `/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    const pendingJudge = adminPage
      .getByRole("heading", { name: "Pending Judge", level: 3 })
      .locator("xpath=ancestor::article");
    await pendingJudge.getByRole("button", { name: "Send invitation" }).click();
    await expect(
      pendingJudge.getByText(/invitation sent/i, { exact: false })
    ).toBeVisible();
  } finally {
    await adminContext.close();
  }

  const activationUrl = await waitForActivationUrl({
    recipientEmail,
    after: invitationCount,
  });
  const activationContext = await browser.newContext();
  try {
    const page = await activationContext.newPage();
    await page.goto(activationUrl);
    await expect(
      page.getByRole("heading", { name: "Is this invitation yours?" })
    ).toBeVisible();
    await page.getByRole("button", { name: "Yes, this is me" }).click();
    await page.getByRole("button", { name: "Create a TrialTab account" }).click();
    const otpCount = e2eEmailMessageCount();
    await page.getByLabel("Email address").fill(recipientEmail);
    await page.getByRole("button", { name: "Send verification code" }).click();
    const otp = await waitForAuthenticationOtp({
      recipientEmail,
      purpose: "ACCOUNT_ESTABLISHMENT",
      after: otpCount,
    });
    await page.getByLabel("Verification code").fill(otp);
    await page.getByRole("button", { name: "Verify and activate" }).click();
    await expect(
      page.getByText("Your invitation is activated and your TrialTab session is ready.")
    ).toBeVisible();
    await page.getByRole("link", { name: "Return to TrialTab" }).click();
    const openPortal = page
      .getByRole("link", { name: /Open Judge Portal/u })
      .filter({ hasText: state.tournament.name });
    await expect(openPortal).toBeVisible();
    await openPortal.click();
    await expect(page).toHaveURL(/\/judge/u);
  } finally {
    await activationContext.close();
  }
});
