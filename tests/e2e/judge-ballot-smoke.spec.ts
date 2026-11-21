import { readFileSync } from "node:fs";

import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";

import { expectWheelLeavesScoreUnchanged } from "./support/score-wheel";
import type { BrowserTestState } from "./support/seed";

type ApiResult = Readonly<{ status: number; body: unknown }>;
type Standing = Readonly<{ teamId: string; rawWins: number }>;
type BallotRow = Readonly<{
  id: string;
  lifecycleStatus: string;
  submitted: boolean;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
  winnerTeamId: string | null;
}>;
type ScoreRow = Readonly<{
  side: string;
  category: string;
  slot: number | null;
  value: number;
  comment: string | null;
}>;
type JudgeBallotResponse = Readonly<{
  ballot: (BallotRow & { scores: ScoreRow[] }) | null;
  revisionNumber?: number;
}>;
type AdminBallotResponse = Readonly<{
  revisionHistory: ReadonlyArray<{
    revisionNumber: number;
    action: string;
  }>;
}>;
const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
if (state.database.backend !== process.env.TRIALTAB_DATABASE_BACKEND) {
  throw new Error("Browser tests must use the runner's selected database.");
}

let judgeABallotId = "";
let judgeBBallotId = "";

async function authenticatedContext(
  browser: Browser,
  token: string,
  options?: BrowserContextOptions
) {
  const context = await browser.newContext(options);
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

async function openAssignedBallot(page: Page) {
  await page.goto("/judge");
  await expect(page.getByRole("heading", { name: "Judge Portal" })).toBeVisible({
    timeout: 15000,
  });
  const tournamentSelector = page.locator("#judge-tournament");
  if (await tournamentSelector.count()) {
    await expect(tournamentSelector).toBeVisible();
    await tournamentSelector.selectOption(state.tournament.id);
  }
  const pairingButton = page.getByRole("button", { name: /Round 1/ });
  await expect(pairingButton).toBeVisible();
  await expect(page.getByRole("button", { name: /Round 2/ })).toHaveCount(0);
  await pairingButton.click();
  await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible();
}

async function fillScores(page: Page, firstScore: number) {
  const scoreInputs = page.locator('input[data-score-key]');
  await expect(scoreInputs).toHaveCount(20);
  for (let index = 0; index < 20; index += 1) {
    await scoreInputs.nth(index).fill(String(index === 0 ? firstScore : 8));
  }
}

async function holdNextBallotRequest(
  page: Page,
  matches: (request: Request) => boolean,
  respond?: (route: Route) => Promise<void>
) {
  let releaseRequest!: () => void;
  let markStarted!: () => void;
  let held = false;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  const handler = async (route: Route) => {
    if (held || !matches(route.request())) {
      await route.continue();
      return;
    }
    held = true;
    markStarted();
    await released;
    if (respond) await respond(route);
    else await route.continue();
  };
  await page.route("**/api/judge/ballots*", handler);
  return {
    started,
    release: releaseRequest,
    stop: () => page.unroute("**/api/judge/ballots*", handler),
  };
}

function fakeBallotResponse(
  request: Request,
  pairingId: string,
  lifecycleStatus: "DRAFT" | "SUBMITTED",
  revisionNumber: number
) {
  const body = request.postDataJSON() as {
    scores: ScoreRow[];
    awardNominations?: unknown[];
    generalComments?: string | null;
  };
  const prosecutionTotal = body.scores
    .filter((score) => score.side === "P")
    .reduce((total, score) => total + score.value, 0);
  const defenseTotal = body.scores
    .filter((score) => score.side === "D")
    .reduce((total, score) => total + score.value, 0);
  return {
    ballot: {
      id: `${state.fixtureId}-synthetic-race-ballot`,
      pairingId,
      judgeName: state.users.judgeA.name,
      prosecutionTotal:
        lifecycleStatus === "SUBMITTED" ? prosecutionTotal : null,
      defenseTotal: lifecycleStatus === "SUBMITTED" ? defenseTotal : null,
      winnerTeamId:
        lifecycleStatus !== "SUBMITTED" || prosecutionTotal === defenseTotal
          ? null
          : prosecutionTotal > defenseTotal
            ? state.teams.prosecution.id
            : state.teams.defense.id,
      margin:
        lifecycleStatus === "SUBMITTED"
          ? Math.abs(prosecutionTotal - defenseTotal)
          : null,
      generalComments: body.generalComments ?? null,
      provenance: "JUDGE_ONLINE",
      lifecycleStatus,
      submitted: lifecycleStatus === "SUBMITTED",
      scores: body.scores,
      awardNominations: body.awardNominations ?? [],
    },
    revisionNumber,
  };
}

async function submitVisibleBallot(page: Page) {
  await page.getByRole("button", { name: "Review & Submit" }).click();
  const dialog = page.getByRole("dialog", { name: "Submit this Ballot?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Submit Ballot" }).click();
  const confirmation = page.locator("[data-ballot-submitted]");
  await expect(confirmation).toHaveCount(1);
  await expect(confirmation).toContainText("Ballot Submitted Successfully");
  await expect(confirmation).toContainText("Your Ballot was saved and is now locked.");
  await expect(confirmation).toBeFocused();
  await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
  await expect(page.locator('input[data-score-key]:enabled')).toHaveCount(0);
}

async function browserMutation(
  page: Page,
  path: string,
  method: string,
  body: Record<string, unknown>
): Promise<ApiResult> {
  return page.evaluate(
    async ({ path, method, body }) => {
      const authentication = await fetch("/api/auth/me", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const context = (await authentication.json()) as {
        csrfToken?: string;
      };
      const response = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "x-numt-csrf": context.csrfToken ?? "",
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
    { path, method, body }
  );
}

async function browserGet(page: Page, path: string): Promise<ApiResult> {
  return page.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, {
      cache: "no-store",
      credentials: "same-origin",
    });
    return { status: response.status, body: await response.json() };
  }, path);
}

