import { readFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import type { BrowserTestState } from "./support/seed";

// Judge-controlled participant selection on the Judge Ballot, recorded on the
// shared Round roster, plus the single-picker Individual Awards. Uses its own
// fixture Tournament (two Judges on one Round 1 pairing, empty roster,
// imported members), so no other spec's Ballots or rosters are touched.

const statePath = process.env.TRIALTAB_E2E_STATE_PATH;
if (!statePath) throw new Error("TrialTab E2E fixture state is required.");
const state = JSON.parse(readFileSync(statePath, "utf8")) as BrowserTestState;
const fixture = state.participants;
const prosecution = fixture.teams.prosecution;
const defense = fixture.teams.defense;

async function contextFor(browser: Browser, token: string, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport });
  await context.addCookies([
    { name: state.cookieName, value: token, url: state.baseURL, httpOnly: true, secure: false, sameSite: "Lax" },
  ]);
  return context;
}

async function api(page: Page, path: string, init?: { method: string; body: unknown }) {
  return page.evaluate(
    async ({ path, init }) => {
      const headers: Record<string, string> = {};
      if (init) {
        const me = await fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" });
        const { csrfToken } = (await me.json()) as { csrfToken?: string };
        headers["Content-Type"] = "application/json";
        headers["x-numt-csrf"] = csrfToken ?? "";
      }
      const response = await fetch(path, {
        method: init?.method ?? "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers,
        body: init ? JSON.stringify(init.body) : undefined,
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    },
    { path, init }
  );
}

type JudgePairingBody = Array<{
  id: string;
  roleAssignments: Array<{ side: string; role: string; witnessSlot: number | null; participantName: string; memberId?: string }>;
  teamMembers: Array<{ id?: string; side: string; name: string }>;
}>;

async function judgePairing(page: Page) {
  const response = await api(page, `/api/judge/pairings?tournamentId=${encodeURIComponent(fixture.tournament.id)}`);
  expect(response.status).toBe(200);
  return (response.body as JudgePairingBody).find((pairing) => pairing.id === fixture.pairing.id)!;
}

async function ownBallot(page: Page) {
  const response = await api(page, `/api/judge/ballots?pairingId=${encodeURIComponent(fixture.pairing.id)}`);
  expect(response.status).toBe(200);
  return response.body as {
    ballot: {
      id: string;
      lifecycleStatus: string;
      scores: Array<{ side: string; category: string; slot: number | null; value: number; comment: string | null }>;
      awardNominations: Array<{ category: string; side: string; rank: number; studentName: string }>;
    } | null;
    revisionNumber?: number;
  };
}

async function openBallot(page: Page) {
  await page.goto(`/judge?tournamentId=${encodeURIComponent(fixture.tournament.id)}`);
  await expect(page.getByRole("heading", { name: "Judge Portal" })).toBeVisible({ timeout: 15000 });
  await page.getByRole("button", { name: /Round 1/ }).click();
  await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible();
}

const participantSelect = (page: Page, key: string) => page.locator(`select[data-participant-for="${key}"]`);

// Reads the participant shown for one score field, as a selector (open
// Ballot) or as text (locked Ballot).
async function shownParticipant(page: Page, key: string) {
  return page
    .locator(`[data-participant-for="${key}"]`)
    .evaluate((node) =>
      node instanceof HTMLSelectElement
        ? (node.selectedOptions[0]?.textContent ?? "")
        : (node.textContent ?? "")
    );
}

async function choose(page: Page, key: string, label: string) {
  const response = page.waitForResponse(
    (candidate) => candidate.url().endsWith("/api/rosters") && candidate.request().method() === "PATCH"
  );
  await participantSelect(page, key).selectOption({ label });
  return (await response).status();
}

async function optionLabels(page: Page, key: string) {
  return participantSelect(page, key).locator("option").allTextContents();
}

test.describe.configure({ mode: "serial" });

test("a Judge records participants on an empty roster without touching the Ballot; they survive refresh and reach the other Judge", async ({ browser }) => {
  const presidingContext = await contextFor(browser, fixture.presidingJudge.token);
  const scoringContext = await contextFor(browser, fixture.scoringJudge.token);
  try {
    const page = await presidingContext.newPage();
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    await openBallot(page);

    // Every scoring role starts unassigned and is a selector, not a label.
    await expect(page.locator("select[data-participant-for]")).toHaveCount(20);
    await expect(page.locator('[data-participant-state="unassigned"]')).toHaveCount(20);
    // No read-only "Unassigned participant" labels remain on an open Ballot.
    await expect(page.locator("span[data-participant-for]")).toHaveCount(0);

    // Options come from the team performing that side only. For the Crossing
    // Attorney under a Prosecution witness that is the Defense team.
    expect(await optionLabels(page, "P:opening:none")).toEqual(["Unassigned participant", "Avery Advocate", "Blake Witness"]);
    expect(await optionLabels(page, "D:cross_exam:1")).toEqual(["Unassigned participant", "Dana Defender", "Emery Expert"]);
    const crossField = page.locator('[data-score-field="D:cross_exam:1"]');
    await expect(crossField).toContainText("Δ Defendant score");
    await expect(crossField).toContainText(`Team ${defense.teamNumber} · Δ Defendant`);
    await expect(participantSelect(page, "D:cross_exam:1")).toHaveAccessibleName(
      `Defendant Crossing Attorney participant for Plaintiff Witness 1 (Team ${defense.teamNumber} · Defendant)`
    );

    // A saved draft score and comment, before any participant is chosen.
    await page.locator('input[data-score-key="P:opening:none"]').fill("8");
    await page.locator('textarea[data-score-comment-key="P:opening:none"]').fill("Clear roadmap");
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    const before = await ownBallot(page);
    expect(before.ballot?.lifecycleStatus).toBe("DRAFT");

    // Each selection saves on its own with explicit feedback.
    expect(await choose(page, "P:opening:none", "Avery Advocate")).toBe(200);
    const openingStatus = page.locator('[data-score-field="P:opening:none"] [data-participant-save]');
    await expect(openingStatus).toHaveText("Saved");
    await expect(openingStatus).toHaveAttribute("role", "status");
    await expect(participantSelect(page, "P:opening:none")).toHaveAttribute("data-participant-state", "assigned");
    // One student may perform several roles.
    expect(await choose(page, "P:closing:none", "Avery Advocate")).toBe(200);
    expect(await choose(page, "P:direct_exam:1", "Avery Advocate")).toBe(200);
    // The witness performer is shared by the witness's direct and cross fields.
    expect(await choose(page, "P:witness_direct:1", "Blake Witness")).toBe(200);
    await expect.poll(() => shownParticipant(page, "P:witness_cross:1")).toBe("Blake Witness");
    expect(await choose(page, "D:cross_exam:1", "Dana Defender")).toBe(200);
    await page.locator('[data-witness-block="P:1"]').scrollIntoViewIfNeeded();
    await page.locator('[data-score-sheet="P"]').screenshot({ path: "test-results/participant-selectors-desktop.png" });

    // Participant choices are not unsaved Ballot changes, and the Ballot
    // (scores, comments, status, revision) is untouched.
    await expect(page.locator("[data-print-unsaved]")).toHaveCount(0);
    expect(await ownBallot(page)).toEqual(before);
    await page.getByRole("button", { name: "Back to Judge Portal" }).click();
    await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toHaveCount(0);
    expect(dialogs).toEqual([]);

    // A refresh keeps every saved participant.
    await page.reload();
    await openBallot(page);
    const expected = {
      "P:opening:none": "Avery Advocate",
      "P:closing:none": "Avery Advocate",
      "P:direct_exam:1": "Avery Advocate",
      "P:witness_direct:1": "Blake Witness",
      "P:witness_cross:1": "Blake Witness",
      "D:cross_exam:1": "Dana Defender",
      "D:opening:none": "Unassigned participant",
    };
    for (const [key, name] of Object.entries(expected)) {
      await expect.poll(() => shownParticipant(page, key), key).toBe(name);
    }
    await expect(page.locator('input[data-score-key="P:opening:none"]')).toHaveValue("8");
    await expect(page.locator('textarea[data-score-comment-key="P:opening:none"]')).toHaveValue("Clear roadmap");

    // The other assigned Judge sees the same participants.
    const scoring = await scoringContext.newPage();
    await openBallot(scoring);
    for (const [key, name] of Object.entries(expected)) {
      await expect.poll(() => shownParticipant(scoring, key), key).toBe(name);
    }
  } finally {
    await presidingContext.close();
    await scoringContext.close();
  }
});

test("two Judges cannot silently overwrite each other's participant selection", async ({ browser }) => {
  const presidingContext = await contextFor(browser, fixture.presidingJudge.token);
  const scoringContext = await contextFor(browser, fixture.scoringJudge.token);
  try {
    const presiding = await presidingContext.newPage();
    const scoring = await scoringContext.newPage();
    await openBallot(presiding);
    await openBallot(scoring);
    await expect.poll(() => shownParticipant(presiding, "D:opening:none")).toBe("Unassigned participant");

    // The scoring Judge records Defense opening first.
    expect(await choose(scoring, "D:opening:none", "Dana Defender")).toBe(200);

    // The presiding Judge, still looking at "Unassigned", chooses someone
    // else: refused, told who is recorded now, and shown that participant.
    expect(await choose(presiding, "D:opening:none", "Emery Expert")).toBe(409);
    const status = presiding.locator('[data-score-field="D:opening:none"] [data-participant-save]');
    await expect(status).toHaveAttribute("data-participant-save", "CHANGED");
    await expect(status).toContainText("Now recorded: Dana Defender");
    await expect.poll(() => shownParticipant(presiding, "D:opening:none")).toBe("Dana Defender");

    // Having seen the current value, the presiding Judge may change it.
    expect(await choose(presiding, "D:opening:none", "Emery Expert")).toBe(200);
    await scoring.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => shownParticipant(scoring, "D:opening:none")).toBe("Emery Expert");
  } finally {
    await presidingContext.close();
    await scoringContext.close();
  }
});

test("Judges cannot edit an unrelated pairing or record another team's member", async ({ browser }) => {
  const context = await contextFor(browser, fixture.presidingJudge.token);
  try {
    const page = await context.newPage();
    await page.goto("/judge");
    const pairing = await judgePairing(page);
    const dana = pairing.teamMembers.find((member) => member.name === "Dana Defender");
    const avery = pairing.teamMembers.find((member) => member.name === "Avery Advocate");
    expect(dana?.id && avery?.id).toBeTruthy();
    const before = pairing.roleAssignments;

    const role = { side: "P", role: "opening", witnessSlot: null };
    const current = before.find((item) => item.side === "P" && item.role === "opening")?.memberId ?? null;
    const unrelated = await api(page, "/api/rosters", {
      method: "PATCH",
      body: { pairingId: fixture.unrelatedPairing.id, ...role, memberId: avery!.id, expectedMemberId: null },
    });
    expect([403, 404]).toContain(unrelated.status);
    const wrongTeam = await api(page, "/api/rosters", {
      method: "PATCH",
      body: { pairingId: fixture.pairing.id, ...role, memberId: dana!.id, expectedMemberId: current },
    });
    expect(wrongTeam.status).toBe(404);
    const foreign = await api(page, "/api/rosters", {
      method: "PATCH",
      body: { pairingId: state.foreign.pairing.id, ...role, memberId: avery!.id, expectedMemberId: null },
    });
    expect(foreign.status).toBe(404);
    // Judges still cannot use the ADMIN whole-roster save.
    const wholeRoster = await api(page, "/api/rosters", {
      method: "POST",
      body: { pairingId: fixture.pairing.id, teamId: prosecution.id, side: "P", assignments: [] },
    });
    expect(wholeRoster.status).toBeGreaterThanOrEqual(400);
    expect((await judgePairing(page)).roleAssignments).toEqual(before);
  } finally {
    await context.close();
  }
});

test("ADMIN corrections on the Official Roster page still work and reach the Judge Ballot", async ({ browser }) => {
  const adminContext = await contextFor(browser, fixture.adminToken);
  const judgeContext = await contextFor(browser, fixture.presidingJudge.token);
  try {
    const admin = await adminContext.newPage();
    await admin.goto(`/rosters?tournamentId=${encodeURIComponent(fixture.tournament.id)}`);
    const pairing = admin.locator("main select").nth(1);
    await expect(pairing.locator(`option[value="${fixture.pairing.id}"]`)).toHaveCount(1);
    await pairing.selectOption(fixture.pairing.id);
    const form = admin.locator("form");
    const roles = form.locator("select");
    await expect(roles).toHaveCount(8);
    // The page loads the Judges' selections (Opening = Avery) and corrects it.
    await expect(roles.nth(0)).not.toHaveValue("");
    await roles.nth(0).selectOption({ label: "Blake Witness" });
    const response = admin.waitForResponse(
      (candidate) => candidate.url().endsWith("/api/rosters") && candidate.request().method() === "POST"
    );
    await form.getByRole("button", { name: "Save Official Roster" }).click();
    expect((await response).status()).toBe(200);

    const judge = await judgeContext.newPage();
    await openBallot(judge);
    await expect.poll(() => shownParticipant(judge, "P:opening:none")).toBe("Blake Witness");
    // The correction replaced only that side's roster as the ADMIN saved it.
    await expect.poll(() => shownParticipant(judge, "P:closing:none")).toBe("Avery Advocate");
    await expect.poll(() => shownParticipant(judge, "D:cross_exam:1")).toBe("Dana Defender");
  } finally {
    await adminContext.close();
    await judgeContext.close();
  }
});

test("Individual Awards use one student picker per rank; side and team follow the student; submitted Ballots stay locked and readable", async ({ browser }) => {
  const judgeContext = await contextFor(browser, fixture.presidingJudge.token);
  const adminContext = await contextFor(browser, fixture.adminToken);
  try {
    const page = await judgeContext.newPage();
    await openBallot(page);
    await expect(page.getByRole("heading", { name: "Individual Awards" })).toBeVisible();
    // Exactly one picker per rank: four attorneys and four witnesses.
    await expect(page.locator("select[data-award-student]")).toHaveCount(8);
    for (const category of ["attorney", "witness"]) {
      for (let rank = 1; rank <= 4; rank += 1) {
        await expect(page.getByLabel(`${category} rank ${rank} side`)).toHaveCount(0);
      }
    }
    const danaLabel = `Dana Defender — Team ${defense.teamNumber} · Δ Defendant`;
    const blakeLabel = `Blake Witness — Team ${prosecution.teamNumber} · π Plaintiff`;
    await expect(page.getByLabel("attorney rank 1 student name").locator("option")).toHaveText([
      "Select student",
      `Avery Advocate — Team ${prosecution.teamNumber} · π Plaintiff`,
      blakeLabel,
      danaLabel,
      `Emery Expert — Team ${defense.teamNumber} · Δ Defendant`,
    ]);
    await page.getByLabel("attorney rank 1 student name").selectOption({ label: danaLabel });
    // No duplicate within a category; the same student stays available in the other.
    await expect(page.getByLabel("attorney rank 2 student name").locator("option", { hasText: "Dana Defender" })).toHaveCount(0);
    await expect(page.getByLabel("witness rank 1 student name").locator("option", { hasText: "Dana Defender" })).toHaveCount(1);
    await page.getByLabel("witness rank 1 student name").selectOption({ label: blakeLabel });
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.")).toBeVisible();

    const saved = await ownBallot(page);
    expect(saved.ballot?.awardNominations).toEqual(
      expect.arrayContaining([
        { category: "attorney", side: "D", rank: 1, studentName: "Dana Defender" },
        { category: "witness", side: "P", rank: 1, studentName: "Blake Witness" },
      ])
    );
    expect(saved.ballot?.awardNominations).toHaveLength(2);

    // Nominations survive a reload, shown with their team.
    await page.reload();
    await openBallot(page);
    await expect(page.getByLabel("attorney rank 1 student name")).toHaveValue("D:Dana Defender");
    await expect(page.getByLabel("witness rank 1 student name")).toHaveValue("P:Blake Witness");

    // The server refuses a duplicate nominee in one category.
    const duplicate = await api(page, "/api/judge/ballots", {
      method: "PATCH",
      body: {
        action: "SAVE",
        ballotId: saved.ballot!.id,
        expectedRevisionNumber: saved.revisionNumber,
        scores: saved.ballot!.scores,
        generalComments: null,
        awardNominations: [
          { category: "attorney", side: "D", rank: 1, studentName: "Dana Defender" },
          { category: "attorney", side: "D", rank: 2, studentName: "Dana Defender" },
        ],
      },
    });
    expect(duplicate.status).toBe(400);
    expect(await ownBallot(page)).toEqual(saved);

    // Complete and submit the Ballot.
    const scores = page.locator('input[type="number"]');
    await expect(scores).toHaveCount(20);
    for (let index = 0; index < 20; index += 1) await scores.nth(index).fill("7");
    await page.locator('input[data-score-key="P:opening:none"]').fill("9");
    await page.getByRole("button", { name: "Review & Submit" }).click();
    await page.getByRole("dialog", { name: "Submit this Ballot?" }).getByRole("button", { name: "Submit Ballot" }).click();
    await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();

    // The award tally records each nominee under the team they belong to.
    const admin = await adminContext.newPage();
    await admin.goto("/");
    const tally = await api(admin, `/api/awards?tournamentId=${encodeURIComponent(fixture.tournament.id)}`);
    expect(tally.status).toBe(200);
    expect(tally.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: "attorney", studentName: "Dana Defender", side: "D", teamNumber: defense.teamNumber }),
        expect.objectContaining({ category: "witness", studentName: "Blake Witness", side: "P", teamNumber: prosecution.teamNumber }),
      ])
    );

    // The submitted Ballot is locked and readable: names as text, no selectors,
    // and its Judge can no longer change participants.
    await page.reload();
    await openBallot(page);
    await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
    await expect(page.locator("select[data-participant-for]")).toHaveCount(0);
    await expect(page.locator('input[type="number"]:enabled')).toHaveCount(0);
    await expect(page.locator('[data-participant-for="P:opening:none"]')).toHaveText("Blake Witness");
    await expect(page.locator('[data-participant-for="D:cross_exam:1"]')).toHaveText("Dana Defender");
    const submitted = await ownBallot(page);
    expect(submitted.ballot?.lifecycleStatus).toBe("SUBMITTED");
    const pairing = await judgePairing(page);
    const opening = pairing.roleAssignments.find((item) => item.side === "P" && item.role === "opening");
    const locked = await api(page, "/api/rosters", {
      method: "PATCH",
      body: {
        pairingId: fixture.pairing.id,
        side: "P",
        role: "opening",
        witnessSlot: null,
        memberId: pairing.teamMembers.find((member) => member.name === "Avery Advocate")!.id,
        expectedMemberId: opening?.memberId ?? null,
      },
    });
    expect(locked.status).toBe(409);
    expect(locked.body).toEqual({ error: "BALLOT_SUBMITTED" });

    // An ADMIN roster correction after submission changes names only: the
    // submitted scores, comments, awards, status, and revision are identical.
    const correction = await api(admin, "/api/rosters", {
      method: "PATCH",
      body: {
        pairingId: fixture.pairing.id,
        side: "D",
        role: "closing",
        witnessSlot: null,
        memberId: pairing.teamMembers.find((member) => member.name === "Emery Expert")!.id,
        expectedMemberId: null,
      },
    });
    expect(correction.status).toBe(200);
    expect(await ownBallot(page)).toEqual(submitted);
    await page.reload();
    await openBallot(page);
    await expect(page.locator('[data-participant-for="D:closing:none"]')).toHaveText("Emery Expert");

    // The participant-facing feedback PDF uses the saved roster and stays
    // score-free.
    await page.getByLabel("Feedback for").selectOption("P");
    await page.emulateMedia({ media: "print" });
    const record = page.locator('[data-ballot-print-record][data-feedback-record="P"]');
    await expect(record).toBeVisible();
    await expect(record).toContainText("Blake Witness");
    const text = await record.innerText();
    expect(text).not.toMatch(/\bTotal\b|Differential|ballot wins|Outstanding|Dana Defender|\b9\b/);
    await page.emulateMedia({ media: "screen" });
  } finally {
    await judgeContext.close();
    await adminContext.close();
  }
});

test("participant selectors stay usable on a phone-sized screen", async ({ browser }) => {
  const context = await contextFor(browser, fixture.scoringJudge.token, { width: 390, height: 844 });
  try {
    const page = await context.newPage();
    await openBallot(page);
    const select = participantSelect(page, "D:cross_exam:1");
    await select.scrollIntoViewIfNeeded();
    await expect(select).toBeVisible();
    const box = await select.boundingBox();
    expect(box && box.width).toBeGreaterThan(120);
    expect(box && box.x + box.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: "test-results/participant-selectors-mobile.png" });
  } finally {
    await context.close();
  }
});
