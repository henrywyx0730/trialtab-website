import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { e2eEmailMessageCount, waitForActivationUrl } from "./support/email-sink";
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

// The header's only exit is a "Back to Home" control in the upper left, returning to "/" (which
// routes each visitor to their own authorized home) and never naming a dashboard.
async function expectBackToHome(page: Page) {
  const header = page.locator("header").first();
  const back = header.getByRole("link", { name: "Back to Home" });
  await expect(back).toBeVisible();
  await expect(back).toHaveAttribute("href", "/");
  await expect(header.getByRole("link", { name: /Dashboard/u })).toHaveCount(0);
  const backBox = (await back.boundingBox())!;
  const brandBox = (await header.getByRole("link", { name: /^TrialTab/u }).boundingBox())!;
  const headerBox = (await header.boundingBox())!;
  expect(backBox.x - headerBox.x).toBeLessThan(16);
  expect(backBox.y - headerBox.y).toBeLessThan(40);
  expect(backBox.x).toBeLessThan(brandBox.x);
  expect(backBox.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("a different signed-in account is never given the invitation", async ({ browser }) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.route("**/api/activate/preview", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          available: true,
          identity: {
            type: "JUDGE",
            displayName: "Stubbed Judge",
            tournament: { id: state.tournament.id, name: state.tournament.name },
          },
        }),
      })
    );
    let acceptCalls = 0;
    await page.route("**/api/activate/accept", (route) => {
      acceptCalls += 1;
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: "ACCOUNT_CONTEXT_CONFLICT" }),
      });
    });
    await page.goto("/activate#id=N1-2345-6789-ABCD-EFGH-JKMN-PQRS-TVWX");
    await expect(page).toHaveURL(/\/activate$/u);
    await expectBackToHome(page);
    await page.getByRole("button", { name: "Accept and open Judge Portal" }).click();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "signed in to a different TrialTab account" })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out and accept" })).toBeVisible();
    await expect(page).toHaveURL(/\/activate$/u);
    expect(acceptCalls).toBe(1);
  } finally {
    await context.close();
  }
});

test("an existing account is asked to sign in instead of receiving a session", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.route("**/api/activate/preview", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          available: true,
          identity: {
            type: "JUDGE",
            displayName: "Stubbed Judge",
            tournament: { id: state.tournament.id, name: state.tournament.name },
          },
        }),
      })
    );
    await page.route("**/api/activate/accept", (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: "SIGN_IN_REQUIRED" }),
      })
    );
    await page.goto("/activate#id=N1-2345-6789-ABCD-EFGH-JKMN-PQRS-TVWX");
    await page.getByRole("button", { name: "Accept and open Judge Portal" }).click();
    await expect(page.getByRole("heading", { name: "Sign in to accept" })).toBeVisible();
    await expect(
      page.getByText("This email already has a TrialTab account. Sign in to accept the invitation.")
    ).toBeVisible();
    await expect(page.getByLabel("Verified account email")).toBeVisible();
    expect((await context.cookies()).some((cookie) => cookie.name === state.cookieName)).toBe(false);
  } finally {
    await context.close();
  }
});

test("a Judge accepts an invitation with one click and lands in the Judge Portal", async ({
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
  expect(new URL(activationUrl).search).toBe("");
  expect(new URL(activationUrl).hash.startsWith("#id=")).toBe(true);

  // A mail security scanner that renders the link, scripts included, must not
  // consume the invitation.
  const scannerContext = await browser.newContext();
  try {
    const scanner = await scannerContext.newPage();
    await scanner.goto(activationUrl);
    await expect(
      scanner.getByRole("heading", { name: "You’re invited to judge" })
    ).toBeVisible();
    await scanner.waitForTimeout(500);
  } finally {
    await scannerContext.close();
  }

  const afterInvitation = e2eEmailMessageCount();
  const judgeContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await judgeContext.newPage();
    await page.goto(activationUrl);
    await expect(
      page.getByRole("heading", { name: "You’re invited to judge" })
    ).toBeVisible();
    await expect(page.getByText(state.tournament.name)).toBeVisible();
    await expect(page.getByText("Pending Judge")).toBeVisible();
    await expect(page).toHaveURL(/\/activate$/u);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    await expect(page.getByLabel(/email/i)).toHaveCount(0);

    await expectBackToHome(page);
    await page.getByRole("button", { name: "Accept and open Judge Portal" }).click();
    // The new account may set a password first; skipping opens the Judge Portal as before.
    await expect(page.getByRole("heading", { name: "Your invitation is active" })).toBeVisible();
    await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/activate$/u);
    await page.getByRole("link", { name: "Skip for now and open the Judge Portal" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/judge\\?tournamentId=${encodeURIComponent(state.tournament.id)}$`, "u")
    );
    await expect(
      page.getByRole("heading", { name: "Judge Portal", level: 1, exact: true })
    ).toBeVisible();
    expect(e2eEmailMessageCount()).toBe(afterInvitation);
  } finally {
    await judgeContext.close();
  }

  const replayContext = await browser.newContext();
  try {
    const replay = await replayContext.newPage();
    await replay.goto(activationUrl);
    await expect(
      replay.getByRole("heading", { name: "This invitation has already been accepted" })
    ).toBeVisible();
    await expect(replay.getByRole("button", { name: /Accept/u })).toHaveCount(0);
  } finally {
    await replayContext.close();
  }
});