async function browserRequestStatus(page: Page, path: string) {
  return page.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, {
      cache: "no-store",
      credentials: "same-origin",
    });
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: await response.text(),
    };
  }, path);
}

async function standingsFor(browser: Browser) {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.goto("/");
    const result = await browserGet(
      page,
      `/api/standings?tournamentId=${encodeURIComponent(state.tournament.id)}`
    );
    expect(result.status).toBe(200);
    const payload = result.body as { standings: Standing[] };
    return payload.standings;
  } finally {
    await context.close();
  }
}

async function ownBallot(page: Page, pairingId: string) {
  const result = await browserGet(
    page,
    `/api/judge/ballots?pairingId=${encodeURIComponent(pairingId)}`
  );
  expect(result.status).toBe(200);
  return result.body as JudgeBallotResponse;
}

function rawWins(standings: readonly Standing[], teamId: string) {
  const standing = standings.find((candidate) => candidate.teamId === teamId);
  if (!standing) throw new Error(`Missing standing for ${teamId}`);
  return standing.rawWins;
}

async function assertRevisionHistory(
  browser: Browser,
  ballotId: string,
  expectedActions: readonly string[]
) {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.goto("/");
    const result = await browserGet(
      page,
      `/api/ballots?id=${encodeURIComponent(ballotId)}`
    );
    expect(result.status).toBe(200);
    const ballot = result.body as AdminBallotResponse;
    const revisions = [...ballot.revisionHistory].reverse();
    expect(revisions.map((revision) => revision.action)).toEqual(expectedActions);
    expect(revisions.map((revision) => revision.revisionNumber)).toEqual(
      expectedActions.map((_, index) => index + 1)
    );
  } finally {
    await context.close();
  }
}

// A participant is shown as a selector on an open Ballot and as text on a
// locked one; either way this reads the participant currently shown.
async function shownParticipant(page: Page, key: string) {
  return page
    .locator(`[data-participant-for="${key}"]`)
    .evaluate((node) =>
      node instanceof HTMLSelectElement
        ? (node.selectedOptions[0]?.textContent ?? "")
        : (node.textContent ?? "")
    );
}

test.describe.configure({ mode: "serial" });

test("Judge Ballot displays assigned participant names and explicit unassigned states", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await openAssignedBallot(page);
    // The seeded Prosecution opening is assigned; earlier roster specs may
    // assign more Prosecution roles in the same run, so count by state.
    await expect
      .poll(() => shownParticipant(page, "P:opening:none"))
      .toBe("Browser Test Student");
    await expect
      .poll(() => shownParticipant(page, "D:opening:none"))
      .toBe("Unassigned participant");
    const assigned = await page
      .locator('[data-participant-state="assigned"]')
      .count();
    await expect(page.locator('[data-participant-state="unassigned"]')).toHaveCount(
      20 - assigned
    );
  } finally {
    await context.close();
  }
});

test("Judge Ballot scores ignore mouse-wheel scrolling and keep keyboard entry", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await openAssignedBallot(page);
    const scoreInputs = page.locator("input[data-score-key]");
    await expect(scoreInputs).toHaveCount(20);
    const firstScore = scoreInputs.first();
    const unsaved = page.locator("form").getByText("Unsaved changes");

    // Scrolling over an empty, focused score changes nothing and marks
    // nothing unsaved.
    await expectWheelLeavesScoreUnchanged(page, firstScore);
    await expect(firstScore).toHaveValue("");
    await expect(unsaved).toHaveCount(0);

    // Deliberate keyboard entry still works and is still validated 0–10.
    await firstScore.focus();
    await page.keyboard.type("7");
    await expect(firstScore).toHaveValue("7");
    await expect(page.getByText(/P 7 · D 0 · Differential 7/)).toBeVisible();
    await expectWheelLeavesScoreUnchanged(page, firstScore);
    await expect(page.getByText(/P 7 · D 0 · Differential 7/)).toBeVisible();

    await firstScore.focus();
    await page.keyboard.press("Backspace");
    await page.keyboard.type("10");
    await expect(firstScore).toHaveValue("10");
    await page.keyboard.type("1");
    await expect(firstScore).toHaveValue("10");
    await firstScore.fill("11");
    await expect(firstScore).toHaveValue("10");
    // Letters, signs, decimals and exponents are refused like a number
    // input refuses them; the last valid score stays.
    await firstScore.fill("e");
    await expect(firstScore).toHaveValue("10");
    await page.keyboard.type("x-.");
    await expect(firstScore).toHaveValue("10");
    await expectWheelLeavesScoreUnchanged(page, firstScore);
    await expect(page.getByText(/P 10 · D 0 · Differential 10/)).toBeVisible();
  } finally {
    await context.close();
  }
});

