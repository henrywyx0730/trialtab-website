import { readFileSync } from "node:fs";

import { expect, test, type Browser } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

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

for (const viewport of [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
] as const) {
  test(`ADMIN Judge directory presents authoritative states on ${viewport.name}`, async ({
    browser,
  }) => {
    const context = await authenticatedContext(browser, state.users.admin.token);
    const page = await context.newPage();
    await page.setViewportSize(viewport);
    try {
      await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);

      await expect(page.getByRole("heading", { name: "Judges", exact: true })).toBeVisible();
      const tournamentSelect = page.getByRole("combobox", {
        name: "Tournament",
        exact: true,
      });
      await expect(tournamentSelect).toHaveValue(state.tournament.id);
      await expect(
        tournamentSelect.locator("option:checked")
      ).toHaveText(state.tournament.name);
      await expect(
        page.getByRole("heading", { name: state.users.judgeA.name, level: 3 })
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: state.users.judgeB.name, level: 3 })
      ).toBeVisible();
      await expect(page.getByText("judge-a@example.test", { exact: true })).toBeVisible();
      await expect(page.getByText("judge-b@example.test", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Pending Judge" })).toBeVisible();
      await expect(page.getByText("pending-judge@example.test", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Legacy Judge" })).toBeVisible();
      await expect(page.getByText("legacy-contact@example.test", { exact: true })).toBeVisible();
      await expect(page.getByText("Presiding", { exact: false }).first()).toBeVisible();
      await expect(page.getByText("Scoring", { exact: false }).first()).toBeVisible();
      await expect(page.getByText("Foreign Judge")).toHaveCount(0);

      const inviteButton = page.getByRole("button", { name: "Invite Judge" });
      await inviteButton.click();
      await expect(page.getByLabel("Judge name")).toBeFocused();
      await expect(
        page.getByText(/verify the invitation email address/i).first()
      ).toBeVisible();
      await page.getByRole("button", { name: "Close invitation form" }).click();
      await expect(page.getByLabel("Judge name")).toHaveCount(0);

      const revokeAccess = page
        .getByRole("heading", { name: state.users.judgeA.name })
        .locator("xpath=ancestor::article")
        .getByRole("button", { name: "Revoke access" });
      await revokeAccess.click();
      const dialog = page.getByRole("dialog", { name: "Revoke Judge access?" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.screenshot({
        path: `/tmp/trialtab-admin-judges-confirmation-${viewport.name}.png`,
        fullPage: true,
      });
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await expect(revokeAccess).toBeFocused();

      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth
        )
      ).toBe(false);
      await page.screenshot({
        path: `/tmp/trialtab-admin-judges-${viewport.name}.png`,
        fullPage: true,
      });
    } finally {
      await context.close();
    }
  });
}

test("Judge directory rejects wrong-role and foreign-tournament access", async ({
  browser,
}) => {
  const judgeContext = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await judgeContext.newPage();
    await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();
    await expect(page.getByText("judge-a@example.test")).toHaveCount(0);
  } finally {
    await judgeContext.close();
  }

  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await page.goto("/");
    const result = await page.evaluate(async (tournamentId) => {
      const response = await fetch(
        `/api/judges?tournamentId=${encodeURIComponent(tournamentId)}`,
        { cache: "no-store", credentials: "same-origin" }
      );
      return { status: response.status, body: await response.json() };
    }, state.foreign.tournament.id);
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "FORBIDDEN" });
  } finally {
    await adminContext.close();
  }
});

