import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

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

// Per-round Judge assignment is managed only from Pairings.
async function openPairingsRound(page: Page, round: number) {
  await page.goto(
    `/pairings?tournamentId=${encodeURIComponent(state.tournament.id)}`
  );
  const roundButton = page
    .getByRole("navigation", { name: "Tournament rounds" })
    .getByRole("button", { name: new RegExp(`^Round ${round}\\b`) });
  const roundHeading = page.getByRole("heading", { name: `Round ${round}`, level: 2 });
  // The dev server can finish hydrating (or perform a one-time full reload
  // after compiling a new route) after the first click; retry until the
  // selected round is actually rendered.
  await expect(async () => {
    await roundButton.click();
    await expect(roundHeading).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

function slot(page: Page, position: "Presiding" | "Scoring", round: number) {
  return page.getByRole("group", {
    name: `${position} Judge assignment controls for Round ${round}`,
  });
}

async function openJudges(page: Page) {
  await page.goto(`/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`);
}

test("Pairings shows existing Judge assignments beside each matchup", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await openPairingsRound(page, 1);
    // Fixture Judges are literally named "Presiding Judge" and "Scoring Judge",
    // so assertions are scoped to the assignment list items, not slot headings.
    const presidingAssignment = slot(page, "Presiding", 1)
      .getByRole("listitem")
      .filter({ hasText: state.users.judgeA.name });
    await expect(presidingAssignment).toHaveCount(1);
    await expect(presidingAssignment).toContainText("Assigned");
    await expect(
      slot(page, "Scoring", 1)
        .getByRole("listitem")
        .filter({ hasText: state.users.judgeB.name })
    ).toHaveCount(1);
    for (const viewport of [
      { name: "desktop", width: 1440, height: 1000 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth
        )
      ).toBe(false);
      await page.screenshot({
        path: `/tmp/trialtab-pairings-judge-assignments-${viewport.name}.png`,
        fullPage: true,
      });
    }
  } finally {
    await context.close();
  }
});

test("each pairing is one compact row with an editable courtroom, on desktop and mobile", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openPairingsRound(page, 1);
    const row = page.locator("[data-pairing-row]").first();
    await expect(row).toBeVisible();
    await expect(page.getByRole("heading", { name: "Judge assignments" })).toHaveCount(0);

    // Courtroom | P Team | D Team | Presiding | Scoring | Actions share one line, left to right.
    const editButton = row.getByRole("button", { name: /^Edit courtroom for Round 1,/u });
    const cells = [
      row.getByText("Courtroom 1", { exact: true }),
      row.getByText(/^Team \d+/u).first(),
      row.getByText(/^Team \d+/u).nth(1),
      slot(page, "Presiding", 1),
      slot(page, "Scoring", 1),
      row.getByRole("button", { name: "Delete" }),
    ];
    const boxes = await Promise.all(cells.map(async (cell) => (await cell.boundingBox())!));
    const rowBox = (await row.boundingBox())!;
    for (const box of boxes) expect(box.y - rowBox.y).toBeLessThan(24);
    for (let index = 1; index < boxes.length; index += 1) {
      expect(boxes[index].x).toBeGreaterThan(boxes[index - 1].x);
    }
    expect(rowBox.height).toBeLessThan(120);
    await page.screenshot({ path: "test-results/pairings-row-desktop.png" });

    // Edit the courtroom in place, then restore it.
    await editButton.click();
    const input = row.getByRole("textbox", { name: /^Courtroom for Round 1,/u });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Courtroom 1");
    await input.fill("  Courtroom   1A ");
    await row.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Courtroom set to Courtroom 1A.")).toBeVisible();
    await expect(row.getByText("Courtroom 1A", { exact: true })).toBeVisible();
    await expect(editButton).toBeFocused();
    await page.reload();
    await openPairingsRound(page, 1);
    await expect(page.locator("[data-pairing-row]").first().getByText("Courtroom 1A", { exact: true })).toBeVisible();

    // Clearing shows TBD; Escape cancels without saving.
    await editButton.click();
    await input.fill("");
    await input.press("Enter");
    await expect(row.getByText("TBD", { exact: true })).toBeVisible();
    await editButton.click();
    await input.fill("Not saved");
    await input.press("Escape");
    await expect(editButton).toBeFocused();
    await expect(row.getByText("TBD", { exact: true })).toBeVisible();
    await editButton.click();
    await input.fill("Courtroom 1");
    await row.getByRole("button", { name: "Save", exact: true }).click();
    await expect(row.getByText("Courtroom 1", { exact: true })).toBeVisible();

    // The add form offers a Courtroom field.
    await page.getByRole("button", { name: "Add pairing" }).click();
    await expect(page.locator("#create-pairing-form").getByRole("textbox", { name: "Courtroom" })).toBeVisible();
    await page.getByRole("button", { name: "Close form" }).click();

    // Mobile: a deliberate stack with visible labels and no horizontal overflow.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(row.getByText("P Team", { exact: true })).toBeVisible();
    await expect(row.getByText("Courtroom", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    await page.screenshot({ path: "test-results/pairings-row-mobile.png", fullPage: true });
  } finally {
    await context.close();
  }
});

test("a courtroom already used in the round is refused before anything is saved", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    // Show a second (display-only) Round 1 pairing in Courtroom 9; nothing is written for it.
    await page.route("**/api/pairings?tournamentId=*", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const pairings = (await response.json()) as Array<Record<string, unknown>>;
      const first = pairings.find((item) => item.roundNumber === 1)!;
      await route.fulfill({
        response,
        json: [...pairings, { ...first, id: "display-only-pairing", room: "Courtroom 9" }],
      });
    });
    let patches = 0;
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().includes("/api/pairings")) patches += 1;
    });
    await openPairingsRound(page, 1);
    const row = page.locator("[data-pairing-row]").first();
    await row.getByRole("button", { name: /^Edit courtroom for Round 1,/u }).click();
    const input = row.getByRole("textbox", { name: /^Courtroom for Round 1,/u });
    await input.fill(" courtroom  9 ");
    await row.getByRole("button", { name: "Save", exact: true }).click();
    await expect(row.getByRole("alert")).toContainText("Courtroom 9 is already used by");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    expect(patches).toBe(0);
    await input.press("Escape");
    await expect(row.getByText("Courtroom 1", { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

// Seeded rounds: 1 is fully assigned, 3 has no pairings, 4 has a Presiding
// Judge but no Scoring Judge (its PNG shows TBD for Scoring).
async function selectRound(page: Page, round: number) {
  await page
    .getByRole("navigation", { name: "Tournament rounds" })
    .getByRole("button", { name: new RegExp(`^Round ${round}\\b`) })
    .click();
  await expect(page.getByRole("heading", { name: `Round ${round}`, level: 2 })).toBeVisible();
}

async function exportedRound(page: Page, round: number) {
  const exportButton = page.getByRole("button", { name: "Export Image", exact: true });
  await expect(exportButton).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`-round-${round}-pairings\\.png$`, "u"));
  const path = `/tmp/trialtab-pairings-round-${round}-export.png`;
  await download.saveAs(path);
  const png = readFileSync(path);
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  // Same 2x canvas as the Standings/Courtroom exports: 1600 CSS px wide.
  expect(png.readUInt32BE(16)).toBe(3200);
  await expect(page.getByText(`Exported Round ${round} pairings image.`)).toBeVisible();
}

test("Pairings keeps Export Image on every round and exports only rounds with pairings", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await openPairingsRound(page, 1);
    const exportButton = page.getByRole("button", { name: "Export Image", exact: true });

    // Populated, fully assigned round.
    await exportedRound(page, 1);

    // Zero pairings: the button stays visible, disabled.
    await selectRound(page, 3);
    await expect(page.getByRole("heading", { name: "No Round 3 pairings yet" })).toBeVisible();
    await expect(exportButton).toBeVisible();
    await expect(exportButton).toBeDisabled();

    // Incomplete assignments (no Scoring Judge) still export; the round switch
    // exports the newly selected round and keeps the tournament.
    await selectRound(page, 4);
    await exportedRound(page, 4);
    await expect(page.getByRole("heading", { name: "Round 4", level: 2 })).toBeVisible();
    expect(new URL(page.url()).searchParams.get("tournamentId")).toBe(state.tournament.id);

    // Right of the round heading on desktop and mobile, without overflow.
    for (const viewport of [
      { name: "desktop", width: 1440, height: 1000 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      for (const round of [3, 4]) {
        await selectRound(page, round);
        await expect(exportButton).toBeVisible();
        const heading = page.getByRole("heading", { name: `Round ${round}`, level: 2 });
        const [buttonBox, headingBox] = await Promise.all([
          exportButton.boundingBox(),
          heading.boundingBox(),
        ]);
        expect(buttonBox && headingBox).toBeTruthy();
        expect(buttonBox!.x).toBeGreaterThan(headingBox!.x + headingBox!.width);
        expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(viewport.width);
        expect(buttonBox!.x + buttonBox!.width).toBeGreaterThan(viewport.width * 0.75);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        ).toBe(true);
        await page.screenshot({
          path: `/tmp/trialtab-pairings-export-round-${round}-${viewport.name}.png`,
        });
      }
    }
  } finally {
    await context.close();
  }
});