test("Judge Portal distinguishes membership and assignment states across viewports", async ({
  browser,
}, testInfo) => {
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await page.goto("/judge");
    await expect(
      page.getByRole("heading", { name: "No Judge tournaments available" })
    ).toBeVisible();
    await expect(page.locator("#judge-tournament")).toHaveCount(0);
  } finally {
    await adminContext.close();
  }

  const unassignedContext = await authenticatedContext(
    browser,
    state.users.judgeC.token
  );
  try {
    const page = await unassignedContext.newPage();
    await page.goto("/judge");
    await expect(page.getByText(state.emptyTournament.name, { exact: true })).toBeVisible();
    await expect(page.locator("#judge-tournament")).toHaveCount(0);
    await expect(
      page.getByText("No current pairings are assigned to you in this tournament.")
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Select an assigned pairing" })
    ).toHaveCount(0);
  } finally {
    await unassignedContext.close();
  }

  const desktopContext = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await desktopContext.newPage();
    await page.goto("/judge");
    const tournamentSelector = page.locator("#judge-tournament");
    await expect(tournamentSelector).toBeVisible();
    await expect(tournamentSelector.locator("option")).toHaveCount(2);
    await tournamentSelector.selectOption(state.tournament.id);
    await expect(page.getByRole("button", { name: /Round 1/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Round 4/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Round 2/ })).toHaveCount(0);
    await page.getByRole("button", { name: /Round 4/ }).click();
    await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible();
    const desktopScreenshot = "/tmp/trialtab-judge-portal-desktop.png";
    await page.screenshot({ path: desktopScreenshot, fullPage: true });
    await testInfo.attach("judge-portal-desktop", {
      path: desktopScreenshot,
      contentType: "image/png",
    });
  } finally {
    await desktopContext.close();
  }

  const mobileContext = await authenticatedContext(browser, state.users.judgeA.token, {
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await mobileContext.newPage();
    await page.goto("/judge");
    await page.locator("#judge-tournament").selectOption(state.tournament.id);
    await page.getByRole("button", { name: /Round 1/ }).click();
    await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
      )
    ).toBe(true);
    const mobileScreenshot = "/tmp/trialtab-judge-portal-mobile.png";
    await page.screenshot({ path: mobileScreenshot, fullPage: true });
    await testInfo.attach("judge-portal-mobile", {
      path: mobileScreenshot,
      contentType: "image/png",
    });
  } finally {
    await mobileContext.close();
  }
});

test("Judge Portal guards unsaved work during browser history traversal", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await page.goto("/");
    await page
      .locator(
        `a[href="/judge?tournamentId=${encodeURIComponent(state.tournament.id)}"]`
      )
      .click();
    await page.locator("#judge-tournament").selectOption(state.tournament.id);
    await page.getByRole("button", { name: /Round 4/ }).click();
    const comment = page.getByLabel("Plaintiff Opening Statement comments");
    await comment.fill("Unsaved browser history feedback");

    const ballotUrl = new RegExp(
      `/judge\\?tournamentId=${state.tournament.id}&pairingId=${state.additionalPairing.id}$`
    );
    const portalUrl = new RegExp(`/judge\\?tournamentId=${state.tournament.id}$`);
    await expect(page).toHaveURL(ballotUrl);

    // Back from an unsaved Ballot asks first; dismissing keeps the work.
    const canceledTraversal = page.waitForEvent("dialog").then((dialog) =>
      dialog.dismiss()
    );
    await page.evaluate(() => history.back());
    await canceledTraversal;
    await expect(page).toHaveURL(ballotUrl);
    await expect(comment).toHaveValue("Unsaved browser history feedback");

    // Confirming returns to the Judge Portal landing page.
    const confirmedTraversal = page.waitForEvent("dialog").then((dialog) =>
      dialog.accept()
    );
    await page.evaluate(() => history.back());
    await confirmedTraversal;
    await expect(page).toHaveURL(portalUrl);
    await expect(page.getByRole("heading", { name: "Rounds" })).toBeVisible();
    await expect(page.locator("[data-back-to-portal]")).toHaveCount(0);

    // The discarded draft is not restored when the Ballot is reopened.
    await page.getByRole("button", { name: /Round 4/ }).click();
    await expect(
      page.getByLabel("Plaintiff Opening Statement comments")
    ).toHaveValue("");

    let unexpectedDialog = false;
    page.on("dialog", async (dialog) => {
      unexpectedDialog = true;
      await dialog.accept();
    });
    // A clean Ballot navigates without prompts: Ballot → portal → home and forward again.
    await page.goBack();
    await expect(page).toHaveURL(portalUrl);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await page.goForward();
    await expect(page).toHaveURL(portalUrl);
    expect(unexpectedDialog).toBe(false);
  } finally {
    await context.close();
  }
});