test("ADMIN assigns a vacant position and the Judge Portal reflects it", async ({
  browser,
}) => {
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  const judgeContext = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const adminPage = await adminContext.newPage();
    await adminPage.setViewportSize({ width: 1280, height: 500 });
    await adminPage.goto(
      `/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    await adminPage.getByRole("combobox", { name: "Round" }).selectOption("2");
    const presiding = adminPage.getByRole("combobox", {
      name: /Presiding Judge for Round 2/,
    });
    await presiding.selectOption({ label: state.users.judgeA.name });
    await adminPage.evaluate(() => window.scrollTo(0, 400));
    const scrollBeforeAssignment = await adminPage.evaluate(() => window.scrollY);
    const assignButton = presiding
      .locator("xpath=ancestor::div[contains(@class,'flex')]")
      .getByRole("button", { name: "Assign", exact: true });
    await assignButton.evaluate((button) => (button as HTMLButtonElement).click());
    await expect(
      adminPage.getByText("Presiding Judge assigned.", { exact: true })
    ).toBeVisible();
    expect(scrollBeforeAssignment).toBeGreaterThan(300);
    expect(await adminPage.evaluate(() => window.scrollY)).toBeGreaterThan(300);

    const judgePage = await judgeContext.newPage();
    await judgePage.goto("/judge");
    const tournament = judgePage.locator("#judge-tournament");
    if (await tournament.count()) {
      await tournament.selectOption(state.tournament.id);
    }
    await expect(judgePage.getByRole("button", { name: /Round 2/ })).toBeVisible();

    await adminPage.getByRole("combobox", { name: "Round" }).selectOption("2");
    const pairing = adminPage
      .getByRole("heading", { name: /Team 202.*Team 101/ })
      .locator("xpath=ancestor::article");
    await pairing.getByRole("button", { name: "Remove", exact: true }).click();
    const dialog = adminPage.getByRole("dialog", {
      name: "Remove this assignment?",
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Remove assignment" }).click();
    await expect(
      adminPage.getByText(/assignment was removed/, { exact: false })
    ).toBeVisible();
    await expect(
      adminPage.getByRole("group", {
        name: "Presiding Judge assignment controls for Round 2",
      })
    ).toBeFocused();
  } finally {
    await judgeContext.close();
    await adminContext.close();
  }
});

test("assignment conflicts surface nearby without losing the current context", async ({
  browser,
}) => {
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await page.goto(
      `/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    await page.getByRole("combobox", { name: "Round" }).selectOption("2");
    const select = page.getByRole("combobox", {
      name: /Scoring Judge for Round 2/,
    });
    await select.selectOption({ label: state.users.judgeD.name });
    let conflictReturned = false;
    await page.route("**/api/judges?**", async (route) => {
      const response = await route.fetch();
      const judges = (await response.json()) as Array<{
        id: string;
        assignments: Array<Record<string, unknown>>;
      }>;
      if (conflictReturned) {
        const judge = judges.find((item) => item.id === state.fixtureIds.judges[6]);
        judge?.assignments.push({
          id: `${state.fixtureId}-simulated-conflict`,
          pairingId: `${state.fixtureId}-simulated-other-round-2-pairing`,
          roundNumber: 2,
          room: "Courtroom 2",
          position: "SCORING",
          status: "assigned",
          ballotStatus: null,
          ballotSubmitted: null,
        });
      }
      await route.fulfill({ response, json: judges });
    });
    await page.route("**/api/judge-assignments", async (route) => {
      if (route.request().method() === "POST") {
        conflictReturned = true;
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: "ASSIGNMENT_CONFLICT" }),
        });
        return;
      }
      await route.continue();
    });

    await select
      .locator("xpath=ancestor::div[contains(@class,'flex')]")
      .getByRole("button", { name: "Assign", exact: true })
      .click();

    const conflictText = /conflicts with another assignment/;
    await expect(page.getByText(conflictText)).toBeVisible();
    await expect(select).toHaveValue("");
    await page.screenshot({
      path: "/tmp/trialtab-admin-judges-assignment-conflict-desktop.png",
      fullPage: true,
    });
  } finally {
    await adminContext.close();
  }
});

