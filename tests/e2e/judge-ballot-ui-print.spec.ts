import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";

import { readNestedZip } from "../feedback-archive-test-utils";
import { compactText, extractPdfPages } from "./support/pdf-text";
import type { BrowserTestState } from "./support/seed";

// Runs after judge-ballot-smoke.spec.ts (alphabetical, single worker). It only
// writes Judge A's Round 4 Ballot, which the runner's final database
// verification does not inspect; Round 1 is read only (already submitted).
// Feedback PDFs are inspected through their extractable text, never through
// CSS visibility alone.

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

async function adminPage(browser: Browser) {
  const context = await browser.newContext({ viewport: desktop });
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
  return { context, page: await context.newPage() };
}

// Saves the PDF Chromium produces for the current print view and returns its
// extractable text: what a recipient could select, search, or copy.
async function feedbackPdf(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.pdf`);
  const pdf = await page.pdf({ path, format: "Letter", printBackground: true });
  await testInfo.attach(name, { body: pdf, contentType: "application/pdf" });
  const pages = extractPdfPages(pdf);
  return { pages, text: pages.join("\n"), compact: compactText(pages.join("")) };
}

// Labels that legitimately contain numerals in a feedback document.
function allowedNumerals(extra: readonly string[] = []) {
  return [
    state.tournament.name,
    `Team ${state.teams.prosecution.teamNumber}`,
    `Team ${state.teams.defense.teamNumber}`,
    "Round 1",
    "Round 4",
    "Witness 1",
    "Witness 2",
    ...extra,
  ].sort((a, b) => b.length - a.length);
}

// No score, total, differential, rank, or award text may be extractable from
// the PDF. Chromium splits text into short positioned runs, so every check runs
// on whitespace-free text (stricter: "T otal" is still caught). Numerals are
// allowed only inside known labels and comment text.
function expectNoConfidentialText(text: string, extraAllowed: readonly string[] = []) {
  const compact = compactText(text);
  let remaining = compact;
  for (const allowed of allowedNumerals(extraAllowed).map(compactText).sort((a, b) => b.length - a.length)) {
    remaining = remaining.split(allowed).join("|");
  }
  const leaked = [...remaining.matchAll(/.{0,30}\d.{0,30}/g)].map((match) => match[0]);
  expect(leaked, "PDF text contains a numeral outside allowed labels").toEqual([]);
  for (const pattern of [/score/i, /total/i, /individualawards/i, /outstanding/i, /rank/i, /(prosecution|defense)wins/i, /differential/i, /margin/i, /winner/i, /result/i]) {
    expect(compact, `PDF text matches ${pattern}`).not.toMatch(pattern);
  }
}

// Direct printing of an administrative page: the PDF holds only the notice.
// The whole administrative interface (scores, totals, winners, margins,
// General Comments preview) is absent from the rendered pages and the text.
async function expectDirectPrintBlocked(page: Page, testInfo: TestInfo, name: string) {
  await page.emulateMedia({ media: "print" });
  const record = page.locator("[data-ballot-print-record]");
  await expect(record).toHaveCount(1);
  await expect(record).toHaveAttribute("data-admin-print-notice", "");
  await expect(record).toHaveText(`TrialTab${ADMINISTRATIVE_NOTICE}`);
  await expect(page.locator("main")).toBeHidden();
  const pdf = await feedbackPdf(page, testInfo, name);
  expect(pdf.pages).toHaveLength(1);
  expect(pdf.compact).toBe(compactText(`TrialTab ${ADMINISTRATIVE_NOTICE}`));
  expectNoConfidentialText(pdf.text);
  for (const forbidden of ["Ballot Review", "Winner", "Margin", "π", "Δ", "DEFENSE-ONLY", "Strong roadmap", "GENERAL-BOTH-TEAMS", "Presiding Judge"]) {
    expectLacksCompact(pdf.compact, forbidden);
  }
  await page.emulateMedia({ media: "screen" });
}

function expectContainsCompact(compact: string, expected: string) {
  expect(compact.includes(compactText(expected)), `PDF text is missing: ${expected.slice(0, 60)}`).toBe(true);
}

function expectLacksCompact(compact: string, forbidden: string) {
  expect(compact.includes(compactText(forbidden)), `PDF text leaked: ${forbidden.slice(0, 60)}`).toBe(false);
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
    await expect.poll(() => shownParticipant(page, "P:opening:none")).toBe("Browser Test Student");
    await expect(page.locator('[data-participant-for="P:opening:none"]')).toHaveAttribute("data-participant-state", "assigned");
    await expect.poll(() => shownParticipant(page, "D:opening:none")).toBe("Unassigned participant");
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

// The Judge Ballot follows the trial: π Opening, Δ Opening, π Case-in-Chief,
// Δ Case-in-Chief, π Closing, Δ Closing, then Individual Awards and General
// Comments, one full-width section after another on every screen size.
const TRIAL_SECTIONS = [
  ["P:opening", "π Plaintiff — Opening Statement"],
  ["D:opening", "Δ Defense — Opening Statement"],
  ["P:case_in_chief", "π Plaintiff — Case-in-Chief"],
  ["D:case_in_chief", "Δ Defense — Case-in-Chief"],
  ["P:closing", "π Plaintiff — Closing Argument"],
  ["D:closing", "Δ Defense — Closing Argument"],
] as const;

// Directing Attorney, Witness on Direct, Crossing Attorney (opposing team's
// score), Witness on Cross.
function witnessKeys(side: "P" | "D", slot: number) {
  const opposing = side === "P" ? "D" : "P";
  return [`${side}:direct_exam:${slot}`, `${side}:witness_direct:${slot}`, `${opposing}:cross_exam:${slot}`, `${side}:witness_cross:${slot}`];
}

for (const [name, viewport] of [["desktop", desktop], ["mobile", mobile]] as const) {
  test(`Judge Ballot ${name} layout follows the trial sequence in one full-width column`, async ({ browser }, testInfo) => {
    const { context, page } = await judgePage(browser, viewport);
    try {
      await openRound(page, 4);
      const order = await page
        .locator("[data-trial-section]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-trial-section")));
      expect(order).toEqual([...TRIAL_SECTIONS.map(([id]) => id), "awards", "general-comments"]);
      for (const [id, heading] of TRIAL_SECTIONS) {
        await expect(page.locator(`[data-trial-section="${id}"]`).getByRole("heading", { level: 2 })).toHaveText(heading);
      }
      await expect(page.locator('[data-trial-section="general-comments"]').getByRole("heading", { level: 2 })).toHaveText("General Comments");

      // Each section spans the Ballot's full width, stacked top to bottom.
      const form = (await page.locator("form[data-confidential-scoring]").boundingBox())!;
      const boxes = [];
      for (const id of order) boxes.push((await page.locator(`[data-trial-section="${id}"]`).boundingBox())!);
      for (const [index, box] of boxes.entries()) {
        expect(Math.abs(box.x - form.x), order[index]!).toBeLessThan(1);
        expect(Math.abs(box.width - form.width), order[index]!).toBeLessThan(1);
        if (index > 0) expect(box.y, order[index]!).toBeGreaterThanOrEqual(boxes[index - 1]!.y + boxes[index - 1]!.height - 1);
      }

      // Opening and Closing hold only their own side's field.
      for (const side of ["P", "D"] as const) {
        for (const phase of ["opening", "closing"] as const) {
          const keys = await page
            .locator(`[data-trial-section="${side}:${phase}"] [data-score-field]`)
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-score-field")));
          expect(keys).toEqual([`${side}:${phase}:none`]);
        }
        // Case-in-Chief: Witness 1 and Witness 2 groups in trial order.
        const caseInChief = page.locator(`[data-trial-section="${side}:case_in_chief"]`);
        await expect(caseInChief.locator("[data-witness-block]")).toHaveCount(2);
        for (const slot of [1, 2]) {
          const block = caseInChief.locator(`[data-witness-block="${side}:${slot}"]`);
          await expect(block.locator("legend")).toHaveText(`${side === "P" ? "Plaintiff" : "Defense"} Witness ${slot}`);
          const keys = await block
            .locator("[data-score-field]")
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-score-field")));
          expect(keys).toEqual(witnessKeys(side, slot));
          const fieldBoxes = [];
          for (const key of keys) fieldBoxes.push((await block.locator(`[data-score-field="${key}"]`).boundingBox())!);
          if (name === "desktop") {
            // Row 1: direct examination; row 2: cross-examination.
            expect(Math.abs(fieldBoxes[0]!.y - fieldBoxes[1]!.y)).toBeLessThan(1);
            expect(Math.abs(fieldBoxes[2]!.y - fieldBoxes[3]!.y)).toBeLessThan(1);
            expect(fieldBoxes[2]!.y).toBeGreaterThan(fieldBoxes[0]!.y + fieldBoxes[0]!.height - 1);
          } else {
            for (let index = 1; index < 4; index += 1) {
              expect(fieldBoxes[index]!.y).toBeGreaterThan(fieldBoxes[index - 1]!.y + fieldBoxes[index - 1]!.height - 1);
            }
          }
        }
      }

      // Opening and Closing: participant and score share one row (about 2:1,
      // equal heights) with Comments full width underneath; a phone stacks
      // all three.
      for (const key of ["P:opening:none", "D:opening:none", "P:closing:none", "D:closing:none"]) {
        const field = page.locator(`[data-score-field="${key}"]`);
        await expect(field).toHaveAttribute("data-score-layout", "row");
        await expect(field.locator("[data-score-part=participant] > span").first()).toHaveText("Participant");
        await expect(field.locator("[data-score-part=score] label")).toHaveText("Score");
        const participant = (await field.locator(`select[data-participant-for="${key}"]`).boundingBox())!;
        const score = (await field.locator(`input[data-score-key="${key}"]`).boundingBox())!;
        const comment = (await field.locator(`textarea[data-score-comment-key="${key}"]`).boundingBox())!;
        const whole = (await field.boundingBox())!;
        expect(Math.abs(participant.height - score.height), key).toBeLessThan(1);
        expect(Math.abs(comment.x - whole.x), key).toBeLessThan(1);
        expect(Math.abs(comment.width - whole.width), key).toBeLessThan(1);
        if (name === "desktop") {
          expect(Math.abs(participant.y - score.y), key).toBeLessThan(1);
          expect(score.x, key).toBeGreaterThan(participant.x + participant.width);
          const ratio = participant.width / score.width;
          expect(ratio, key).toBeGreaterThan(1.8);
          expect(ratio, key).toBeLessThan(2.2);
          expect(Math.abs(score.x + score.width - (whole.x + whole.width)), key).toBeLessThan(1);
          expect(comment.y, key).toBeGreaterThan(score.y + score.height);
        } else {
          expect(score.y, key).toBeGreaterThan(participant.y + participant.height);
          expect(comment.y, key).toBeGreaterThan(score.y + score.height);
          expect(Math.abs(score.width - participant.width), key).toBeLessThan(1);
        }
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await expect(page.locator("[data-score-field]")).toHaveCount(20);
      await testInfo.attach(`judge-ballot-${name}`, {
        body: await page.screenshot({ fullPage: true, path: `test-results/judge-ballot-trial-sequence-${name}.png` }),
        contentType: "image/png",
      });
    } finally {
      await context.close();
    }
  });
}

test("trial-sequence grouping never changes which team receives a score", async ({ browser }) => {
  const { context, page } = await judgePage(browser);
  try {
    await openRound(page, 4);
    const total = (side: "P" | "D") =>
      page.locator(`[data-side-total="${side}"] strong`).textContent().then(Number);
    // Inside the π Case-in-Chief, Witness 1, typed by position on screen.
    const block = page.locator('[data-trial-section="P:case_in_chief"] [data-witness-block="P:1"]');
    const inputs = block.locator("input[data-score-key]");
    await expect(inputs).toHaveCount(4);
    for (let index = 0; index < 4; index += 1) await inputs.nth(index).fill("");
    const before = { P: await total("P"), D: await total("D") };
    const accessibleNames = [
      "Plaintiff Directing Attorney score for Plaintiff Witness 1",
      "Plaintiff Witness on Direct score for Plaintiff Witness 1",
      "Defense Crossing Attorney score for Plaintiff Witness 1",
      "Plaintiff Witness on Cross score for Plaintiff Witness 1",
    ];
    const typed = ["7", "8", "6", "9"];
    for (let index = 0; index < 4; index += 1) {
      await expect(inputs.nth(index)).toHaveAccessibleName(accessibleNames[index]!);
      await inputs.nth(index).fill(typed[index]!);
    }
    await expect(block.locator('[data-score-field="D:cross_exam:1"]')).toContainText("Δ Defense score");
    // The Crossing Attorney's 6 counts for Δ Defense; the other three for π.
    await expect.poll(() => total("P")).toBe(before.P + 7 + 8 + 9);
    await expect.poll(() => total("D")).toBe(before.D + 6);

    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    const saved = await savedBallot(page, state.additionalPairing.id);
    const value = (side: string, category: string) =>
      saved.ballot?.scores.find((score) => score.side === side && score.category === category && score.slot === 1)?.value;
    expect(value("P", "direct_exam")).toBe(7);
    expect(value("P", "witness_direct")).toBe(8);
    expect(value("D", "cross_exam")).toBe(6);
    expect(value("P", "witness_cross")).toBe(9);
    expect(value("P", "cross_exam")).not.toBe(6);
  } finally {
    await context.close();
  }
});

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

const ADMINISTRATIVE_NOTICE =
  "This administrative page is not printable. Use Feedback PDF to generate a confidential team-specific feedback report.";
const longFeedback = Array.from(
  { length: 45 },
  (_, line) => `Feedback paragraph ${line + 1}: steady foundation, clear transitions, and confident delivery.`
).join("\n");
const chineseFeedback = "开场陈述很有说服力，逻辑清晰。\n建议：放慢语速！\n\nMixed 中英文 feedback — “quotes” & (parentheses).";
const generalFeedback = "GENERAL-BOTH-TEAMS: both teams were well prepared.\n双方表现都很好。";
const longLines = Array.from({ length: 45 }, (_, line) => `Feedback paragraph ${line + 1}:`);

test("Judge feedback PDF omits scores and awards, keeps every comment, and isolates each team", async ({ browser }, testInfo) => {
  const { context, page } = await judgePage(browser);
  try {
    await openRound(page, 4);
    const scores = page.locator('input[data-score-key]');
    await expect(scores).toHaveCount(20);
    // Distinctive scores, including 10 and 0, so any leak is detectable.
    const values = new Map<string, string>();
    for (let index = 0; index < 20; index += 1) {
      const value = String((index * 7 + 3) % 11);
      await scores.nth(index).fill(value);
      values.set((await scores.nth(index).getAttribute("data-score-key"))!, value);
    }
    const comments = {
      "P:opening:none": "Strong roadmap.\nGood eye contact.",
      "P:direct_exam:1": longFeedback,
      "P:witness_direct:1": chineseFeedback,
      "D:opening:none": "DEFENSE-ONLY opening feedback.",
      "D:cross_exam:1": "DEFENSE-ONLY cross of the prosecution witness.",
    } as const;
    for (const [key, comment] of Object.entries(comments)) {
      await page.locator(`textarea[data-score-comment-key="${key}"]`).fill(comment);
    }
    await page.locator('textarea[data-score-comment-key="P:closing:none"]').fill("");
    const prosecutionLabel = `Browser Test Student — Team ${state.teams.prosecution.teamNumber} · π Plaintiff`;
    const defenseLabel = `Defense Witness Member — Team ${state.teams.defense.teamNumber} · Δ Defense`;
    await page.getByLabel("attorney rank 1 student name").selectOption({ label: prosecutionLabel });
    await page.getByLabel("attorney rank 2 student name").selectOption({ label: defenseLabel });
    await page.getByLabel("witness rank 1 student name").selectOption({ label: defenseLabel });
    await page.getByLabel("witness rank 2 student name").selectOption({ label: prosecutionLabel });
    await page.locator("#judge-comments").fill(generalFeedback);
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();

    await page.reload();
    await openRound(page, 4);
    // The interactive Ballot keeps scores, totals, and Individual Awards.
    for (const [key, value] of values) {
      await expect(page.locator(`input[data-score-key="${key}"]`), key).toHaveValue(value);
    }
    await expect(page.getByRole("heading", { name: "Individual Awards" })).toBeVisible();
    // One picker per rank; the nomination's side follows the chosen student.
    await expect(page.getByLabel("attorney rank 2 side")).toHaveCount(0);
    await expect(page.getByLabel("attorney rank 2 student name")).toHaveValue("D:Defense Witness Member");
    await expect(page.locator('[data-side-total="P"]')).toContainText("π Plaintiff total");

    const saved = await savedBallot(page, state.additionalPairing.id);
    expect(saved.ballot?.scores).toHaveLength(20);
    expect(saved.ballot?.awardNominations).toHaveLength(4);
    const savedBefore = JSON.stringify(saved.ballot);

    // No recipient chosen: printing yields only an instruction.
    const record = page.locator("[data-ballot-print-record]");
    const printButton = page.getByRole("button", { name: "Print Feedback / Save PDF" });
    await expect(printButton).toBeDisabled();
    await expect(page.getByRole("button", { name: "Print / Save PDF" })).toHaveCount(0);
    await page.emulateMedia({ media: "print" });
    await expect(record).toHaveAttribute("data-feedback-record", "unselected");
    await expect(page.locator("form")).toBeHidden();
    await expect(record).not.toContainText("Strong roadmap");
    const unselected = await feedbackPdf(page, testInfo, "feedback-unselected");
    expect(unselected.compact).not.toContain(compactText("Strong roadmap."));
    expectNoConfidentialText(unselected.text);

    // Prosecution report: only Prosecution comments; General Comments are
    // included by default and excluded here.
    await page.emulateMedia({ media: "screen" });
    await page.getByLabel("Feedback for").selectOption("P");
    await expect(page.getByLabel("Include General Comments")).toBeChecked();
    await page.getByLabel("Include General Comments").uncheck();
    await expect(printButton).toBeEnabled();
    await page.emulateMedia({ media: "print" });
    await expect(record).toHaveAttribute("data-feedback-record", "P");
    await expect(record.locator("[data-feedback-draft]")).toBeVisible();
    // Round 4 has no Round Roster rows (like historical Round 1 Ballots): a
    // neutral placeholder, never a guessed name.
    await expect(record.locator('[data-feedback-participant="assigned"]')).toHaveCount(0);
    await expect(record.locator('[data-feedback-key="P:opening:none"] [data-feedback-participant]')).toHaveText("Participant not recorded");
    await expect(record.locator('[data-feedback-key="P:closing:none"] [data-feedback-comment]')).toHaveText("No written comments.");
    await expect(record.locator("[data-print-general-comments]")).toHaveCount(0);
    const prosecution = await feedbackPdf(page, testInfo, "feedback-prosecution-draft");
    expect(prosecution.pages.length, "long feedback continues onto later pages").toBeGreaterThan(1);
    for (const comment of [comments["P:opening:none"], comments["P:direct_exam:1"], comments["P:witness_direct:1"]]) {
      expectContainsCompact(prosecution.compact, comment);
    }
    expectContainsCompact(prosecution.compact, "Feedback paragraph 45: steady foundation, clear transitions, and confident delivery.");
    for (const forbidden of [comments["D:opening:none"], comments["D:cross_exam:1"], generalFeedback, "Defense Witness Member", "Defense Institute"]) {
      expectLacksCompact(prosecution.compact, forbidden);
    }
    expectNoConfidentialText(prosecution.text, longLines);
    await testInfo.attach("feedback-prosecution-print-view", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    // Defense report with General Comments included again.
    await page.emulateMedia({ media: "screen" });
    await page.getByLabel("Feedback for").selectOption("D");
    await page.getByLabel("Include General Comments").check();
    await page.emulateMedia({ media: "print" });
    await expect(record).toHaveAttribute("data-feedback-record", "D");
    await expect(record.locator("[data-print-general-comments]")).toHaveText(generalFeedback);
    await expect(record.locator('[data-feedback-key="D:opening:none"] [data-feedback-participant]')).toHaveText("Participant not recorded");
    const defense = await feedbackPdf(page, testInfo, "feedback-defense-draft");
    for (const comment of [comments["D:opening:none"], comments["D:cross_exam:1"], generalFeedback]) {
      expectContainsCompact(defense.compact, comment);
    }
    for (const forbidden of ["Strong roadmap.", "Feedback paragraph 1:", "开场陈述", "Browser Test Student", "Defense Witness Member", "Prosecution Academy"]) {
      expectLacksCompact(defense.compact, forbidden);
    }
    expectNoConfidentialText(defense.text);

    // Unsaved edits are labelled, never presented as the saved Ballot.
    await page.emulateMedia({ media: "screen" });
    await page.locator('textarea[data-score-comment-key="D:opening:none"]').fill("Unsaved defense note");
    await page.emulateMedia({ media: "print" });
    await expect(record.locator("[data-print-unsaved]")).toBeVisible();
    await page.emulateMedia({ media: "screen" });
    await page.locator('textarea[data-score-comment-key="D:opening:none"]').fill(comments["D:opening:none"]);
    await expect(page.getByText("Unsaved changes")).toHaveCount(0);

    // Printing wrote nothing.
    expect(JSON.stringify((await savedBallot(page, state.additionalPairing.id)).ballot)).toBe(savedBefore);
  } finally {
    await context.close();
  }
});

test("submitted Ballots print team feedback without scores and stay locked", async ({ browser }, testInfo) => {
  const { context, page } = await judgePage(browser);
  try {
    // Round 1 was submitted by the smoke suite (Prosecution 82, Defense 80): read only here.
    await openRound(page, 1);
    const roundOne = await savedBallot(page, state.pairing.id);
    expect(roundOne.ballot?.lifecycleStatus).toBe("SUBMITTED");
    await expect(page.locator('input[data-score-key]:enabled')).toHaveCount(0);
    await expect(page.locator('input[data-score-key]').first()).not.toHaveValue("");
    await page.getByLabel("Feedback for").selectOption("P");
    await page.emulateMedia({ media: "print" });
    const record = page.locator("[data-ballot-print-record]");
    await expect(record).toHaveAttribute("data-feedback-record", "P");
    await expect(record.locator("[data-feedback-draft]")).toHaveCount(0);
    // Round 1 has a Round Roster assignment for the Prosecution opening.
    await expect(record.locator('[data-feedback-key="P:opening:none"] [data-feedback-participant]')).toHaveText("Browser Test Student");
    await expect(record).not.toContainText("82");
    await expect(record).not.toContainText("80");
    const roundOnePdf = await feedbackPdf(page, testInfo, "feedback-round-1-submitted");
    expectContainsCompact(roundOnePdf.compact, `Round 1 · π · Team ${state.teams.prosecution.teamNumber}`);
    expectContainsCompact(roundOnePdf.compact, "Judge: Presiding Judge");
    expectNoConfidentialText(roundOnePdf.text);
    expect(JSON.stringify((await savedBallot(page, state.pairing.id)).ballot)).toBe(JSON.stringify(roundOne.ballot));

    // Submit Round 4; the locked Ballot prints the same team-only feedback.
    await page.emulateMedia({ media: "screen" });
    await openRound(page, 4);
    await page.getByRole("button", { name: "Review & Submit" }).click();
    const dialog = page.getByRole("dialog", { name: "Submit this Ballot?" });
    await dialog.getByRole("button", { name: "Submit Ballot" }).click();
    await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
    await page.reload();
    await openRound(page, 4);
    await expect(page.locator('input[data-score-key]:enabled')).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Individual Awards" })).toBeVisible();
    const roundFour = await savedBallot(page, state.additionalPairing.id);
    expect(roundFour.ballot?.lifecycleStatus).toBe("SUBMITTED");
    await page.getByLabel("Feedback for").selectOption("P");
    await page.emulateMedia({ media: "print" });
    await expect(record.locator("[data-feedback-draft]")).toHaveCount(0);
    const submitted = await feedbackPdf(page, testInfo, "feedback-prosecution-submitted");
    expectContainsCompact(submitted.compact, longFeedback);
    expectContainsCompact(submitted.compact, chineseFeedback);
    expectLacksCompact(submitted.compact, "DEFENSE-ONLY");
    expectNoConfidentialText(submitted.text, longLines);
    expect(JSON.stringify((await savedBallot(page, state.additionalPairing.id)).ballot)).toBe(JSON.stringify(roundFour.ballot));
  } finally {
    await context.close();
  }
});

test("ADMIN Ballot Review prints recipient-specific feedback from a comments-only source", async ({ browser }, testInfo) => {
  const { context, page } = await adminPage(browser);
  try {
    await page.goto(`/ballot-review?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    const card = page.locator("[data-ballot-id]").filter({ hasText: "Round 4" }).filter({
      has: page.getByRole("button", { name: "Feedback PDF" }),
    });
    await expect(card).toHaveCount(1, { timeout: 15000 });
    // Test A: direct (accidental) printing of Ballot Review. The screen shows
    // confidential scoring; the printed PDF shows only the notice.
    await expect(card).toContainText("π Total");
    await expect(card).toContainText(/Winner: .*Margin/);
    await expectDirectPrintBlocked(page, testInfo, "admin-direct-print-before-feedback");

    const feedbackResponse = page.waitForResponse((response) => response.url().includes("/api/ballots/feedback"));
    await card.getByRole("button", { name: "Feedback PDF" }).click();
    const response = await feedbackResponse;
    expect(response.status()).toBe(200);
    const body = await response.text();
    expect(body).not.toMatch(/"value"|Total|winner|margin|award|Defense Witness Member/i);

    const panel = card.locator("[data-feedback-panel]");
    await expect(panel.getByRole("button", { name: "Print Feedback / Save PDF" })).toBeDisabled();
    await expect(panel.locator("[data-feedback-general-preview]")).toHaveText(generalFeedback);
    await panel.getByLabel("Feedback for").selectOption("D");
    // Included by default; the ADMIN excludes them for this team.
    await expect(panel.getByLabel("Include General Comments")).toBeChecked();
    await panel.getByLabel("Include General Comments").uncheck();
    await page.emulateMedia({ media: "print" });
    const record = page.locator("[data-ballot-print-record]");
    await expect(record).toHaveAttribute("data-feedback-record", "D");
    await expect(record.locator("[data-print-general-comments]")).toHaveCount(0);
    const defense = await feedbackPdf(page, testInfo, "admin-feedback-defense");
    expectContainsCompact(defense.compact, "DEFENSE-ONLY opening feedback.");
    expectContainsCompact(defense.compact, "DEFENSE-ONLY cross of the prosecution witness.");
    expectLacksCompact(defense.compact, "Strong roadmap.");
    expectLacksCompact(defense.compact, "GENERAL-BOTH-TEAMS");
    expectNoConfidentialText(defense.text);

    await page.emulateMedia({ media: "screen" });
    await panel.getByLabel("Feedback for").selectOption("P");
    await panel.getByLabel("Include General Comments").check();
    await page.emulateMedia({ media: "print" });
    await expect(record).toHaveAttribute("data-feedback-record", "P");
    const prosecution = await feedbackPdf(page, testInfo, "admin-feedback-prosecution");
    expectContainsCompact(prosecution.compact, longFeedback);
    expectContainsCompact(prosecution.compact, chineseFeedback);
    expectContainsCompact(prosecution.compact, generalFeedback);
    expectLacksCompact(prosecution.compact, "DEFENSE-ONLY");
    expectNoConfidentialText(prosecution.text, longLines);
    await testInfo.attach("admin-feedback-panel", { body: await page.screenshot({ fullPage: false }), contentType: "image/png" });

    // Closing the panel removes the prepared document: direct printing is
    // blocked again, and the screen is unchanged.
    await page.emulateMedia({ media: "screen" });
    await card.getByRole("button", { name: "Feedback PDF" }).click();
    await expect(card.locator("[data-feedback-panel]")).toHaveCount(0);
    await expect(card).toContainText("π Total");
    await expectDirectPrintBlocked(page, testInfo, "admin-direct-print-after-feedback");

    // A panel that failed to load prepares nothing, so printing stays blocked.
    await page.route("**/api/ballots/feedback*", (route) => route.fulfill({ status: 503, json: { error: "SERVICE_UNAVAILABLE" } }));
    await card.getByRole("button", { name: "Feedback PDF" }).click();
    await expect(card.locator("[data-feedback-panel] [role=alert]")).toBeVisible();
    await expectDirectPrintBlocked(page, testInfo, "admin-direct-print-feedback-error");
    await page.unroute("**/api/ballots/feedback*");
  } finally {
    await context.close();
  }
});