test("Judges cannot reach Pairings assignment controls", async ({ browser }) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await page.goto(
      `/pairings?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    await expect(
      page.getByRole("heading", { name: "Admin access required" })
    ).toBeVisible();
    await expect(page.getByRole("group", { name: /assignment controls/ })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("ADMIN assigns a vacant position in Pairings and the Judge Portal reflects it", async ({
  browser,
}) => {
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  const judgeContext = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const adminPage = await adminContext.newPage();
    // A short viewport, so the compact Pairings page still scrolls well past the top.
    await adminPage.setViewportSize({ width: 1280, height: 320 });
    await openPairingsRound(adminPage, 2);
    const presidingSlot = slot(adminPage, "Presiding", 2);
    const presiding = presidingSlot.getByRole("combobox", {
      name: /Presiding Judge for Round 2/,
    });
    await presiding.selectOption({ label: state.users.judgeA.name });
    await adminPage.evaluate(() => window.scrollTo(0, 400));
    const scrollBeforeAssignment = await adminPage.evaluate(() => window.scrollY);
    await presidingSlot
      .getByRole("button", { name: "Assign", exact: true })
      .evaluate((button) => (button as HTMLButtonElement).click());
    await expect(
      adminPage.getByText("Presiding Judge assigned.", { exact: true })
    ).toBeVisible();
    expect(scrollBeforeAssignment).toBeGreaterThan(300);
    expect(await adminPage.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    await expect(
      presidingSlot.getByRole("listitem").filter({ hasText: state.users.judgeA.name })
    ).toHaveCount(1);

    const judgePage = await judgeContext.newPage();
    await judgePage.goto("/judge");
    const tournament = judgePage.locator("#judge-tournament");
    if (await tournament.count()) {
      await tournament.selectOption(state.tournament.id);
    }
    await expect(judgePage.getByRole("button", { name: /Round 2/ })).toBeVisible();

    // Compiling the Judge Portal can trigger a dev-server reload of other tabs.
    await openPairingsRound(adminPage, 2);
    await presidingSlot.getByRole("button", { name: "Remove", exact: true }).click();
    const dialog = adminPage.getByRole("dialog", {
      name: "Remove this assignment?",
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Remove assignment" }).click();
    await expect(
      adminPage.getByText(/assignment was removed/, { exact: false })
    ).toBeVisible();
    await expect(presidingSlot).toBeFocused();
    await expect(presiding).toBeVisible();
  } finally {
    await judgeContext.close();
    await adminContext.close();
  }
});

test("assignment conflicts surface beside the pairing without losing context", async ({
  browser,
}) => {
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await openPairingsRound(page, 2);
    const select = slot(page, "Scoring", 2).getByRole("combobox", {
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

    await slot(page, "Scoring", 2)
      .getByRole("button", { name: "Assign", exact: true })
      .click();

    await expect(
      slot(page, "Scoring", 2).getByText(/conflicts with another assignment/)
    ).toBeVisible();
    await expect(select).toHaveValue("");
    await page.screenshot({
      path: "/tmp/trialtab-pairings-assignment-conflict-desktop.png",
      fullPage: true,
    });
  } finally {
    await adminContext.close();
  }
});

test("ADMIN restores access in Judges and explicitly reactivates the Draft in Pairings", async ({
  browser,
}) => {
  // Spans Judges, Pairings, the Judge Portal, and Ballot Review in one flow.
  test.setTimeout(180_000);
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  const judgeContext = await authenticatedContext(browser, state.users.judgeD.token);
  try {
    const pairingsPage = await adminContext.newPage();
    const judgesPage = await adminContext.newPage();
    await openPairingsRound(pairingsPage, 2);
    const presidingSlot = slot(pairingsPage, "Presiding", 2);
    await presidingSlot
      .getByRole("combobox", { name: /Presiding Judge for Round 2/ })
      .selectOption({ label: state.users.judgeD.name });
    await presidingSlot.getByRole("button", { name: "Assign", exact: true }).click();
    await expect(
      pairingsPage.getByText("Presiding Judge assigned.", { exact: true })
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

    await openJudges(judgesPage);
    const judgeRow = () =>
      judgesPage
        .getByRole("heading", { name: state.users.judgeD.name, level: 3 })
        .locator("xpath=ancestor::article");
    await judgeRow().getByRole("button", { name: "Revoke access" }).click();
    await judgesPage
      .getByRole("dialog", { name: "Revoke Judge access?" })
      .getByRole("button", { name: "Confirm revocation" })
      .click();
    await expect(
      judgesPage.getByText(/tournament access was revoked/, { exact: false })
    ).toBeVisible();
    await expect(judgeRow().getByText("Ballot review needed")).toBeVisible();

    await openPairingsRound(pairingsPage, 2);
    const revokedSlotAssignment = presidingSlot
      .getByRole("listitem")
      .filter({ hasText: state.users.judgeD.name });
    await expect(revokedSlotAssignment).toContainText(
      "Draft saved · not counted · manual review required"
    );
    await expect(
      revokedSlotAssignment.getByRole("link", { name: "Open Ballot Review" })
    ).toBeVisible();
    await pairingsPage.screenshot({
      path: "/tmp/trialtab-pairings-revoked-draft-desktop.png",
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
    await judgesPage
      .getByRole("dialog", { name: "Restore Judge access?" })
      .getByRole("button", { name: "Restore access" })
      .click();
    await expect(
      judgesPage.getByText(/tournament access was restored/, { exact: false })
    ).toBeVisible();
    const restored = await judgePage.evaluate(async (tournamentId) => {
      const response = await fetch(
        `/api/judge/pairings?tournamentId=${encodeURIComponent(tournamentId)}`,
        { cache: "no-store", credentials: "same-origin" }
      );
      return { status: response.status, pairings: await response.json() };
    }, state.tournament.id);
    expect(restored).toEqual({ status: 200, pairings: [] });

    await openPairingsRound(pairingsPage, 2);
    const preservedAssignment = presidingSlot
      .getByRole("listitem")
      .filter({ hasText: state.users.judgeD.name });
    await expect(preservedAssignment).toContainText("explicit reactivation required");
    await preservedAssignment
      .getByRole("button", { name: "Reactivate assignment" })
      .click();
    const reactivation = pairingsPage.getByRole("dialog", {
      name: "Reactivate this assignment?",
    });
    await expect(reactivation).toBeVisible();
    await reactivation.getByRole("button", { name: "Reactivate assignment" }).click();
    await expect(
      pairingsPage.getByText(/assignment was reactivated/, { exact: false })
    ).toBeVisible();
    await pairingsPage.setViewportSize({ width: 390, height: 844 });
    await pairingsPage.screenshot({
      path: "/tmp/trialtab-pairings-reactivated-mobile.png",
      fullPage: true,
    });
    await pairingsPage.setViewportSize({ width: 1440, height: 1000 });

    // Refresh reopens the Ballot that was open (its pairingId is in the URL).
    await judgePage.reload();
    await expect(judgePage.getByRole("heading", { name: "Round 2 Ballot" })).toBeVisible({ timeout: 15000 });
    await expect(judgePage.locator('input[type="number"]').first()).toHaveValue("8");
    await expect(
      judgePage.getByLabel("Prosecution Opening Statement comments")
    ).toHaveValue("Draft survives access restoration");
    await judgePage.getByRole("button", { name: "Review & Submit" }).click();
    await judgePage
      .getByRole("dialog", { name: "Submit this Ballot?" })
      .getByRole("button", { name: "Submit Ballot" })
      .click();
    await expect(
      judgePage.getByText("Ballot Submitted Successfully")
    ).toBeVisible();

    await openPairingsRound(pairingsPage, 2);
    await expect(
      presidingSlot.getByText("Submitted · counted", { exact: true }).first()
    ).toBeVisible();

    await openJudges(judgesPage);
    await judgeRow().getByRole("button", { name: "Revoke access" }).click();
    await judgesPage
      .getByRole("dialog", { name: "Revoke Judge access?" })
      .getByRole("button", { name: "Confirm revocation" })
      .click();
    await expect(
      judgesPage.getByText(/tournament access was revoked/, { exact: false })
    ).toBeVisible();
    await expect(judgesPage.getByText("0 need attention", { exact: false })).toBeVisible();
    await judgesPage.getByRole("combobox", { name: "Status" }).selectOption("ATTENTION");
    await expect(
      judgesPage.getByRole("heading", { name: state.users.judgeD.name, level: 3 })
    ).toHaveCount(0);
    await judgesPage.getByRole("combobox", { name: "Status" }).selectOption("ALL");

    await openPairingsRound(pairingsPage, 2);
    await expect(
      presidingSlot.getByText("Submitted · counted", { exact: true }).first()
    ).toBeVisible();
    await expect(
      presidingSlot.getByRole("link", { name: "Open Ballot Review" })
    ).toHaveCount(0);

    await judgeRow().getByRole("button", { name: "Restore access" }).click();
    await judgesPage
      .getByRole("dialog", { name: "Restore Judge access?" })
      .getByRole("button", { name: "Restore access" })
      .click();
    await expect(
      judgeRow().getByText(/tournament access was restored/, { exact: false })
    ).toBeVisible();
    await expect(judgeRow().getByRole("button", { name: "Revoke access" })).toBeVisible();

    await judgesPage.goto(
      `/ballot-review?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    await expect(judgesPage.getByRole("combobox", { name: "Tournament" })).toHaveValue(
      state.tournament.id
    );
    const ballotCard = judgesPage
      .getByText(`Judge: ${state.users.judgeD.name}`, { exact: true })
      .locator("xpath=ancestor::div[@data-ballot-id][1]");
    judgesPage.once("dialog", (dialog) =>
      dialog.accept("Reopen for lifecycle classification test")
    );
    await ballotCard.getByRole("button", { name: "Reopen for Judge" }).click();
    await expect(ballotCard.getByRole("status")).toHaveText(
      "Ballot reopened for its assigned Judge. It is not counted until resubmitted."
    );

    await openJudges(judgesPage);
    await judgeRow().getByRole("button", { name: "Revoke access" }).click();
    await judgesPage
      .getByRole("dialog", { name: "Revoke Judge access?" })
      .getByRole("button", { name: "Confirm revocation" })
      .click();
    await expect(judgesPage.getByText("1 need attention", { exact: false })).toBeVisible();

    await openPairingsRound(pairingsPage, 2);
    await expect(
      presidingSlot.getByText("Reopened · not counted · manual review required", {
        exact: true,
      })
    ).toBeVisible();
    const reviewLink = presidingSlot.getByRole("link", { name: "Open Ballot Review" });
    await expect(reviewLink).toHaveAttribute(
      "href",
      `/ballot-review?tournamentId=${state.tournament.id}`
    );
    await pairingsPage.setViewportSize({ width: 390, height: 844 });
    await pairingsPage.screenshot({
      path: "/tmp/trialtab-pairings-reopened-review-mobile.png",
      fullPage: true,
    });
    await reviewLink.click();
    await expect(pairingsPage).toHaveURL(
      new RegExp(`/ballot-review\\?tournamentId=${state.tournament.id}`)
    );
    await expect(
      pairingsPage.getByRole("combobox", { name: "Tournament" })
    ).toHaveValue(state.tournament.id);
  } finally {
    await judgeContext.close();
    await adminContext.close();
  }
});
