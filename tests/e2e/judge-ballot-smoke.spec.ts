import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

type ApiResult = Readonly<{ status: number; body: unknown }>;
type Standing = Readonly<{ teamId: string; rawWins: number }>;
type BallotRow = Readonly<{
  id: string;
  lifecycleStatus: string;
  submitted: number;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
  winnerTeamId: string | null;
}>;
type ScoreRow = Readonly<{
  side: string;
  category: string;
  slot: number | null;
  value: number;
}>;
type SqliteDatabase = {
  close(): void;
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
};

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");

const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
if (state.databaseUrl !== process.env.DATABASE_URL) {
  throw new Error("Browser tests must use the runner's disposable database.");
}

const require = createRequire(__filename);
const BetterSqlite3 = require("better-sqlite3") as new (
  path: string
) => SqliteDatabase;
const database = new BetterSqlite3(fileURLToPath(state.databaseUrl));

let judgeABallotId = "";
let judgeBBallotId = "";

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

async function openAssignedBallot(page: Page) {
  await page.goto("/judge");
  const tournamentSelector = page.getByLabel("Tournament");
  await expect(tournamentSelector).toBeVisible();
  await tournamentSelector.selectOption(state.tournament.id);
  const pairingButton = page.getByRole("button", { name: /Round 1/ });
  await expect(pairingButton).toBeVisible();
  await expect(page.getByRole("button", { name: /Round 2/ })).toHaveCount(0);
  await pairingButton.click();
  await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible();
}

async function fillScores(page: Page, firstScore: number) {
  const scoreInputs = page.locator('input[type="number"]');
  await expect(scoreInputs).toHaveCount(20);
  for (let index = 0; index < 20; index += 1) {
    await scoreInputs.nth(index).fill(String(index === 0 ? firstScore : 8));
  }
}

async function submitVisibleBallot(page: Page) {
  await page.getByRole("button", { name: "Review & Submit" }).click();
  const dialog = page.getByRole("dialog", { name: "Submit this Ballot?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Submit Ballot" }).click();
  await expect(page.getByText("Ballot submitted. It is now locked.")).toBeVisible();
  await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
  await expect(page.locator('input[type="number"]:enabled')).toHaveCount(0);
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

function rawWins(standings: readonly Standing[], teamId: string) {
  const standing = standings.find((candidate) => candidate.teamId === teamId);
  if (!standing) throw new Error(`Missing standing for ${teamId}`);
  return standing.rawWins;
}

async function assertRevisionHistory(
  ballotId: string,
  expectedActions: readonly string[]
) {
  const revisions = database
    .prepare(
      'SELECT "revisionNumber", "action", "snapshotJson" FROM "BallotRevision" WHERE "ballotId" = ? ORDER BY "revisionNumber" ASC'
    )
    .all(ballotId) as Array<{
    revisionNumber: number;
    action: string;
    snapshotJson: string;
  }>;
  expect(revisions.map((revision) => revision.action)).toEqual(expectedActions);
  expect(revisions.map((revision) => revision.revisionNumber)).toEqual(
    expectedActions.map((_, index) => index + 1)
  );
  for (const revision of revisions) {
    const snapshot = JSON.parse(revision.snapshotJson) as {
      ballot?: unknown;
      scores?: unknown[];
      before?: { ballot?: unknown; scores?: unknown[] };
      after?: { ballot?: unknown; scores?: unknown[] };
    };
    const durableSnapshots =
      revision.action === "REOPENED"
        ? [snapshot.before, snapshot.after]
        : [snapshot];
    for (const durableSnapshot of durableSnapshots) {
      expect(durableSnapshot?.ballot).toBeTruthy();
      expect(durableSnapshot?.scores).toHaveLength(20);
    }
  }
}

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  database.close();
});