test("ADMIN exports a round's feedback as one ZIP of team ZIPs holding score-free, team-only PDFs", async ({ browser }, testInfo) => {
  const { context, page } = await adminPage(browser);
  try {
    await page.goto(`/ballot-review?tournamentId=${encodeURIComponent(state.tournament.id)}`);
    const exporter = page.locator("[data-round-feedback-export]");
    await expect(exporter.getByRole("heading", { name: "Export Round Feedback" })).toBeVisible({ timeout: 15000 });
    await exporter.getByLabel("Round").selectOption("4");
    await exporter.getByRole("button", { name: "Review Round" }).click();
    // Round 4: Judge A's submitted Ballot → one PDF per recipient team.
    await expect(exporter.locator("[data-round-feedback-summary]")).toHaveText("Round 4: 1 submitted Ballot → 2 feedback PDFs in 2 team ZIPs");
    const review = exporter.locator("[data-general-review]");
    await expect(review).toHaveCount(1);
    await expect(review).toContainText("GENERAL-BOTH-TEAMS");
    // General Comments are included for both teams by default; exclude the π team.
    await expect(review.getByLabel(`Include for Δ Defense · Team ${state.teams.defense.teamNumber}`)).toBeChecked();
    await review.getByLabel(`Include for π Plaintiff · Team ${state.teams.prosecution.teamNumber}`).uncheck();
    await testInfo.attach("round-feedback-review", { body: await page.screenshot({ fullPage: false }), contentType: "image/png" });

    const downloadEvent = page.waitForEvent("download");
    await exporter.getByRole("button", { name: "Download ZIP" }).click();
    const download = await downloadEvent;
    const zipPath = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(zipPath);
    expect(download.suggestedFilename()).toBe("TrialTab-E2E-Invitational-Round-4-Feedback.zip");
    await expect(exporter.getByRole("status")).toContainText("2 feedback PDFs in 2 team ZIPs");

    const archive = readFileSync(zipPath);
    const { teams, files: entries, archiveComment } = readNestedZip(archive);
    expect(archiveComment).toBe(0);
    const p = state.teams.prosecution.teamNumber;
    const d = state.teams.defense.teamNumber;
    // One ZIP per team, each holding only that team's PDF.
    expect(teams.map((team) => team.name).sort()).toEqual(
      [`Team-${d}-Round-4-Feedback.zip`, `Team-${p}-Round-4-Feedback.zip`].sort()
    );
    for (const team of teams) {
      const own = team.name.startsWith(`Team-${p}-`) ? `Round-4-P-Team-${p}-Presiding-Judge.pdf` : `Round-4-D-Team-${d}-Presiding-Judge.pdf`;
      expect(team.inner.entries.map((entry) => entry.name)).toEqual([own]);
    }
    expect(entries.map((entry) => entry.name).sort()).toEqual(
      [
        `Team-${d}-Round-4-Feedback.zip/Round-4-D-Team-${d}-Presiding-Judge.pdf`,
        `Team-${p}-Round-4-Feedback.zip/Round-4-P-Team-${p}-Presiding-Judge.pdf`,
      ].sort()
    );
    expect(archive.includes(Buffer.from("Defense Witness Member"))).toBe(false);
    for (const entry of entries) {
      await testInfo.attach(entry.name.replaceAll("/", "__"), { body: entry.data, contentType: "application/pdf" });
      const pages = extractPdfPages(entry.data);
      const text = pages.join("\n");
      const compact = compactText(text);
      const isPi = entry.name.includes("-P-Team-");
      expectContainsCompact(compact, `Round 4 ${isPi ? "π" : "Δ"} Team ${isPi ? p : d}`);
      expectContainsCompact(compact, "Judge: Presiding Judge");
      expectContainsCompact(compact, isPi ? "Plaintiff" : "Defense");
      expectLacksCompact(compact, "Defendant");
      if (isPi) {
        expect(pages.length, "long feedback flows across pages").toBeGreaterThan(1);
        // Every line is present, in order; a page break inserts a running
        // header and "(continued)" label between lines.
        let cursor = 0;
        for (const line of longFeedback.split("\n")) {
          const at = compact.indexOf(compactText(line), cursor);
          expect(at, `missing or out of order: ${line.slice(0, 30)}`).toBeGreaterThanOrEqual(0);
          cursor = at;
        }
        expectContainsCompact(compact, "Directing Attorney (continued)");
        expectContainsCompact(compact, chineseFeedback);
        expectLacksCompact(compact, "DEFENSE-ONLY");
        expectLacksCompact(compact, "GENERAL-BOTH-TEAMS");
        expectNoConfidentialText(text, longLines);
      } else {
        expectContainsCompact(compact, "DEFENSE-ONLY opening feedback.");
        expectContainsCompact(compact, "DEFENSE-ONLY cross of the prosecution witness.");
        expectContainsCompact(compact, generalFeedback);
        expectLacksCompact(compact, "Strong roadmap.");
        expectNoConfidentialText(text);
      }
      expectLacksCompact(compact, "Defense Witness Member");
      expectLacksCompact(compact, "Browser Test Student");
    }

    // A round without submitted Ballots offers nothing to download. Other
    // specs may submit Ballots in any seeded round, so the review response is
    // stubbed here; the server's empty-round 409 is covered by unit tests.
    await page.route("**/api/feedback/round?*", (route) =>
      route.fulfill({
        status: 200,
        json: {
          roundLabel: "Round 2",
          archiveName: "TrialTab-E2E-Invitational-Round-2-Feedback.zip",
          eligibleBallots: 0,
          documentCount: 0,
          teamArchiveCount: 0,
          files: [],
          skipped: [{ pairingLabel: "π Team 1 v. Δ Team 2", judgeName: "Draft Judge", reason: "Draft — not submitted" }],
          generalComments: [],
        },
      })
    );
    await exporter.getByLabel("Round").selectOption("2");
    await exporter.getByRole("button", { name: "Review Round" }).click();
    await expect(exporter.getByText("No submitted Ballots in this round yet. Nothing to export.")).toBeVisible();
    await expect(exporter.locator("[data-round-feedback-skipped]")).toContainText("Draft Judge — Draft — not submitted");
    await expect(exporter.getByRole("button", { name: "Download ZIP" })).toHaveCount(0);
    await page.unroute("**/api/feedback/round?*");
  } finally {
    await context.close();
  }
});