test("Judge Portal reports session expiry without claiming an unsaved draft is recoverable", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await page.goto("/judge");
    await page.locator("#judge-tournament").selectOption(state.tournament.id);
    await page.getByRole("button", { name: /Round 4/ }).click();
    await page
      .getByLabel("Plaintiff Opening Statement comments")
      .fill("Unsaved session-expiry feedback");

    await context.clearCookies();
    await page.getByRole("button", { name: "Save Draft" }).click();

    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByText(/Unsaved changes were not sent to the server; they are kept on this device/)).toBeVisible();
    await expect(page.getByText("Draft saved.")).toHaveCount(0);
    await expect(
      page.getByLabel("Plaintiff Opening Statement comments")
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("Judge Portal sign-out uses one confirmation before discarding unsaved work", async ({
  browser,
}) => {
  const context = await authenticatedContext(
    browser,
    state.users.judgeA.signOutToken
  );
  try {
    const page = await context.newPage();
    await openAssignedBallot(page);
    await page
      .getByLabel("Plaintiff Opening Statement comments")
      .fill("Unsaved sign-out comment");

    const messages: string[] = [];
    page.on("dialog", async (dialog) => {
      messages.push(dialog.message());
      await dialog.accept();
    });
    await page.getByRole("button", { name: "Sign out" }).click();

    await expect(page).toHaveURL("/");
    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
    expect(messages).toEqual([
      "You have unsaved Ballot changes. Discard them and sign out?",
    ]);
  } finally {
    await context.close();
  }
});

test("Judge Portal isolates delayed Ballot requests and keeps submission keyboard-safe", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await page.goto("/judge");
    await page.locator("#judge-tournament").selectOption(state.tournament.id);
    // The only way out of an open Ballot is "Back to Judge Portal"; it must be
    // inert while a request is in flight or the submission dialog is open.
    const leaveBallot = page.locator("[data-back-to-portal]");
    const roundFour = page.getByRole("button", { name: /Round 4/ });
    await roundFour.click();
    await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible();
    await fillScores(page, 9);
    await page
      .getByLabel("Plaintiff Opening Statement comments")
      .fill("Round 4 delayed request feedback");
    await expect(page.getByText("Δ Defendant score", { exact: true })).toHaveCount(2);
    await expect(page.getByText("π Plaintiff score", { exact: true })).toHaveCount(2);

    let syntheticDraft: ReturnType<typeof fakeBallotResponse> | null = null;
    const delayedSave = await holdNextBallotRequest(
      page,
      (request) => {
        if (request.method() === "POST") return true;
        return (
          request.method() === "PATCH" &&
          (request.postDataJSON() as { action?: string }).action === "SAVE"
        );
      },
      async (route) => {
        syntheticDraft = fakeBallotResponse(
          route.request(),
          state.additionalPairing.id,
          "DRAFT",
          1
        );
        await route.fulfill({ json: syntheticDraft });
      }
    );
    const saveRequest = page.getByRole("button", { name: "Save Draft" }).click();
    await delayedSave.started;
    await expect(leaveBallot).toBeDisabled();
    await leaveBallot.evaluate((button) => {
      button.removeAttribute("disabled");
      (button as HTMLButtonElement).click();
    });
    await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible();
    delayedSave.release();
    await saveRequest;
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await expect(page.locator('[data-notice-kind="SUCCESS"]')).toBeVisible();
    await delayedSave.stop();

    const delayedRefresh = await holdNextBallotRequest(
      page,
      (request) => request.method() === "GET",
      async (route) => {
        if (!syntheticDraft) throw new Error("Missing synthetic draft response.");
        await route.fulfill({ json: syntheticDraft });
      }
    );
    const refreshRequest = page.getByRole("button", { name: "Refresh" }).click();
    await delayedRefresh.started;
    await expect(leaveBallot).toBeDisabled();
    await leaveBallot.evaluate((button) => {
      button.removeAttribute("disabled");
      (button as HTMLButtonElement).click();
    });
    await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible();
    delayedRefresh.release();
    await refreshRequest;
    await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
    await delayedRefresh.stop();

    await page
      .getByLabel("Plaintiff Opening Statement comments")
      .fill("Unsaved navigation guard feedback");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page).toHaveURL(
      new RegExp(`/judge\\?tournamentId=${state.tournament.id}(&pairingId=[^&]+)?$`)
    );
    await expect(
      page.getByLabel("Plaintiff Opening Statement comments")
    ).toHaveValue("Unsaved navigation guard feedback");

    const reviewButton = page.getByRole("button", { name: "Review & Submit" });
    await reviewButton.click();
    const dialog = page.getByRole("dialog", { name: "Submit this Ballot?" });
    const continueEditing = dialog.getByRole("button", {
      name: "Continue editing",
    });
    await expect(continueEditing).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      dialog.getByRole("button", { name: "Submit Ballot" })
    ).toBeFocused();
    await leaveBallot.evaluate((button) => (button as HTMLButtonElement).focus());
    await expect(
      dialog.getByRole("button", { name: "Submit Ballot" })
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(reviewButton).toBeFocused();

    let failedSubmit = false;
    const failSubmitHandler = async (route: Route) => {
      const request = route.request();
      const body =
        request.method() === "PATCH"
          ? (request.postDataJSON() as { action?: string })
          : null;
      if (
        request.method() === "PATCH" &&
        body?.action === "SAVE"
      ) {
        syntheticDraft = fakeBallotResponse(
          request,
          state.additionalPairing.id,
          "DRAFT",
          2
        );
        await route.fulfill({ json: syntheticDraft });
        return;
      }
      if (
        !failedSubmit &&
        request.method() === "PATCH" &&
        body?.action === "SUBMIT"
      ) {
        failedSubmit = true;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "UNAVAILABLE" }),
        });
        return;
      }
      await route.continue();
    };
    await page.route("**/api/judge/ballots*", failSubmitHandler);
    await reviewButton.click();
    await dialog.getByRole("button", { name: "Submit Ballot" }).click();
    await expect(page.locator('[data-notice-kind="ERROR"]')).toContainText(
      "TrialTab could not complete the request"
    );
    // A rejected submission never shows the success state.
    await expect(page.locator("[data-ballot-submitted]")).toHaveCount(0);
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    await expect(reviewButton).toBeFocused();
    await page.unroute("**/api/judge/ballots*", failSubmitHandler);

    await reviewButton.click();
    const delayedSubmit = await holdNextBallotRequest(
      page,
      (request) =>
        request.method() === "PATCH" &&
        (request.postDataJSON() as { action?: string }).action === "SUBMIT",
      async (route) => {
        await route.fulfill({
          json: fakeBallotResponse(
            route.request(),
            state.additionalPairing.id,
            "SUBMITTED",
            3
          ),
        });
      }
    );
    const submitRequest = dialog
      .getByRole("button", { name: "Submit Ballot" })
      .click();
    await delayedSubmit.started;
    await expect(dialog).toBeVisible();
    await expect(continueEditing).toBeDisabled();
    await expect(leaveBallot).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await leaveBallot.evaluate((button) => {
      button.removeAttribute("disabled");
      (button as HTMLButtonElement).click();
    });
    await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible();
    delayedSubmit.release();
    await submitRequest;
    await expect(page.getByText("Ballot Submitted Successfully")).toBeVisible();
    await expect(page.locator('[data-notice-kind="SUCCESS"]')).toBeFocused();
    // One confirmation, animated once; reduced motion shows the same final state without motion.
    const confirmation = page.locator("[data-ballot-submitted]");
    await expect(confirmation).toHaveCount(1);
    await expect(confirmation).toHaveAttribute("data-animate", "true");
    const motion = () =>
      confirmation.evaluate((element) => ({
        badge: getComputedStyle(element.querySelector(".trialtab-ballot-success-badge")!).animationName,
        burst: getComputedStyle(element.querySelector(".trialtab-ballot-success-burst")!).display,
        check: getComputedStyle(element.querySelector(".trialtab-ballot-success-check")!).strokeDashoffset,
      }));
    expect((await motion()).badge).toBe("trialtab-success-badge");
    await page.screenshot({ path: "test-results/ux/ballot-submitted-desktop.png" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await motion()).toEqual({ badge: "none", burst: "none", check: "0px" });
    await expect(confirmation).toContainText("Your Ballot was saved and is now locked.");
    await page.setViewportSize({ width: 390, height: 844 });
    await confirmation.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: "test-results/ux/ballot-submitted-mobile-reduced-motion.png" });
    await page.emulateMedia({ reducedMotion: null });
    await delayedSubmit.stop();
  } finally {
    await context.close();
  }
});

