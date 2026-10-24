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

test("ADMIN paper-ballot workspace records one complete tied 4v4 ballot", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 1440,
    height: 1000,
  });
  try {
    const page = await context.newPage();
    await page.goto("/ballots");

    const tournamentSelect = page.getByRole("combobox", {
      name: "Selected tournament",
    });
    await expect(tournamentSelect).toBeVisible();
    await tournamentSelect.selectOption(state.tournament.id);
    await expect(page.getByRole("heading", { name: "Ballot Entry" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Choose a pairing to begin" })).toBeVisible();
    await expect(page.locator("input[data-score-key]")).toHaveCount(0);

    const pairingSelect = page.getByRole("combobox", {
      name: "Selected pairing",
    });
    await pairingSelect.selectOption(state.unassignedPairing.id);
    await expect(
      page.getByRole("heading", { name: "Team 202 · Defense Institute" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Team 101 · Prosecution Academy" })
    ).toBeVisible();

    const judgeName = page.getByLabel("Judge name on paper ballot");
    await judgeName.fill("Paper Judge");
    const scoreInputs = page.locator("input[data-score-key]");
    await expect(scoreInputs).toHaveCount(20);
    await expect(
      page.getByLabel("Prosecution Opening Statement score")
    ).toBeVisible();
    await expect(
      page.getByLabel(
        "Defense Crossing Attorney score for Prosecution Witness 1"
      )
    ).toBeVisible();

    const firstScore = scoreInputs.first();
    const secondScore = scoreInputs.nth(1);
    await firstScore.fill("8");
    await page
      .getByLabel("Prosecution Opening Statement comments")
      .fill("Clear paper-ballot opening feedback");
    await firstScore.press("Enter");
    await expect(secondScore).toBeFocused();

    page.once("dialog", async (dialog) => dialog.dismiss());
    await pairingSelect.selectOption(state.pairing.id);
    await expect(pairingSelect).toHaveValue(state.unassignedPairing.id);
    await expect(firstScore).toHaveValue("8");

    for (let index = 1; index < 20; index += 1) {
      await scoreInputs.nth(index).fill("8");
    }
    await expect(page.getByText("20 of 20 scores entered")).toBeVisible();
    await expect(page.getByText("Tie · 0.5 ballot wins each")).toBeVisible();

    let ballotPosts = 0;
    await page.route("**/api/ballots", async (route) => {
      if (route.request().method() === "POST") {
        ballotPosts += 1;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      await route.continue();
    });
    const submit = page.getByRole("button", { name: "Submit paper ballot" });
    await submit.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(page.getByText(/Paper ballot submitted \(80–80/)).toBeVisible();
    expect(ballotPosts).toBe(1);

    const ballotResponse = await page.request.get(
      `/api/ballots?pairingId=${encodeURIComponent(state.unassignedPairing.id)}`
    );
    expect(ballotResponse.status()).toBe(200);
    const ballots = (await ballotResponse.json()) as Array<{
      id: string;
      provenance: string;
      lifecycleStatus: string;
      submitted: boolean;
      prosecutionTotal: number;
      defenseTotal: number;
      winnerTeamId: string | null;
      scores?: Array<{
        side: string;
        category: string;
        slot: number | null;
        comment: string | null;
      }>;
    }>;
    expect(
      ballots.some(
        (ballot) =>
          ballot.provenance === "ADMIN_PAPER" &&
          ballot.lifecycleStatus === "SUBMITTED" &&
          ballot.submitted &&
          ballot.prosecutionTotal === 80 &&
          ballot.defenseTotal === 80 &&
          ballot.winnerTeamId === null
      )
    ).toBe(true);
    const created = ballots.find(
      (ballot) =>
        ballot.provenance === "ADMIN_PAPER" &&
        ballot.prosecutionTotal === 80 &&
        ballot.defenseTotal === 80
    );
    expect(created).toBeDefined();
    const detailResponse = await page.request.get(
      `/api/ballots?id=${encodeURIComponent(created?.id ?? "")}`
    );
    expect(detailResponse.status()).toBe(200);
    const detail = (await detailResponse.json()) as {
      scores: Array<{
        side: string;
        category: string;
        slot: number | null;
        comment: string | null;
      }>;
    };
    expect(
      detail.scores.find(
        (score) =>
          score.side === "P" &&
          score.category === "opening" &&
          score.slot === null
      )?.comment
    ).toBe("Clear paper-ballot opening feedback");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);
    await testInfo.attach("admin-ballot-entry-desktop", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("ADMIN paper-ballot workspace keeps the mobile empty state closed", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 390,
    height: 844,
  });
  try {
    const page = await context.newPage();
    await page.goto("/ballots");
    await page
      .getByRole("combobox", { name: "Selected tournament" })
      .selectOption(state.emptyTournament.id);

    await expect(
      page.getByRole("heading", { name: "No pairings available" })
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage pairings" })).toHaveAttribute(
      "href",
      "/pairings"
    );
    await expect(page.locator("input[data-score-key]")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);
    await testInfo.attach("admin-ballot-entry-empty-mobile", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});

test("ADMIN paper-ballot workspace keeps 4v4 scoring sequential on mobile", async ({
  browser,
}, testInfo) => {
  const context = await authenticatedAdminContext(browser, {
    width: 390,
    height: 844,
  });
  try {
    const page = await context.newPage();
    await page.goto("/ballots");
    await page
      .getByRole("combobox", { name: "Selected tournament" })
      .selectOption(state.tournament.id);
    await page
      .getByRole("combobox", { name: "Selected pairing" })
      .selectOption(state.unassignedPairing.id);

    const scoreInputs = page.locator("input[data-score-key]");
    await expect(scoreInputs).toHaveCount(20);
    await expect(page.locator("textarea[data-score-comment-key]")).toHaveCount(
      20
    );
    await expect(
      page.getByRole("heading", { name: "Team 202 · Defense Institute" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Team 101 · Prosecution Academy" })
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      )
    ).toBe(false);
    await testInfo.attach("admin-ballot-entry-mobile", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  } finally {
    await context.close();
  }
});