test("presiding Judge saves, restores, and submits an isolated Ballot", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await context.newPage();
    await openAssignedBallot(page);
    await expect(page.locator("form").getByText("Not started")).toBeVisible();
    await fillScores(page, 9);
    await expect(page.getByText("Prosecution wins")).toBeVisible();
    await expect(page.getByText(/P 81 · D 80 · Differential 1/)).toBeVisible();

    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();

    const draft = database
      .prepare(
        'SELECT "id", "lifecycleStatus", "submitted", "prosecutionTotal", "defenseTotal", "winnerTeamId" FROM "Ballot" WHERE "judgeAssignmentId" = ? AND "pairingId" = ?'
      )
      .get("e2e-assignment-judge-a", state.pairing.id) as BallotRow;
    const draftScores = database
      .prepare(
        'SELECT "side", "category", "slot", "value" FROM "Score" WHERE "ballotId" = ? ORDER BY "id" ASC'
      )
      .all(draft.id) as ScoreRow[];
    judgeABallotId = draft.id;
    expect(draft.lifecycleStatus).toBe("DRAFT");
    expect(draft.submitted).toBe(0);
    expect(draftScores).toHaveLength(20);

    const draftStandings = await standingsFor(browser);
    expect(rawWins(draftStandings, state.teams.prosecution.id)).toBe(0);
    expect(rawWins(draftStandings, state.teams.defense.id)).toBe(0);

    await page.reload();
    await openAssignedBallot(page);
    await expect(page.locator('input[type="number"]').first()).toHaveValue("9");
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
    const submitted = database
      .prepare(
        'SELECT "id", "lifecycleStatus", "submitted", "prosecutionTotal", "defenseTotal", "winnerTeamId" FROM "Ballot" WHERE "id" = ?'
      )
      .get(judgeABallotId) as BallotRow;
    expect(submitted.lifecycleStatus).toBe("SUBMITTED");
    expect(submitted.prosecutionTotal).toBe(81);
    expect(submitted.defenseTotal).toBe(80);
    await assertRevisionHistory(judgeABallotId, ["DRAFT_SAVED", "SUBMITTED"]);
  } finally {
    await context.close();
  }
});

test("scoring Judge owns a separate tied Ballot with equal ranking weight", async ({
  browser,
}) => {
  const context = await authenticatedContext(browser, state.users.judgeB.token);
  try {
    const page = await context.newPage();
    await openAssignedBallot(page);
    await fillScores(page, 8);
    await expect(page.getByText("Tie · 0.5 ballot wins each")).toBeVisible();
    await expect(page.getByText(/P 80 · D 80 · Differential 0/)).toBeVisible();
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await submitVisibleBallot(page);

    const ballot = database
      .prepare(
        'SELECT "id", "lifecycleStatus", "submitted", "prosecutionTotal", "defenseTotal", "winnerTeamId" FROM "Ballot" WHERE "judgeAssignmentId" = ? AND "pairingId" = ?'
      )
      .get("e2e-assignment-judge-b", state.pairing.id) as BallotRow;
    judgeBBallotId = ballot.id;
    expect(ballot.id).not.toBe(judgeABallotId);
    expect(ballot.prosecutionTotal).toBe(80);
    expect(ballot.defenseTotal).toBe(80);
    expect(ballot.winnerTeamId).toBeNull();
    const ballotCount = database
      .prepare('SELECT COUNT(*) AS "count" FROM "Ballot" WHERE "pairingId" = ?')
      .get(state.pairing.id) as { count: number };
    expect(ballotCount.count).toBe(2);
    await assertRevisionHistory(judgeBBallotId, ["DRAFT_SAVED", "SUBMITTED"]);

    const standings = await standingsFor(browser);
    expect(rawWins(standings, state.teams.prosecution.id)).toBe(1.5);
    expect(rawWins(standings, state.teams.defense.id)).toBe(0.5);
  } finally {
    await context.close();
  }
});