test("presiding Judge saves, restores, and submits an isolated Ballot", async ({
  browser,
}) => {
  const standingsBeforeDraft = await standingsFor(browser);
  const prosecutionWinsBeforeDraft = rawWins(
    standingsBeforeDraft,
    state.teams.prosecution.id,
  );
  const defenseWinsBeforeDraft = rawWins(
    standingsBeforeDraft,
    state.teams.defense.id,
  );
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await openAssignedBallot(page);
    await expect(page.locator("form").getByText("Not started")).toBeVisible();
    await fillScores(page, 9);
    await expect(page.locator("textarea[data-score-comment-key]")).toHaveCount(
      20
    );
    await page
      .getByLabel("Plaintiff Opening Statement comments")
      .fill("Judge A opening feedback");
    await expect(page.getByText("π Plaintiff wins")).toBeVisible();
    await expect(page.getByText(/P 81 · D 80 · Differential 1/)).toBeVisible();

    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();

    const draftResponse = await ownBallot(page, state.pairing.id);
    const draft = draftResponse.ballot;
    expect(draft).not.toBeNull();
    if (!draft) throw new Error("Expected saved Judge Ballot.");
    const draftScores = draft.scores;
    judgeABallotId = draft.id;
    expect(draft.lifecycleStatus).toBe("DRAFT");
    expect(draft.submitted).toBe(false);
    expect(draftScores).toHaveLength(20);
    expect(
      draftScores.find(
        (score) =>
          score.side === "P" &&
          score.category === "opening" &&
          score.slot === null
      )?.comment
    ).toBe("Judge A opening feedback");

    const draftStandings = await standingsFor(browser);
    expect(rawWins(draftStandings, state.teams.prosecution.id)).toBe(
      prosecutionWinsBeforeDraft,
    );
    expect(rawWins(draftStandings, state.teams.defense.id)).toBe(
      defenseWinsBeforeDraft,
    );

    await page.reload();
    await openAssignedBallot(page);
    await expect(page.locator('input[data-score-key]').first()).toHaveValue("9");
    await expect(
      page.getByLabel("Plaintiff Opening Statement comments")
    ).toHaveValue("Judge A opening feedback");
    await expect(page.getByText(/P 81 · D 80 · Differential 1/)).toBeVisible();

    const stale = await browserMutation(page, "/api/judge/ballots", "PATCH", {
      action: "SAVE",
      ballotId: judgeABallotId,
      expectedRevisionNumber: 0,
      scores: draftScores.map(({ side, category, slot, value }) => ({
        side,
        category,
        slot,
        value,
      })),
      awardNominations: [],
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ error: "CONCURRENT_MODIFICATION" });

    await submitVisibleBallot(page);
    const submittedResponse = await ownBallot(page, state.pairing.id);
    const submitted = submittedResponse.ballot;
    expect(submitted).not.toBeNull();
    if (!submitted) throw new Error("Expected submitted Judge Ballot.");
    expect(submitted.lifecycleStatus).toBe("SUBMITTED");
    expect(submitted.prosecutionTotal).toBe(81);
    expect(submitted.defenseTotal).toBe(80);
    await assertRevisionHistory(browser, judgeABallotId, [
      "DRAFT_SAVED",
      "SUBMITTED",
    ]);
  } finally {
    await context.close();
  }
});

