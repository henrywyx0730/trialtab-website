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
      generalComments: string | null;
      scores: Array<{ side: string; category: string; slot: number | null; value: number | null; comment: string | null }>;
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
    await expect(crossField).toContainText("Δ Defense score");
    await expect(crossField).toContainText(`Team ${defense.teamNumber} · Δ Defense`);
    await expect(participantSelect(page, "D:cross_exam:1")).toHaveAccessibleName(
      `Defense Crossing Attorney participant for Plaintiff Witness 1 (Team ${defense.teamNumber} · Defense)`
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
    await page.locator('[data-trial-section="P:case_in_chief"]').screenshot({ path: "test-results/participant-selectors-desktop.png" });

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

test("the trial-sequence Ballot shows each recorded participant beside its own field, including Closing", async ({ browser }) => {
  const context = await contextFor(browser, fixture.presidingJudge.token);
  try {
    const page = await context.newPage();
    await openBallot(page);
    const inSection = (section: string, key: string) =>
      page.locator(`[data-trial-section="${section}"] [data-participant-for="${key}"]`);
    const shownIn = (section: string, key: string) =>
      inSection(section, key).evaluate((node) =>
        node instanceof HTMLSelectElement ? (node.selectedOptions[0]?.textContent ?? "") : (node.textContent ?? "")
      );
    // Recorded by the first test: π Opening, π Closing, π Witness 1 (direct
    // attorney and performer) and the Δ Crossing Attorney of π Witness 1.
    const expected: Array<[string, string, string]> = [
      ["P:opening", "P:opening:none", "Avery Advocate"],
      ["D:opening", "D:opening:none", "Unassigned participant"],
      ["P:case_in_chief", "P:direct_exam:1", "Avery Advocate"],
      ["P:case_in_chief", "P:witness_direct:1", "Blake Witness"],
      ["P:case_in_chief", "D:cross_exam:1", "Dana Defender"],
      ["P:case_in_chief", "P:witness_cross:1", "Blake Witness"],
      ["P:case_in_chief", "P:direct_exam:2", "Unassigned participant"],
      ["D:case_in_chief", "P:cross_exam:1", "Unassigned participant"],
      ["P:closing", "P:closing:none", "Avery Advocate"],
      ["D:closing", "D:closing:none", "Unassigned participant"],
    ];
    for (const [section, key, name] of expected) {
      await expect.poll(() => shownIn(section, key), `${section} ${key}`).toBe(name);
    }
    // Each selector offers only the team that performs that role: the
    // Crossing Attorney inside a Case-in-Chief is the opposing team.
    const options = (section: string, key: string) =>
      page.locator(`[data-trial-section="${section}"] select[data-participant-for="${key}"] option`).allTextContents();
    expect(await options("P:case_in_chief", "D:cross_exam:1")).toEqual(["Unassigned participant", "Dana Defender", "Emery Expert"]);
    expect(await options("D:case_in_chief", "P:cross_exam:1")).toEqual(["Unassigned participant", "Avery Advocate", "Blake Witness"]);
    expect(await options("D:case_in_chief", "D:direct_exam:1")).toEqual(["Unassigned participant", "Dana Defender", "Emery Expert"]);
    expect(await options("P:closing", "P:closing:none")).toEqual(["Unassigned participant", "Avery Advocate", "Blake Witness"]);
    await expect(inSection("D:case_in_chief", "P:cross_exam:1")).toHaveAccessibleName(
      `Plaintiff Crossing Attorney participant for Defense Witness 1 (Team ${prosecution.teamNumber} · Plaintiff)`
    );
    await expect(page.locator('[data-trial-section="D:case_in_chief"] [data-score-field="P:cross_exam:1"]')).toContainText(
      `Team ${prosecution.teamNumber} · π Plaintiff`
    );
    // Every one of the 20 participant selectors appears exactly once.
    await expect(page.locator("[data-trial-section] select[data-participant-for]")).toHaveCount(20);
  } finally {
    await context.close();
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
    const danaLabel = `Dana Defender — Team ${defense.teamNumber} · Δ Defense`;
    const blakeLabel = `Blake Witness — Team ${prosecution.teamNumber} · π Plaintiff`;
    await expect(page.getByLabel("attorney rank 1 student name").locator("option")).toHaveText([
      "Select student",
      `Avery Advocate — Team ${prosecution.teamNumber} · π Plaintiff`,
      blakeLabel,
      danaLabel,
      `Emery Expert — Team ${defense.teamNumber} · Δ Defense`,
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
    const scores = page.locator('input[data-score-key]');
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
    await expect(page.locator('input[data-score-key]:enabled')).toHaveCount(0);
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

// ---------------------------------------------------------------------------
// Judge Portal reliability: device-local recovery of unsaved Ballot edits and
// roster saves that never disturb them. Uses the scoring Judge, whose Ballot
// is still open (the presiding Judge submitted above).

const recoveryKeys = (page: Page) =>
  page.evaluate(() =>
    Object.keys(window.localStorage).filter((key) => key.startsWith("trialtab:judge-ballot-draft:"))
  );

async function setSession(context: Awaited<ReturnType<typeof contextFor>>, token: string) {
  await context.clearCookies();
  await context.addCookies([
    { name: state.cookieName, value: token, url: state.baseURL, httpOnly: true, secure: false, sameSite: "Lax" },
  ]);
}

test("unsaved comments survive a refresh on a phone, are cleared only after a confirmed save, and never overwrite newer saved data", async ({ browser }) => {
  const context = await contextFor(browser, fixture.scoringJudge.token, { width: 390, height: 844 });
  const otherDevice = await contextFor(browser, fixture.scoringJudge.token);
  try {
    const page = await context.newPage();
    const warnings: string[] = [];
    page.on("dialog", (dialog) => {
      warnings.push(dialog.type());
      void dialog.accept();
    });
    await openBallot(page);
    const openingComment = page.locator('textarea[data-score-comment-key="P:opening:none"]');
    const general = page.locator("#judge-comments");
    await openingComment.fill("Unsaved opening feedback that must survive a refresh.");
    await general.fill("Unsaved general comment.");
    await page.locator('input[data-score-key="D:closing:none"]').fill("6");
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
    await expect.poll(() => recoveryKeys(page)).toHaveLength(1);

    // Refresh: the browser warns, and the edits come back as unsaved.
    await page.reload();
    expect(warnings).toContain("beforeunload");
    await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-ballot-recovery="RESTORED"]')).toBeVisible();
    await expect(openingComment).toHaveValue("Unsaved opening feedback that must survive a refresh.");
    await expect(general).toHaveValue("Unsaved general comment.");
    await expect(page.locator('input[data-score-key="D:closing:none"]')).toHaveValue("6");
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: "test-results/ballot-recovery-mobile.png" });

    // A Comment is saved to the server even though its item has no score
    // yet; the device copy is cleared only once the server confirms it.
    const openingScore = page.locator('input[data-score-key="P:opening:none"]');
    await expect(openingScore).toHaveValue("");
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.", { exact: true })).toBeVisible();
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    await expect.poll(() => recoveryKeys(page)).toHaveLength(0);
    const persisted = (await ownBallot(page)).ballot;
    expect(persisted?.scores.find((score) => score.side === "P" && score.category === "opening")).toMatchObject({
      value: null,
      comment: "Unsaved opening feedback that must survive a refresh.",
    });
    expect(persisted?.generalComments).toBe("Unsaved general comment.");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible({ timeout: 15000 });
    await expect(page.locator("[data-ballot-recovery]")).toHaveCount(0);
    await expect(openingComment).toHaveValue("Unsaved opening feedback that must survive a refresh.");
    await expect(openingScore).toHaveValue("");
    await expect(general).toHaveValue("Unsaved general comment.");
    await expect(page.locator('input[data-score-key="D:closing:none"]')).toHaveValue("6");
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);

    // Scoring the item later keeps its saved Comment.
    await openingScore.fill("8");
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible({ timeout: 15000 });
    await expect(openingScore).toHaveValue("8");
    await expect(openingComment).toHaveValue("Unsaved opening feedback that must survive a refresh.");
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);

    // New unsaved edits here, then the same Judge saves a different version
    // elsewhere: the newer server Ballot is shown and the old edits are only offered.
    await openingComment.fill("Older unsaved edit on the phone.");
    await expect.poll(() => recoveryKeys(page)).toHaveLength(1);
    const desk = await otherDevice.newPage();
    await openBallot(desk);
    await desk.locator('textarea[data-score-comment-key="P:opening:none"]').fill("Newer saved version from the desk.");
    await desk.getByRole("button", { name: "Save Draft" }).click();
    await expect(desk.getByText("Draft saved.", { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.locator('[data-ballot-recovery="OFFER"]')).toBeVisible({ timeout: 15000 });
    await expect(openingComment).toHaveValue("Newer saved version from the desk.");
    await page.getByRole("button", { name: "Restore unsaved changes" }).click();
    await expect(openingComment).toHaveValue("Older unsaved edit on the phone.");
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Discard restored changes" }).click();
    await expect(openingComment).toHaveValue("Newer saved version from the desk.");
    await expect.poll(() => recoveryKeys(page)).toHaveLength(0);
  } finally {
    await context.close();
    await otherDevice.close();
  }
});

test("a failed or unconfirmed Draft save never reports Comments as saved and keeps them on this device", async ({ browser }) => {
  const context = await contextFor(browser, fixture.scoringJudge.token);
  try {
    const page = await context.newPage();
    page.on("dialog", (dialog) => void dialog.accept());
    await openBallot(page);
    const comment = page.locator('textarea[data-score-comment-key="D:direct_exam:1"]');
    await expect(page.locator('input[data-score-key="D:direct_exam:1"]')).toHaveValue("");
    await comment.fill("Comment that must survive a failed save.");
    await expect.poll(() => recoveryKeys(page)).toHaveLength(1);
    const before = (await ownBallot(page)).revisionNumber;

    // The network fails: nothing is reported as saved, the edit stays.
    await page.route("**/api/judge/ballots", (route) =>
      route.request().method() === "GET" ? route.continue() : route.abort("failed")
    );
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
    await expect(page.getByText("Draft saved.", { exact: true })).toHaveCount(0);
    await expect.poll(() => recoveryKeys(page)).toHaveLength(1);
    await expect(comment).toHaveValue("Comment that must survive a failed save.");
    await page.unroute("**/api/judge/ballots");
    expect((await ownBallot(page)).revisionNumber).toBe(before);

    // The server answers but its Ballot lacks the Comment: still not "saved".
    // The response is synthesized (nothing is written; the revision number is
    // unchanged), so the next real save proceeds normally.
    const current = await ownBallot(page);
    await page.route("**/api/judge/ballots", async (route) => {
      if (route.request().method() === "GET") return route.continue();
      const sent = route.request().postDataJSON() as {
        scores: Array<{ side: string; category: string; slot: number | null }>;
        awardNominations: unknown[];
        generalComments: string | null;
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "cache-control": "private, no-store" },
        json: {
          ballot: {
            ...(current.ballot as Record<string, unknown>),
            scores: sent.scores.filter(
              (score) => !(score.side === "D" && score.category === "direct_exam" && score.slot === 1)
            ),
            awardNominations: sent.awardNominations,
            generalComments: sent.generalComments,
          },
          revisionNumber: current.revisionNumber,
        },
      });
    });
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText(/Some changes were not confirmed by the server/)).toBeVisible();
    await expect(page.getByText("Draft saved.", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
    await expect.poll(() => recoveryKeys(page)).toHaveLength(1);
    await page.unroute("**/api/judge/ballots");

    // A normal save then confirms it and clears the device copy.
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.", { exact: true })).toBeVisible();
    await expect.poll(() => recoveryKeys(page)).toHaveLength(0);
    expect(
      (await ownBallot(page)).ballot?.scores.find(
        (score) => score.side === "D" && score.category === "direct_exam" && score.slot === 1
      )
    ).toMatchObject({ value: null, comment: "Comment that must survive a failed save." });
  } finally {
    await context.close();
  }
});

test("a Comment saved without a score is kept by the server for a new browser, and later score and Comment edits never disturb each other", async ({ browser }) => {
  const key = "P:witness_cross:2";
  const savedRow = async (page: Page) =>
    (await ownBallot(page)).ballot?.scores.find(
      (score) => score.side === "P" && score.category === "witness_cross" && score.slot === 2
    );
  const reopen = async () => {
    // A new browser context: no cookies carried over except the Judge's
    // sign-in, and no device recovery copy, so only the server can supply it.
    const context = await contextFor(browser, fixture.scoringJudge.token);
    const page = await context.newPage();
    page.on("dialog", (dialog) => void dialog.accept());
    await openBallot(page);
    expect(await recoveryKeys(page)).toHaveLength(0);
    return { context, page };
  };
  const saveDraft = async (page: Page) => {
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByText("Draft saved.", { exact: true })).toBeVisible();
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
  };

  // 1. Comment only, no score.
  let session = await reopen();
  try {
    const score = session.page.locator(`input[data-score-key="${key}"]`);
    const comment = session.page.locator(`textarea[data-score-comment-key="${key}"]`);
    await expect(score).toHaveValue("");
    await comment.fill("Cross answers were concise.");
    await saveDraft(session.page);
    expect(await savedRow(session.page)).toMatchObject({ value: null, comment: "Cross answers were concise." });
    // A Comment is not a score: the partial Ballot cannot be submitted.
    await session.page.getByRole("button", { name: "Review & Submit" }).click();
    await expect(session.page.getByText(/^Complete every score with a whole number from 0 to 10/)).toBeVisible();
    expect((await ownBallot(session.page)).ballot?.lifecycleStatus).toBe("DRAFT");
  } finally {
    await session.context.close();
  }

  // 2. A new browser shows the saved Comment, still unscored. Then score it.
  session = await reopen();
  try {
    const score = session.page.locator(`input[data-score-key="${key}"]`);
    const comment = session.page.locator(`textarea[data-score-comment-key="${key}"]`);
    await expect(comment).toHaveValue("Cross answers were concise.");
    await expect(score).toHaveValue("");
    await score.fill("7");
    await saveDraft(session.page);
    expect(await savedRow(session.page)).toMatchObject({ value: 7, comment: "Cross answers were concise." });
  } finally {
    await session.context.close();
  }

  // 3. Changing the score keeps the Comment; replacing the Comment keeps the score.
  session = await reopen();
  try {
    const score = session.page.locator(`input[data-score-key="${key}"]`);
    const comment = session.page.locator(`textarea[data-score-comment-key="${key}"]`);
    await expect(score).toHaveValue("7");
    await expect(comment).toHaveValue("Cross answers were concise.");
    await score.fill("9");
    await saveDraft(session.page);
    expect(await savedRow(session.page)).toMatchObject({ value: 9, comment: "Cross answers were concise." });
    await comment.fill("Rewritten: strong cross answers.");
    await saveDraft(session.page);
    expect(await savedRow(session.page)).toMatchObject({ value: 9, comment: "Rewritten: strong cross answers." });
  } finally {
    await session.context.close();
  }

  // 4. Clearing the Comment keeps the score.
  session = await reopen();
  try {
    const score = session.page.locator(`input[data-score-key="${key}"]`);
    const comment = session.page.locator(`textarea[data-score-comment-key="${key}"]`);
    await expect(comment).toHaveValue("Rewritten: strong cross answers.");
    await comment.fill("");
    await saveDraft(session.page);
    expect(await savedRow(session.page)).toMatchObject({ value: 9, comment: null });
    await session.page.reload();
    await expect(session.page.getByRole("heading", { name: "Round 1 Ballot" })).toBeVisible({ timeout: 15000 });
    await expect(score).toHaveValue("9");
    await expect(comment).toHaveValue("");
    // The Ballot is still a draft: a Comment or a partial Ballot never submits it.
    expect((await ownBallot(session.page)).ballot?.lifecycleStatus).toBe("DRAFT");
  } finally {
    await session.context.close();
  }
});

test("a different account on the same device never sees another Judge's unsaved Ballot edits", async ({ browser }) => {
  const context = await contextFor(browser, fixture.scoringJudge.token);
  try {
    const page = await context.newPage();
    page.on("dialog", (dialog) => void dialog.accept());
    await openBallot(page);
    await page.locator('textarea[data-score-comment-key="D:opening:none"]').fill("Confidential unsaved note.");
    await expect.poll(() => recoveryKeys(page)).toHaveLength(1);

    // The presiding Judge signs in on this device: the other account's copy is removed.
    await setSession(context, fixture.presidingJudge.token);
    await openBallot(page);
    await expect(page.getByText("Submitted Ballots are locked.")).toBeVisible();
    expect(await recoveryKeys(page)).toHaveLength(0);
    await expect(page.locator("[data-ballot-recovery]")).toHaveCount(0);
    expect(await page.content()).not.toContain("Confidential unsaved note.");
  } finally {
    await context.close();
  }
});

test("choosing the participant already recorded shows Saved, and a failed roster save keeps unsaved comments with a Retry", async ({ browser }) => {
  const judgeContext = await contextFor(browser, fixture.scoringJudge.token);
  const adminContext = await contextFor(browser, fixture.adminToken);
  try {
    const page = await judgeContext.newPage();
    page.on("dialog", (dialog) => void dialog.accept());
    await openBallot(page);
    const admin = await adminContext.newPage();
    await admin.goto("/");

    // The tab room records P closing while this Judge still sees the old value.
    const pairing = await judgePairing(page);
    const current = pairing.roleAssignments.find((item) => item.side === "P" && item.role === "closing")?.memberId ?? null;
    const target = pairing.teamMembers.find((member) => member.side === "P" && member.id !== current)!;
    const recorded = await api(admin, "/api/rosters", {
      method: "PATCH",
      body: { pairingId: fixture.pairing.id, side: "P", role: "closing", witnessSlot: null, memberId: target.id, expectedMemberId: current },
    });
    expect(recorded.status).toBe(200);

    // Same participant from a stale view: Saved, not a false conflict.
    expect(await choose(page, "P:closing:none", target.name)).toBe(200);
    const status = page.locator('[data-score-field="P:closing:none"] [data-participant-save]');
    await expect(status).toHaveAttribute("data-participant-save", "SAVED");
    await expect(status).toHaveText("Saved");

    // A roster save that fails leaves unsaved comments and scores alone.
    const comment = page.locator('textarea[data-score-comment-key="D:closing:none"]');
    await comment.fill("Unsaved closing feedback during a network failure.");
    await page.route("**/api/rosters", (route) =>
      route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.continue()
    );
    const other = pairing.teamMembers.find((member) => member.side === "D")!;
    await participantSelect(page, "D:opening:none").selectOption({ label: other.name === (await shownParticipant(page, "D:opening:none")) ? pairing.teamMembers.filter((member) => member.side === "D")[1].name : other.name });
    const failed = page.locator('[data-score-field="D:opening:none"] [data-participant-save]');
    await expect(failed).toHaveAttribute("data-participant-save", "ERROR");
    await expect(comment).toHaveValue("Unsaved closing feedback during a network failure.");
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();

    await page.unroute("**/api/rosters");
    const retried = page.waitForResponse((response) => response.url().endsWith("/api/rosters") && response.request().method() === "PATCH");
    await failed.getByRole("button", { name: "Retry" }).click();
    expect((await retried).status()).toBe(200);
    await expect(failed).toHaveText("Saved");
    await expect(comment).toHaveValue("Unsaved closing feedback during a network failure.");
  } finally {
    await judgeContext.close();
    await adminContext.close();
  }
});
