import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

// Runs after judge-ballot-smoke.spec.ts (alphabetical, single worker). It only
// writes Judge A's Round 4 Ballot, which the runner's final database
// verification does not inspect; Round 1 is read only (already submitted).

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");
const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;

type SavedScore = Readonly<{
  side: "P" | "D";
  category: string;
  slot: number | null;
  value: number;
  comment: string | null;
}>;
type SavedBallot = Readonly<{
  lifecycleStatus: string;
  scores: SavedScore[];
  generalComments: string | null;
  awardNominations: ReadonlyArray<{
    category: string;
    side: string;
    rank: number;
    studentName: string;
  }>;
}>;

const desktop = { width: 1280, height: 900 };
const mobile = { width: 390, height: 844 };

async function judgePage(browser: Browser, viewport = desktop) {
  const context = await browser.newContext({ viewport });
  await context.addCookies([
    {
      name: state.cookieName,
      value: state.users.judgeA.token,
      url: state.baseURL,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  return { context, page: await context.newPage() };
}

async function openRound(page: Page, round: 1 | 4) {
  await page.goto("/judge");
  await expect(page.getByRole("heading", { name: "Judge Portal" })).toBeVisible({ timeout: 15000 });
  const tournamentSelector = page.locator("#judge-tournament");
  if (await tournamentSelector.count()) await tournamentSelector.selectOption(state.tournament.id);
  await page.getByRole("button", { name: new RegExp(`Round ${round}`) }).click();
  await expect(page.getByRole("heading", { name: `Round ${round} Ballot` })).toBeVisible();
}

async function savedBallot(page: Page, pairingId: string) {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/judge/ballots?pairingId=${encodeURIComponent(id)}`, {
      cache: "no-store",
      credentials: "same-origin",
    });
    return (await response.json()) as { ballot: SavedBallot | null; revisionNumber?: number };
  }, pairingId);
}

function scoreKey(score: Pick<SavedScore, "side" | "category" | "slot">) {
  return `${score.side}:${score.category}:${score.slot ?? "none"}`;
}

// Compares every printed score row with the server's saved Ballot.
async function expectRecordMatchesSaved(page: Page, ballot: SavedBallot) {
  const record = page.locator("[data-ballot-print-record]");
  const rows = record.locator("[data-print-score-key]");
  await expect(rows).toHaveCount(20);
  const saved = new Map(ballot.scores.map((score) => [scoreKey(score), score]));
  for (let index = 0; index < 20; index += 1) {
    const row = rows.nth(index);
    const key = (await row.getAttribute("data-print-score-key"))!;
    const cell = row.locator("[data-print-score-state]");
    const score = saved.get(key);
    if (score) {
      await expect(cell).toHaveAttribute("data-print-score-state", "scored");
      await expect(cell).toHaveText(String(score.value));
      if (score.comment) await expect(row.locator(".ballot-print-comment")).toHaveText(score.comment);
    } else {
      await expect(cell).toHaveAttribute("data-print-score-state", "not-scored");
      await expect(cell).toHaveText("Not scored");
    }
  }
  for (const award of ballot.awardNominations) {
    const row = record.locator(`[data-print-award-key="${award.category}:${award.rank}"]`);
    await expect(row).toContainText(award.side);
    await expect(row).toContainText(award.studentName);
  }
  if (ballot.generalComments) {
    await expect(record.locator("[data-print-general-comments]")).toHaveText(ballot.generalComments);
  }
}

test.describe.configure({ mode: "serial" });

// judge-ballot-smoke removes Judge A's Round 4 assignment. Re-create it through
// the real ADMIN API so these tests own a fresh Round 4 Ballot.
test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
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
  try {
    const page = await context.newPage();
    await page.goto("/");
    const result = await page.evaluate(
      async (body) => {
        const me = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" });
        const { csrfToken } = (await me.json()) as { csrfToken?: string };
        const response = await fetch("/api/judge-assignments", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "x-numt-csrf": csrfToken ?? "" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      },
      { judgeId: `${state.fixtureId}-judge-a`, pairingId: state.additionalPairing.id, position: "PRESIDING" }
    );
    // 409 means the seeded assignment still exists (spec run on its own).
    expect([200, 201, 409], JSON.stringify(result.body)).toContain(result.status);

    // A Defense member whose stated preference is Witness, so award pickers can
    // be checked across both teams and against preferred role.
    const member = await page.evaluate(
      async (body) => {
        const me = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" });
        const { csrfToken } = (await me.json()) as { csrfToken?: string };
        const response = await fetch("/api/team-members", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "x-numt-csrf": csrfToken ?? "" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      },
      { teamId: state.teams.defense.id, name: "Defense Witness Member", preferredRole: "Witness" }
    );
    expect(member.status, JSON.stringify(member.body)).toBe(200);
  } finally {
    await context.close();
  }
});

test("Judge Ballot shows roster participants beside the matching score fields", async ({ browser }) => {
  const { context, page } = await judgePage(browser);
  try {
    await openRound(page, 1);
    await expect(page.locator('[data-participant-for="P:opening:none"]')).toHaveText("Browser Test Student");
    await expect(page.locator('[data-participant-for="P:opening:none"]')).toHaveAttribute("data-participant-state", "assigned");
    await expect(page.locator('[data-participant-for="D:opening:none"]')).toHaveText("Unassigned participant");
    // Only Prosecution roles can show the Prosecution team's member.
    const assignedKeys = await page
      .locator('[data-participant-state="assigned"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-participant-for")));
    expect(assignedKeys.length).toBeGreaterThan(0);
    for (const key of assignedKeys) expect(key?.startsWith("P:")).toBe(true);
    await expect(page.locator("[data-participant-for]")).toHaveCount(20);
  } finally {
    await context.close();
  }
});

for (const [name, viewport] of [["desktop", desktop], ["mobile", mobile]] as const) {
  test(`Judge Portal ${name}: landing → round → full-width Ballot → back, refresh, and history`, async ({ browser }, testInfo) => {
    const { context, page } = await judgePage(browser, viewport);
    try {
      await page.goto(`/judge?tournamentId=${encodeURIComponent(state.tournament.id)}`);
      await expect(page.getByRole("heading", { name: "Judge Portal" })).toBeVisible({ timeout: 15000 });
      await expect(page.getByRole("heading", { name: "Rounds" })).toBeVisible();
      // Every tournament round is listed; unassigned rounds say so.
      for (const round of [1, 2, 3, 4]) {
        await expect(page.locator(`[data-round-group="round-${round}"]`)).toBeVisible();
      }
      await expect(page.locator('[data-round-group="round-2"]')).toContainText("No assignment");
      await expect(page.locator('[data-round-group="round-3"]')).toContainText("No assignment");
      await expect(page.locator('[data-round-group="round-1"]')).toContainText(/Not started|Draft|Submitted|Reopened/);
      await expect(page.locator('[data-round-group="round-1"]')).toContainText(/Open Ballot|View Ballot/);
      await testInfo.attach(`judge-portal-landing-${name}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

      await page.getByRole("button", { name: /Round 4/ }).click();
      await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`pairingId=${state.additionalPairing.id}$`));
      // Full-width Ballot: no pairing sidebar, no portal header.
      await expect(page.locator("aside")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Judge Portal" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Round 1/ })).toHaveCount(0);
      const form = await page.locator("form").boundingBox();
      const main = await page.locator("main").boundingBox();
      expect(form!.width).toBeGreaterThan(main!.width * (name === "desktop" ? 0.75 : 0.85));
      await testInfo.attach(`judge-ballot-full-width-${name}`, { body: await page.screenshot({ fullPage: false }), contentType: "image/png" });

      // Refresh reopens the same Ballot.
      await page.reload();
      await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible({ timeout: 15000 });

      // Back to Judge Portal returns to the landing page.
      await page.locator("[data-back-to-portal]").click();
      await expect(page.getByRole("heading", { name: "Rounds" })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`tournamentId=${state.tournament.id}$`));

      // Browser Forward reopens it; browser Back returns to the portal.
      await page.goForward();
      await expect(page.getByRole("heading", { name: "Round 4 Ballot" })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("heading", { name: "Rounds" })).toBeVisible();
      await expect(page.locator("[data-back-to-portal]")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

for (const [name, viewport] of [["desktop", desktop], ["mobile", mobile]] as const) {
  test(`Judge Ballot ${name} layout keeps witness blocks aligned with Opening Statement`, async ({ browser }, testInfo) => {
    const { context, page } = await judgePage(browser, viewport);
    try {
      await openRound(page, 4);
      for (const side of ["P", "D"] as const) {
        const block = page.locator(`[data-witness-block="${side}:1"]`);
        const styles = await block.evaluate((node) => {
          const computed = getComputedStyle(node);
          return { borderLeft: computed.borderLeftWidth, paddingLeft: computed.paddingLeft };
        });
        expect(styles).toEqual({ borderLeft: "0px", paddingLeft: "0px" });
        const openingBox = await page.locator(`[data-score-field="${side}:opening:none"]`).boundingBox();
        const blockBox = await block.boundingBox();
        const firstFieldBox = await block.locator("[data-score-field]").first().boundingBox();
        expect(Math.abs(blockBox!.x - openingBox!.x)).toBeLessThan(1);
        expect(Math.abs(firstFieldBox!.x - openingBox!.x)).toBeLessThan(1);
      }
      const sheets = { P: await page.locator('[data-score-sheet="P"]').boundingBox(), D: await page.locator('[data-score-sheet="D"]').boundingBox() };
      if (name === "desktop") {
        expect(Math.abs(sheets.P!.y - sheets.D!.y)).toBeLessThan(1);
        expect(sheets.D!.x).toBeGreaterThan(sheets.P!.x + sheets.P!.width - 1);
        expect(Math.abs(sheets.P!.width - sheets.D!.width)).toBeLessThan(1);
      } else {
        expect(sheets.D!.y).toBeGreaterThan(sheets.P!.y + sheets.P!.height - 1);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await expect(page.locator("[data-score-field]")).toHaveCount(20);
      await testInfo.attach(`judge-ballot-${name}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    } finally {
      await context.close();
    }
  });
}

test("Judge Ballot comments grow with typed, pasted, and reopened text without inner scrolling", async ({ browser }) => {
  const { context, page } = await judgePage(browser);
  try {
    await openRound(page, 4);
    // A per-score comment is stored with its score, so give the field a score.
    await page.locator('input[data-score-key="P:opening:none"]').fill("8");
    const comment = page.locator('textarea[data-score-comment-key="P:opening:none"]');
    await comment.fill("");
    const compact = (await comment.boundingBox())!.height;
    const typed = Array.from({ length: 6 }, (_, line) => `Typed line ${line + 1}`).join("\n");
    await comment.fill(typed);
    const grown = (await comment.boundingBox())!.height;
    expect(grown).toBeGreaterThan(compact + 40);
    expect(await comment.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);

    // Caret stays where the Judge is typing.
    await comment.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(5, 5));
    await page.keyboard.type("X");
    await expect(comment).toHaveValue(`TypedX${typed.slice(5)}`);
    expect(await comment.evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(6);

    const pasted = Array.from({ length: 30 }, (_, line) => `Pasted feedback paragraph ${line + 1} with enough words to wrap on narrow screens.`).join("\n");
    await comment.fill(pasted);
    expect(await comment.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
    expect((await comment.boundingBox())!.height).toBeGreaterThan(grown);

    const general = page.locator("#judge-comments");
    await general.fill(Array.from({ length: 20 }, (_, line) => `General line ${line + 1}`).join("\n"));
    expect(await general.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();

    // A reopened Ballot sizes saved comments immediately.
    await page.reload();
    await openRound(page, 4);
    await expect(comment).toHaveValue(pasted);
    expect(await comment.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
    expect((await comment.boundingBox())!.height).toBeGreaterThan(grown);
    expect(await general.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  } finally {
    await context.close();
  }
});

test("printed Judge Ballot contains every saved score, zero vs unscored, awards, and full comments", async ({ browser }, testInfo) => {
  const { context, page } = await judgePage(browser);
  try {
    await openRound(page, 4);
    const scores = page.locator('input[type="number"]');
    await expect(scores).toHaveCount(20);
    const unfilledKey = await scores.nth(5).getAttribute("data-score-key");
    const zeroKey = await scores.nth(1).getAttribute("data-score-key");
    for (let index = 0; index < 20; index += 1) {
      await scores.nth(index).fill(index === 5 ? "" : index === 1 ? "0" : String(6 + (index % 4)));
    }
    await page.locator('textarea[data-score-comment-key="P:opening:none"]').fill("Strong roadmap.\nGood eye contact.");
    // Both award pickers list the complete rosters of both teams, with the
    // team shown, regardless of preferred role.
    const prosecutionLabel = `Browser Test Student — Team ${state.teams.prosecution.teamNumber} · Prosecution`;
    const defenseLabel = `Defense Witness Member — Team ${state.teams.defense.teamNumber} · Defense`;
    for (const picker of ["attorney rank 1 student name", "witness rank 1 student name"]) {
      const options = await page.getByLabel(picker).locator("option").allTextContents();
      expect(options).toEqual(["Select student", prosecutionLabel, defenseLabel]);
    }
    // Choosing a student fills in (and locks) the side.
    await page.getByLabel("attorney rank 1 student name").selectOption({ label: prosecutionLabel });
    await expect(page.getByLabel("attorney rank 1 side")).toHaveValue("P");
    await expect(page.getByLabel("attorney rank 1 side")).toBeDisabled();
    // The Witness-preferred Defense member is an attorney candidate.
    await page.getByLabel("attorney rank 2 student name").selectOption({ label: defenseLabel });
    await expect(page.getByLabel("attorney rank 2 side")).toHaveValue("D");
    // No duplicate within a category: rank 3 no longer offers either chosen student.
    expect(await page.getByLabel("attorney rank 3 student name").locator("option").allTextContents()).toEqual(["Select student"]);
    // No cross-category exclusion: the Attorney-preferred member can be a witness.
    await page.getByLabel("witness rank 2 student name").selectOption({ label: prosecutionLabel });
    await expect(page.getByLabel("witness rank 2 side")).toHaveValue("P");
    const general = Array.from({ length: 14 }, (_, line) => `General comment line ${line + 1}: detailed feedback.`).join("\n");
    await page.locator("#judge-comments").fill(general);
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();

    await page.reload();
    await openRound(page, 4);
    const record = page.locator("[data-ballot-print-record]");
    await expect(record).toHaveCount(0);
    await page.emulateMedia({ media: "print" });
    await expect(record).toBeVisible();
    await expect(page.locator("form")).toBeHidden();
    await expect(record.locator("[data-print-status]")).toHaveText(/^Draft · revision \d+$/);
    await expect(record.locator("[data-print-unsaved]")).toHaveCount(0);

    const saved = await savedBallot(page, state.additionalPairing.id);
    expect(saved.ballot?.scores).toHaveLength(19);
    await expectRecordMatchesSaved(page, saved.ballot!);
    await expect(record.locator(`[data-print-score-key="${zeroKey}"] [data-print-score-state]`)).toHaveText("0");
    await expect(record.locator(`[data-print-score-key="${zeroKey}"] [data-print-score-state]`)).toHaveAttribute("data-print-score-state", "scored");
    await expect(record.locator(`[data-print-score-key="${unfilledKey}"] [data-print-score-state]`)).toHaveText("Not scored");
    await expect(record.locator('[data-print-award-key="attorney:1"]')).toContainText("Browser Test Student");
    await expect(record.locator('[data-print-award-key="attorney:2"]')).toContainText("Defense Witness Member");
    await expect(record.locator('[data-print-award-key="witness:2"]')).toContainText("Browser Test Student");
    await expect(record.locator('[data-print-award-key="attorney:3"]')).toContainText("Not ranked");
    await expect(record.locator("[data-print-general-comments]")).toHaveText(general);
    await expect(record).toContainText("General comment line 14: detailed feedback.");
    await expect(record).toContainText("Courtroom 4");
    await expect(record).toContainText(`Team ${state.teams.prosecution.teamNumber}`);

    await page.pdf({ path: testInfo.outputPath("judge-ballot-draft.pdf"), format: "Letter", printBackground: true });
    await testInfo.attach("judge-ballot-print-draft", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    // Unsaved edits are labelled, never presented as the saved Ballot.
    await page.emulateMedia({ media: "screen" });
    await scores.nth(5).fill("4");
    await page.emulateMedia({ media: "print" });
    await expect(record.locator("[data-print-unsaved]")).toBeVisible();
    await page.emulateMedia({ media: "screen" });
    await scores.nth(5).fill("");
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("printed record of submitted Ballots matches the saved, locked Ballot", async ({ browser }, testInfo) => {
  const { context, page } = await judgePage(browser);
  try {
    // Round 1 was submitted by the smoke suite: read only here.
    await openRound(page, 1);
    await page.emulateMedia({ media: "print" });
    const record = page.locator("[data-ballot-print-record]");
    await expect(record.locator("[data-print-status]")).toHaveText(/^Submitted · revision \d+$/);
    const roundOne = await savedBallot(page, state.pairing.id);
    expect(roundOne.ballot?.lifecycleStatus).toBe("SUBMITTED");
    await expectRecordMatchesSaved(page, roundOne.ballot!);
    await expect(record.locator('[data-print-total="P"]')).toHaveText("82");
    await expect(record.locator('[data-print-total="D"]')).toHaveText("80");

    // Submit Round 4 and confirm the locked Ballot prints the same values.
    await page.emulateMedia({ media: "screen" });
    await openRound(page, 4);
    await page.locator('input[data-score-key]').nth(5).fill("7");
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await page.getByRole("button", { name: "Review & Submit" }).click();
    const dialog = page.getByRole("dialog", { name: "Submit this Ballot?" });
    await dialog.getByRole("button", { name: "Submit Ballot" }).click();
    await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
    await page.reload();
    await openRound(page, 4);
    await expect(page.locator('input[type="number"]:enabled')).toHaveCount(0);
    await page.emulateMedia({ media: "print" });
    await expect(record.locator("[data-print-status]")).toHaveText(/^Submitted · revision \d+$/);
    const roundFour = await savedBallot(page, state.additionalPairing.id);
    expect(roundFour.ballot?.lifecycleStatus).toBe("SUBMITTED");
    expect(roundFour.ballot?.scores).toHaveLength(20);
    await expectRecordMatchesSaved(page, roundFour.ballot!);
    await page.pdf({ path: testInfo.outputPath("judge-ballot-submitted.pdf"), format: "Letter", printBackground: true });
  } finally {
    await context.close();
  }
});

test("signed-out visitors never receive a Ballot print record", async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto("/judge");
    await expect(page.getByText("Sign in with your verified email to view assigned Pairings.")).toBeVisible({ timeout: 15000 });
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("[data-ballot-print-record]")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Ballot$/ })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