test("scoring Judge owns a separate tied Ballot with equal ranking weight", async ({
  browser,
}) => {
  const standingsBeforeSubmission = await standingsFor(browser);
  const prosecutionWinsBeforeSubmission = rawWins(
    standingsBeforeSubmission,
    state.teams.prosecution.id,
  );
  const defenseWinsBeforeSubmission = rawWins(
    standingsBeforeSubmission,
    state.teams.defense.id,
  );
  const context = await authenticatedContext(browser, state.users.judgeB.token);
  try {
    const page = await context.newPage();
    await openAssignedBallot(page);
    await fillScores(page, 8);
    await page
      .getByLabel("Plaintiff Opening Statement comments")
      .fill("Judge B independent opening feedback");
    await expect(page.getByText("Tie · 0.5 ballot wins each")).toBeVisible();
    await expect(page.getByText(/P 80 · D 80 · Differential 0/)).toBeVisible();
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await submitVisibleBallot(page);

    const ballotResponse = await ownBallot(page, state.pairing.id);
    const ballot = ballotResponse.ballot;
    expect(ballot).not.toBeNull();
    if (!ballot) throw new Error("Expected submitted scoring Judge Ballot.");
    judgeBBallotId = ballot.id;
    expect(ballot.id).not.toBe(judgeABallotId);
    expect(ballot.prosecutionTotal).toBe(80);
    expect(ballot.defenseTotal).toBe(80);
    expect(ballot.winnerTeamId).toBeNull();
    expect(
      ballot.scores.find(
        (score) =>
          score.side === "P" &&
          score.category === "opening" &&
          score.slot === null
      )?.comment
    ).toBe("Judge B independent opening feedback");
    await assertRevisionHistory(browser, judgeBBallotId, [
      "DRAFT_SAVED",
      "SUBMITTED",
    ]);

    const standings = await standingsFor(browser);
    expect(rawWins(standings, state.teams.prosecution.id)).toBe(
      prosecutionWinsBeforeSubmission + 0.5,
    );
    expect(rawWins(standings, state.teams.defense.id)).toBe(
      defenseWinsBeforeSubmission + 0.5,
    );
  } finally {
    await context.close();
  }
});

test("ADMIN reopens one Ballot and its Judge resubmits without changing the other", async ({
  browser,
}) => {
  const standingsBeforeReopen = await standingsFor(browser);
  const prosecutionWinsBeforeReopen = rawWins(
    standingsBeforeReopen,
    state.teams.prosecution.id,
  );
  const defenseWinsBeforeReopen = rawWins(
    standingsBeforeReopen,
    state.teams.defense.id,
  );
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await page.goto("/ballot-review");
    const tournamentSelector = page.getByRole("combobox", {
      name: "Tournament",
      exact: true,
    });
    await expect(
      tournamentSelector.locator(`option[value="${state.tournament.id}"]`)
    ).toBeAttached();
    await tournamentSelector.selectOption(state.tournament.id);
    await expect(tournamentSelector).toHaveValue(state.tournament.id);
    const ballotCard = page
      .getByText(`Judge: ${state.users.judgeA.name}`, { exact: true })
      .locator("xpath=ancestor::div[@data-ballot-id][1]");
    await expect(ballotCard).toBeVisible();
    await expect(
      ballotCard.getByText("Online Ballot", { exact: true })
    ).toBeVisible();
    await expect(
      ballotCard.getByText("Submitted · counted", { exact: true })
    ).toBeVisible();
    const reopenButton = ballotCard.getByRole("button", {
      name: "Reopen for Judge",
    });
    await page.route("**/api/ballots", async (route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: "FORBIDDEN" }),
        });
        return;
      }
      await route.continue();
    });
    page.once("dialog", (dialog) =>
      dialog.accept("Rejected browser test reopening correction")
    );
    await reopenButton.click();
    await expect(
      ballotCard.getByText(
        "Your account is no longer authorized to change this Ballot."
      )
    ).toBeVisible();
    await expect(reopenButton).toBeFocused();
    await page.unroute("**/api/ballots");
    page.once("dialog", (dialog) =>
      dialog.accept("Browser test reopening correction")
    );
    await reopenButton.click();
    await expect(
      ballotCard.getByText("Reopened · not counted", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText(
        "Ballot reopened for its assigned Judge. It is not counted until resubmitted."
      )
    ).toBeVisible();
  } finally {
    await adminContext.close();
  }

  const reopenedContext = await authenticatedContext(
    browser,
    state.users.judgeA.token
  );
  const untouchedContext = await authenticatedContext(
    browser,
    state.users.judgeB.token
  );
  const reopenedPage = await reopenedContext.newPage();
  const untouchedPage = await untouchedContext.newPage();
  await reopenedPage.goto("/judge");
  await untouchedPage.goto("/judge");
  const reopened = (await ownBallot(reopenedPage, state.pairing.id)).ballot;
  const untouched = (await ownBallot(untouchedPage, state.pairing.id)).ballot;
  expect(reopened).not.toBeNull();
  expect(untouched).not.toBeNull();
  if (!reopened || !untouched) throw new Error("Expected both Judge Ballots.");
  expect(reopened.lifecycleStatus).toBe("REOPENED");
  expect(reopened.submitted).toBe(false);
  expect(untouched.lifecycleStatus).toBe("SUBMITTED");
  expect(untouched.prosecutionTotal).toBe(80);
  expect(untouched.defenseTotal).toBe(80);
  await reopenedContext.close();
  await untouchedContext.close();

  const reopenedStandings = await standingsFor(browser);
  expect(rawWins(reopenedStandings, state.teams.prosecution.id)).toBe(
    prosecutionWinsBeforeReopen - 1,
  );
  expect(rawWins(reopenedStandings, state.teams.defense.id)).toBe(
    defenseWinsBeforeReopen,
  );

  const judgeContext = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await judgeContext.newPage();
    await openAssignedBallot(page);
    await expect(page.getByText("This Ballot was reopened by an administrator.")).toBeVisible();
    await expect(
      page.getByLabel("Plaintiff Opening Statement comments")
    ).toHaveValue("Judge A opening feedback");
    await page.locator('input[data-score-key]').first().fill("10");
    await page
      .getByLabel("Plaintiff Opening Statement comments")
      .fill("Judge A revised opening feedback");
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await submitVisibleBallot(page);
  } finally {
    await judgeContext.close();
  }

  const finalAContext = await authenticatedContext(browser, state.users.judgeA.token);
  const finalBContext = await authenticatedContext(browser, state.users.judgeB.token);
  const finalAPage = await finalAContext.newPage();
  const finalBPage = await finalBContext.newPage();
  await finalAPage.goto("/judge");
  await finalBPage.goto("/judge");
  const resubmitted = (await ownBallot(finalAPage, state.pairing.id)).ballot;
  const stillUntouched = (await ownBallot(finalBPage, state.pairing.id)).ballot;
  expect(resubmitted).not.toBeNull();
  expect(stillUntouched).not.toBeNull();
  if (!resubmitted || !stillUntouched) {
    throw new Error("Expected both final Judge Ballots.");
  }
  expect(resubmitted.lifecycleStatus).toBe("SUBMITTED");
  expect(resubmitted.prosecutionTotal).toBe(82);
  expect(resubmitted.defenseTotal).toBe(80);
  expect(
    resubmitted.scores.find(
      (score) =>
        score.side === "P" &&
        score.category === "opening" &&
        score.slot === null
    )?.comment
  ).toBe("Judge A revised opening feedback");
  expect(stillUntouched.lifecycleStatus).toBe("SUBMITTED");
  expect(stillUntouched.prosecutionTotal).toBe(80);
  expect(stillUntouched.defenseTotal).toBe(80);
  expect(
    stillUntouched.scores.find(
      (score) =>
        score.side === "P" &&
        score.category === "opening" &&
        score.slot === null
    )?.comment
  ).toBe("Judge B independent opening feedback");
  await finalAContext.close();
  await finalBContext.close();
  await assertRevisionHistory(browser, judgeABallotId, [
    "DRAFT_SAVED",
    "SUBMITTED",
    "REOPENED",
    "REOPENED_SAVED",
    "SUBMITTED",
  ]);
  await assertRevisionHistory(browser, judgeBBallotId, [
    "DRAFT_SAVED",
    "SUBMITTED",
  ]);

  const finalStandings = await standingsFor(browser);
  expect(rawWins(finalStandings, state.teams.prosecution.id)).toBe(
    prosecutionWinsBeforeReopen,
  );
  expect(rawWins(finalStandings, state.teams.defense.id)).toBe(
    defenseWinsBeforeReopen,
  );

  const judgeBContext = await authenticatedContext(browser, state.users.judgeB.token);
  try {
    const page = await judgeBContext.newPage();
    await openAssignedBallot(page);
    await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
    await expect(page.locator('input[data-score-key]:enabled')).toHaveCount(0);
  } finally {
    await judgeBContext.close();
  }
});

