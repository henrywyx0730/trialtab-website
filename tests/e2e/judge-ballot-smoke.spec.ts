import { readFileSync } from "node:fs";

import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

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

async function browserRequestStatus(page: Page, path: string) {
  return page.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, {
      cache: "no-store",
      credentials: "same-origin",
    });
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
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

test.describe.configure({ mode: "serial" });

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
      .getByLabel("Prosecution Opening Statement comments")
      .fill("Judge A opening feedback");
    await expect(page.getByText("Prosecution wins")).toBeVisible();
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
    await expect(page.locator('input[type="number"]').first()).toHaveValue("9");
    await expect(
      page.getByLabel("Prosecution Opening Statement comments")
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
      .getByLabel("Prosecution Opening Statement comments")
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
      page.getByLabel("Prosecution Opening Statement comments")
    ).toHaveValue("Judge A opening feedback");
    await page.locator('input[type="number"]').first().fill("10");
    await page
      .getByLabel("Prosecution Opening Statement comments")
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
      await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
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
    const tournamentSelector = page.getByLabel("Tournament");
    await tournamentSelector.selectOption(state.sixBySix.tournament.id);
    await page.getByRole("button", { name: /Round 1/ }).click();
    await expect(
      page.getByRole("heading", { name: "Round 1 Ballot" })
    ).toBeVisible();

    const scoreInputs = page.locator('input[type="number"]');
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