test("Judges cannot invoke the round feedback export", async ({ browser }) => {
  const { context, page } = await judgePage(browser);
  try {
    await page.goto("/judge");
    const result = await page.evaluate(async (tournamentId) => {
      const preview = await fetch(`/api/feedback/round?tournamentId=${encodeURIComponent(tournamentId)}&round=1`, { cache: "no-store" });
      const me = await fetch("/api/auth/me", { cache: "no-store" });
      const { csrfToken } = (await me.json()) as { csrfToken?: string };
      const archive = await fetch("/api/feedback/round", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-numt-csrf": csrfToken ?? "" },
        body: JSON.stringify({ tournamentId, roundNumber: 1 }),
      });
      return {
        preview: preview.status,
        previewBody: await preview.text(),
        archive: archive.status,
        archiveType: archive.headers.get("content-type"),
      };
    }, state.tournament.id);
    expect([403, 404]).toContain(result.preview);
    expect(result.previewBody).not.toMatch(/comment|Judge|Team/i);
    expect([403, 404]).toContain(result.archive);
    expect(result.archiveType).not.toBe("application/zip");
  } finally {
    await context.close();
  }
});

test("Judges cannot read the ADMIN feedback source", async ({ browser }) => {
  const { context, page } = await judgePage(browser);
  try {
    await page.goto("/judge");
    const ballotIds = await page.evaluate(async (pairingId) => {
      const response = await fetch(`/api/judge/ballots?pairingId=${encodeURIComponent(pairingId)}`, { cache: "no-store" });
      const body = (await response.json()) as { ballot?: { id: string } | null };
      return body.ballot?.id ?? null;
    }, state.pairing.id);
    expect(ballotIds).not.toBeNull();
    const result = await page.evaluate(async (id) => {
      const response = await fetch(`/api/ballots/feedback?id=${encodeURIComponent(id!)}`, { cache: "no-store" });
      return { status: response.status, body: await response.text() };
    }, ballotIds);
    expect([403, 404]).toContain(result.status);
    expect(result.body).not.toMatch(/comment|Judge|Team/);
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