test("sessions and relational ownership fail closed", async ({ browser }) => {
  const judgeBContext = await authenticatedContext(browser, state.users.judgeB.token);
  try {
    const page = await judgeBContext.newPage();
    await page.goto("/judge");
    const crossJudge = await browserMutation(page, "/api/judge/ballots", "PATCH", {
      action: "SAVE",
      ballotId: judgeABallotId,
      expectedRevisionNumber: 5,
      scores: [],
      awardNominations: [],
    });
    expect([403, 404]).toContain(crossJudge.status);

    const unassigned = await browserGet(
      page,
      `/api/judge/ballots?pairingId=${encodeURIComponent(state.unassignedPairing.id)}`
    );
    expect([403, 404]).toContain(unassigned.status);

    const foreign = await browserGet(
      page,
      `/api/judge/ballots?pairingId=${encodeURIComponent(state.foreign.pairing.id)}`
    );
    expect([403, 404]).toContain(foreign.status);
  } finally {
    await judgeBContext.close();
  }

  for (const token of [state.invalidSessionToken, state.expiredSessionToken]) {
    const context: BrowserContext = await authenticatedContext(browser, token);
    try {
      const page = await context.newPage();
      await page.goto("/judge");
      await expect(page.getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Judge Portal" })).toBeVisible();
    } finally {
      await context.close();
    }
  }
});

test("6v6 scoring and award nominations persist through the real Judge API", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await page.goto("/judge");
    const tournamentSelector = page.locator("#judge-tournament");
    await tournamentSelector.selectOption(state.sixBySix.tournament.id);
    await page.getByRole("button", { name: /Round 1/ }).click();
    await expect(
      page.getByRole("heading", { name: "Round 1 Ballot" })
    ).toBeVisible();

    const scoreInputs = page.locator('input[data-score-key]');
    const commentInputs = page.locator("textarea[data-score-comment-key]");
    await expect(scoreInputs).toHaveCount(28);
    await expect(commentInputs).toHaveCount(28);
    for (let index = 0; index < 28; index += 1) {
      await scoreInputs.nth(index).fill("8");
    }
    await commentInputs.nth(27).fill("Clear closing comparison");
    await expect(page.getByText(/P 112 · D 112 · Differential 0/)).toBeVisible();
    await expect(page.getByText("Tie · 0.5 ballot wins each")).toBeVisible();
    await page.getByLabel("attorney rank 1 side").selectOption("P");
    await page
      .getByLabel("attorney rank 1 student name")
      .fill("Six Format Advocate");

    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await submitVisibleBallot(page);

    const saved = await ownBallot(page, state.sixBySix.pairing.id);
    expect(saved.ballot?.scores).toHaveLength(28);
    expect(saved.ballot?.prosecutionTotal).toBe(112);
    expect(saved.ballot?.defenseTotal).toBe(112);
    expect(saved.ballot?.winnerTeamId).toBeNull();
    expect(
      saved.ballot?.scores.find(
        (score) =>
          score.side === "D" &&
          score.category === "closing" &&
          score.slot === null
      )?.comment
    ).toBe("Clear closing comparison");
    const response = await browserGet(
      page,
      `/api/judge/ballots?pairingId=${encodeURIComponent(state.sixBySix.pairing.id)}`
    );
    const payload = response.body as {
      ballot?: { awardNominations?: unknown[] };
    };
    expect(payload.ballot?.awardNominations).toEqual([
      {
        category: "attorney",
        side: "P",
        rank: 1,
        studentName: "Six Format Advocate",
      },
    ]);
  } finally {
    await context.close();
  }
});