test("ADMIN restores and explicitly reactivates a revoked Judge Draft", async ({
  browser,
}) => {
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  const judgeContext = await authenticatedContext(browser, state.users.judgeD.token);
  try {
    const adminPage = await adminContext.newPage();
    await adminPage.goto(
      `/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    const roundSelect = adminPage.getByRole("combobox", {
      name: "Round",
      exact: true,
    });
    await roundSelect.selectOption("2");
    const presidingSlot = adminPage.getByRole("group", {
      name: "Presiding Judge assignment controls for Round 2",
    });
    const presiding = presidingSlot.getByRole("combobox", {
      name: /Presiding Judge for Round 2/,
    });
    await presiding.selectOption({ label: state.users.judgeD.name });
    await presiding
      .locator("xpath=ancestor::div[contains(@class,'flex')]")
      .getByRole("button", { name: "Assign", exact: true })
      .click();
    await expect(
      adminPage.getByText("Presiding Judge assigned.", { exact: true })
    ).toBeVisible();

    const judgePage = await judgeContext.newPage();
    await judgePage.goto("/judge");
    await judgePage.getByRole("button", { name: /Round 2/ }).click();
    const scoreInputs = judgePage.locator('input[type="number"]');
    await expect(scoreInputs).toHaveCount(20);
    for (let index = 0; index < 20; index += 1) {
      await scoreInputs.nth(index).fill("8");
    }
    await judgePage
      .getByLabel("Prosecution Opening Statement comments")
      .fill("Draft survives access restoration");
    await judgePage.getByRole("button", { name: "Save Draft" }).click();
    await expect(judgePage.getByText("Draft saved.")).toBeVisible();

    const judgeRow = () =>
      adminPage
        .getByRole("heading", { name: state.users.judgeD.name, level: 3 })
        .locator("xpath=ancestor::article");
    await judgeRow().getByRole("button", { name: "Revoke access" }).click();
    await adminPage
      .getByRole("dialog", { name: "Revoke Judge access?" })
      .getByRole("button", { name: "Confirm revocation" })
      .click();
    await expect(
      adminPage.getByText(/tournament access was revoked/, { exact: false })
    ).toBeVisible();
    await roundSelect.selectOption("2");
    const revokedDirectoryAssignment = judgeRow()
      .getByRole("listitem")
      .filter({ hasText: "Round 2" })
      .filter({ hasText: "Presiding" });
    await expect(
      revokedDirectoryAssignment
    ).toContainText("Draft saved · not counted · manual review required");
    const revokedSlotAssignment = presidingSlot
      .getByRole("listitem")
      .filter({ hasText: state.users.judgeD.name });
    await expect(
      revokedSlotAssignment.getByRole("link", { name: "Open Ballot Review" })
    ).toBeVisible();
    await adminPage.screenshot({
      path: "/tmp/trialtab-admin-judges-revoked-draft-desktop.png",
      fullPage: true,
    });

    const revokedStatus = await judgePage.evaluate(async (tournamentId) => {
      const response = await fetch(
        `/api/judge/pairings?tournamentId=${encodeURIComponent(tournamentId)}`,
        { cache: "no-store", credentials: "same-origin" }
      );
      return response.status;
    }, state.tournament.id);
    expect(revokedStatus).toBe(403);

    await judgeRow().getByRole("button", { name: "Restore access" }).click();
    await adminPage
      .getByRole("dialog", { name: "Restore Judge access?" })
      .getByRole("button", { name: "Restore access" })
      .click();
    await expect(
      adminPage.getByText(/tournament access was restored/, { exact: false })
    ).toBeVisible();
    const restored = await judgePage.evaluate(async (tournamentId) => {
      const response = await fetch(
        `/api/judge/pairings?tournamentId=${encodeURIComponent(tournamentId)}`,
        { cache: "no-store", credentials: "same-origin" }
      );
      return { status: response.status, pairings: await response.json() };
    }, state.tournament.id);
    expect(restored).toEqual({ status: 200, pairings: [] });

    await roundSelect.selectOption("2");
    const preservedAssignment = presidingSlot
      .getByRole("listitem")
      .filter({ hasText: state.users.judgeD.name });
    await expect(
      preservedAssignment
    ).toContainText("explicit reactivation required");
    const reactivateButton = preservedAssignment.getByRole("button", {
      name: "Reactivate assignment",
    });
    await reactivateButton.click();
    const reactivation = adminPage.getByRole("dialog", {
      name: "Reactivate this assignment?",
    });
    await expect(reactivation).toBeVisible();
    await adminPage.screenshot({
      path: "/tmp/trialtab-admin-judges-reactivation-dialog-desktop.png",
      fullPage: true,
    });
    await reactivation
      .getByRole("button", { name: "Reactivate assignment" })
      .click();
    await expect(
      adminPage.getByText(/assignment was reactivated/, { exact: false })
    ).toBeVisible();
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await adminPage.screenshot({
      path: "/tmp/trialtab-admin-judges-reactivated-mobile.png",
      fullPage: true,
    });

    await judgePage.reload();
    await judgePage.getByRole("button", { name: /Round 2/ }).click();
    await expect(judgePage.locator('input[type="number"]').first()).toHaveValue(
      "8"
    );
    await expect(
      judgePage.getByLabel("Prosecution Opening Statement comments")
    ).toHaveValue("Draft survives access restoration");
    await judgePage.getByRole("button", { name: "Review & Submit" }).click();
    await judgePage
      .getByRole("dialog", { name: "Submit this Ballot?" })
      .getByRole("button", { name: "Submit Ballot" })
      .click();
    await expect(
      judgePage.getByText("Ballot submitted. It is now locked.")
    ).toBeVisible();

    await adminPage.setViewportSize({ width: 1440, height: 1000 });
    await adminPage.reload();
    await roundSelect.selectOption("2");
    await expect(
      presidingSlot.getByText("Submitted · counted", { exact: true }).first()
    ).toBeVisible();

    await judgeRow().getByRole("button", { name: "Revoke access" }).click();
    await adminPage
      .getByRole("dialog", { name: "Revoke Judge access?" })
      .getByRole("button", { name: "Confirm revocation" })
      .click();
    await expect(
      presidingSlot.getByText("Submitted · counted", { exact: true }).first()
    ).toBeVisible();
    await expect(
      presidingSlot.getByRole("link", { name: "Open Ballot Review" })
    ).toHaveCount(0);
    await expect(adminPage.getByText("0 need attention", { exact: false })).toBeVisible();
    await adminPage.getByRole("combobox", { name: "Status" }).selectOption("ATTENTION");
    await expect(
      adminPage.getByRole("heading", { name: state.users.judgeD.name, level: 3 })
    ).toHaveCount(0);
    await adminPage.getByRole("combobox", { name: "Status" }).selectOption("ALL");
    await adminPage.screenshot({
      path: "/tmp/trialtab-admin-judges-submitted-counted-desktop.png",
      fullPage: true,
    });

    await judgeRow().getByRole("button", { name: "Restore access" }).click();
    await adminPage
      .getByRole("dialog", { name: "Restore Judge access?" })
      .getByRole("button", { name: "Restore access" })
      .click();
    await expect(
      judgeRow().getByText(/tournament access was restored/, { exact: false })
    ).toBeVisible();
    await expect(
      judgeRow().getByRole("button", { name: "Revoke access" })
    ).toBeVisible();

    await adminPage.goto(
      `/ballot-review?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    await expect(adminPage.getByRole("combobox", { name: "Tournament" })).toHaveValue(
      state.tournament.id
    );
    const ballotCard = adminPage
      .getByText(`Judge: ${state.users.judgeD.name}`, { exact: true })
      .locator("xpath=ancestor::div[@data-ballot-id][1]");
    adminPage.once("dialog", (dialog) =>
      dialog.accept("Reopen for lifecycle classification test")
    );
    await ballotCard.getByRole("button", { name: "Reopen for Judge" }).click();
    await expect(
      ballotCard.getByRole("status")
    ).toHaveText(
      "Ballot reopened for its assigned Judge. It is not counted until resubmitted."
    );

    await adminPage.goto(
      `/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    await adminPage.getByRole("combobox", { name: "Round" }).selectOption("2");
    await judgeRow().getByRole("button", { name: "Revoke access" }).click();
    await adminPage
      .getByRole("dialog", { name: "Revoke Judge access?" })
      .getByRole("button", { name: "Confirm revocation" })
      .click();
    const reopenedSlot = adminPage.getByRole("group", {
      name: "Presiding Judge assignment controls for Round 2",
    });
    await expect(
      reopenedSlot.getByText(
        "Reopened · not counted · manual review required",
        { exact: true }
      )
    ).toBeVisible();
    const reviewLink = reopenedSlot.getByRole("link", {
      name: "Open Ballot Review",
    });
    await expect(reviewLink).toHaveAttribute(
      "href",
      `/ballot-review?tournamentId=${state.tournament.id}`
    );
    await expect(adminPage.getByText("1 need attention", { exact: false })).toBeVisible();
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await adminPage.screenshot({
      path: "/tmp/trialtab-admin-judges-reopened-review-mobile.png",
      fullPage: true,
    });
    await reviewLink.click();
    await expect(adminPage).toHaveURL(
      new RegExp(`/ballot-review\\?tournamentId=${state.tournament.id}`)
    );
    await expect(adminPage.getByRole("combobox", { name: "Tournament" })).toHaveValue(
      state.tournament.id
    );
  } finally {
    await judgeContext.close();
    await adminContext.close();
  }
});

test("operations navigation signs out directly without an Account detour", async ({
  browser,
}) => {
  const context = await authenticatedContext(
    browser,
    state.users.admin.signOutToken
  );
  try {
    const page = await context.newPage();
    await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    await page.evaluate(() => {
      window.localStorage.setItem("activeTournamentId", "private-tournament");
      window.localStorage.setItem("activeTournamentName", "Private Tournament");
    });
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => ({
        id: window.localStorage.getItem("activeTournamentId"),
        name: window.localStorage.getItem("activeTournamentName"),
      }))
    ).toEqual({ id: null, name: null });
  } finally {
    await context.close();
  }
});