test("ADMIN reopens one Ballot and its Judge resubmits without changing the other", async ({
  browser,
}) => {
  const adminContext = await authenticatedContext(browser, state.users.admin.token);
  try {
    const page = await adminContext.newPage();
    await page.goto("/ballot-review");
    const tournamentSelector = page.getByRole("combobox");
    await expect(
      tournamentSelector.locator(`option[value="${state.tournament.id}"]`)
    ).toBeAttached();
    await tournamentSelector.selectOption(state.tournament.id);
    await expect(tournamentSelector).toHaveValue(state.tournament.id);
    const ballotHeading = page.getByText(
      `Round 1 · Room Courtroom 1 · Judge ${state.users.judgeA.name}`
    );
    const ballotCard = ballotHeading.locator(
      "xpath=ancestor::div[contains(@class, 'rounded-2xl')][1]"
    );
    await expect(ballotCard).toBeVisible();
    page.once("dialog", (dialog) =>
      dialog.accept("Browser test reopening correction")
    );
    await ballotCard.getByRole("button", { name: "Reopen for Judge" }).click();
    await expect(page.getByText("Ballot reopened for its assigned Judge.")).toBeVisible();
  } finally {
    await adminContext.close();
  }

  const ballotById = database.prepare(
    'SELECT "id", "lifecycleStatus", "submitted", "prosecutionTotal", "defenseTotal", "winnerTeamId" FROM "Ballot" WHERE "id" = ?'
  );
  const reopened = ballotById.get(judgeABallotId) as BallotRow;
  const untouched = ballotById.get(judgeBBallotId) as BallotRow;
  expect(reopened.lifecycleStatus).toBe("REOPENED");
  expect(reopened.submitted).toBe(0);
  expect(untouched.lifecycleStatus).toBe("SUBMITTED");
  expect(untouched.prosecutionTotal).toBe(80);
  expect(untouched.defenseTotal).toBe(80);

  const reopenedStandings = await standingsFor(browser);
  expect(rawWins(reopenedStandings, state.teams.prosecution.id)).toBe(0.5);
  expect(rawWins(reopenedStandings, state.teams.defense.id)).toBe(0.5);

  const judgeContext = await authenticatedContext(browser, state.users.judgeA.token);
  try {
    const page = await judgeContext.newPage();
    await openAssignedBallot(page);
    await expect(page.getByText("This Ballot was reopened by an administrator.")).toBeVisible();
    await page.locator('input[type="number"]').first().fill("10");
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await submitVisibleBallot(page);
  } finally {
    await judgeContext.close();
  }

  const resubmitted = ballotById.get(judgeABallotId) as BallotRow;
  const stillUntouched = ballotById.get(judgeBBallotId) as BallotRow;
  expect(resubmitted.lifecycleStatus).toBe("SUBMITTED");
  expect(resubmitted.prosecutionTotal).toBe(82);
  expect(resubmitted.defenseTotal).toBe(80);
  expect(stillUntouched.lifecycleStatus).toBe("SUBMITTED");
  expect(stillUntouched.prosecutionTotal).toBe(80);
  expect(stillUntouched.defenseTotal).toBe(80);
  await assertRevisionHistory(judgeABallotId, [
    "DRAFT_SAVED",
    "SUBMITTED",
    "REOPENED",
    "REOPENED_SAVED",
    "SUBMITTED",
  ]);
  await assertRevisionHistory(judgeBBallotId, ["DRAFT_SAVED", "SUBMITTED"]);

  const finalStandings = await standingsFor(browser);
  expect(rawWins(finalStandings, state.teams.prosecution.id)).toBe(1.5);
  expect(rawWins(finalStandings, state.teams.defense.id)).toBe(0.5);

  const judgeBContext = await authenticatedContext(browser, state.users.judgeB.token);
  try {
    const page = await judgeBContext.newPage();
    await openAssignedBallot(page);
    await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
    await expect(page.locator('input[type="number"]:enabled')).toHaveCount(0);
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
  } finally {
    await judgeBContext.close();
  }

  for (const token of [state.invalidSessionToken, state.expiredSessionToken]) {
    const context: BrowserContext = await authenticatedContext(browser, token);
    try {
      const page = await context.newPage();
      await page.goto("/judge");
      await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Judge Portal" })).toBeVisible();
    } finally {
      await context.close();
    }
  }
});