test("removed JudgeAssignment clears an open Ballot and disappears on the next read", async ({
  browser,
}) => {
  const judgeContext = await authenticatedContext(browser, state.users.judgeA.token);
  const judgePage = await judgeContext.newPage();
  await judgePage.goto("/judge");
  await judgePage.locator("#judge-tournament").selectOption(state.tournament.id);
  await judgePage.getByRole("button", { name: /Round 4/ }).click();
  await judgePage
    .getByLabel("Plaintiff Opening Statement comments")
    .fill("Unsaved revoked-assignment feedback");

  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await page.goto("/");
    const deleted = await browserMutation(
      page,
      "/api/judge-assignments",
      "DELETE",
      { assignmentId: state.assignments.judgeAAdditional }
    );
    expect(deleted.status).toBe(200);
  } finally {
    await adminContext.close();
  }

  await judgePage.getByRole("button", { name: "Save Draft" }).click();
  await expect(
    judgePage.getByText("Judge access is not available for this tournament.")
  ).toBeVisible();
  await expect(judgePage.getByText("Draft saved.")).toHaveCount(0);
  await expect(
    judgePage.getByLabel("Plaintiff Opening Statement comments")
  ).toHaveCount(0);
  await judgeContext.close();

  const refreshedJudgeContext = await authenticatedContext(
    browser,
    state.users.judgeA.token
  );
  try {
    const page = await refreshedJudgeContext.newPage();
    await page.goto("/judge");
    await page.locator("#judge-tournament").selectOption(state.tournament.id);
    await expect(page.getByRole("button", { name: /Round 1/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Round 4/ })).toHaveCount(0);
  } finally {
    await refreshedJudgeContext.close();
  }
});

test("protected route families preserve scope, CSRF, and bounded public failures", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await context.newPage();
    await page.goto("/");

    const tournaments = await browserGet(page, "/api/tournaments");
    expect(tournaments.status).toBe(200);
    expect(
      (tournaments.body as Array<{ id: string }>).map(({ id }) => id).sort()
    ).toEqual(
      [
        state.tournament.id,
        state.sixBySix.tournament.id,
        state.emptyTournament.id,
        state.simulation.tournament.id,
      ].sort()
    );

    for (const path of [
      `/api/teams?tournamentId=${encodeURIComponent(state.tournament.id)}`,
      `/api/team-members?teamId=${encodeURIComponent(state.teams.prosecution.id)}`,
      `/api/pairings?tournamentId=${encodeURIComponent(state.tournament.id)}`,
      `/api/rosters?pairingId=${encodeURIComponent(state.pairing.id)}&teamId=${encodeURIComponent(state.teams.prosecution.id)}&side=P`,
      `/api/standings?tournamentId=${encodeURIComponent(state.tournament.id)}`,
      `/api/awards?tournamentId=${encodeURIComponent(state.tournament.id)}`,
      `/api/championship?tournamentId=${encodeURIComponent(state.tournament.id)}`,
      `/api/judge-assignments?tournamentId=${encodeURIComponent(state.tournament.id)}`,
      `/api/judges?tournamentId=${encodeURIComponent(state.tournament.id)}`,
    ]) {
      expect((await browserGet(page, path)).status, path).toBe(200);
    }

    for (const path of [
      `/api/export/ballots?tournamentId=${encodeURIComponent(state.tournament.id)}`,
      `/api/export/standings?tournamentId=${encodeURIComponent(state.tournament.id)}`,
    ]) {
      const response = await browserRequestStatus(page, path);
      expect(response.status, path).toBe(200);
      expect(response.contentType).toContain("text/csv");
      expect(response.body).toContain("101");
      expect(response.body).toContain("202");
      expect(response.body).not.toContain("401");
      expect(response.body).not.toContain("402");
    }

    const foreign = await browserGet(
      page,
      `/api/teams?tournamentId=${encodeURIComponent(state.foreign.tournament.id)}`
    );
    expect([403, 404]).toContain(foreign.status);

    const missingCsrf = await page.evaluate(async (tournamentId) => {
      const response = await fetch("/api/teams", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tournamentId, teamNumber: "999" }),
      });
      return { status: response.status, body: await response.json() };
    }, state.tournament.id);
    expect(missingCsrf.status).toBe(403);

    const unknownChallenge = await browserMutation(
      page,
      "/api/auth/challenges",
      "POST",
      { email: `${state.fixtureId}@example.test` }
    );
    expect(unknownChallenge.status).toBe(202);
    expect(unknownChallenge.body).toMatchObject({ ok: true });

    const activation = await browserMutation(
      page,
      "/api/activate/preview",
      "POST",
      { activationId: "invalid-activation-id" }
    );
    expect(activation.status).toBe(200);
    expect(activation.body).toEqual({ available: false });

    const bootstrap = await browserMutation(
      page,
      "/api/auth/admin-bootstrap/challenges",
      "POST",
      { grant: "invalid-bootstrap-grant" }
    );
    expect(bootstrap.status).toBe(202);
    expect(bootstrap.body).toEqual({
      ok: true,
      selector: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
    });

    const webhook = await page.evaluate(async () => {
      const response = await fetch("/api/webhooks/resend", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "webhook-id": "invalid",
          "webhook-timestamp": "0",
          "webhook-signature": "invalid",
        },
        body: "{}",
      });
      return { status: response.status, body: await response.json() };
    });
    expect(webhook.status).toBe(400);
    expect(webhook.body).toEqual({ error: "Invalid webhook" });
  } finally {
    await context.close();
  }
});
