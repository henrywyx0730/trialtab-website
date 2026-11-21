import assert from "node:assert/strict";
import test from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { JudgeFeedbackDocumentView } from "../components/judge-ballot-print-record";
import {
  buildJudgeFeedbackDocument,
  feedbackCommentsFromScoreFields,
  loadBallotFeedbackSource,
  NO_WRITTEN_COMMENTS,
  PARTICIPANT_NOT_RECORDED,
  parseJudgeFeedbackSource,
  type JudgeFeedbackDocument,
  type JudgeFeedbackSource,
} from "../lib/ballots/judge-ballot-feedback";
import {
  buildAwardFields,
  buildScoreFields,
  calculateBallotPreview,
  type JudgeRoleAssignment,
  type SavedAwardNomination,
  type SavedBallotScore,
} from "../lib/ballots/judge-ballot-portal";

const prosecutionTeam = { id: "team-p", teamNumber: "101", name: "Lincoln Academy" };
const defenseTeam = { id: "team-d", teamNumber: "202", name: "Riverside High" };

const longComment = Array.from(
  { length: 40 },
  (_, line) => `Line ${line + 1}: careful foundation, clear transitions; keep pace.`
).join("\n");
const chineseComment = "开场陈述很有说服力，逻辑清晰。\n建议：放慢语速！\n\nMixed 中英文 feedback — “quotes” & (parentheses).";

// Distinctive scores: every value differs from its neighbours so a leak of any
// single value or total is detectable.
const savedScores: SavedBallotScore[] = [
  { side: "P", category: "opening", slot: null, value: 9, comment: "P opening: strong roadmap.\nGood eye contact." },
  { side: "D", category: "opening", slot: null, value: 3, comment: "D opening: SECRET-DEFENSE-OPENING" },
  { side: "P", category: "direct_exam", slot: 1, value: 7, comment: longComment },
  { side: "P", category: "witness_direct", slot: 1, value: 6, comment: chineseComment },
  { side: "P", category: "witness_cross", slot: 1, value: 5, comment: "   " },
  { side: "P", category: "cross_exam", slot: 2, value: 4, comment: "P cross of D witness 2: controlled questions." },
  { side: "D", category: "cross_exam", slot: 1, value: 10, comment: "D cross: SECRET-DEFENSE-CROSS" },
  { side: "D", category: "witness_direct", slot: 2, value: 2, comment: "D witness: SECRET-DEFENSE-WITNESS" },
  { side: "P", category: "closing", slot: null, value: 8, comment: "P closing: tie back to theory." },
  { side: "D", category: "closing", slot: null, value: 1, comment: "D closing: SECRET-DEFENSE-CLOSING" },
];

const nominations: SavedAwardNomination[] = [
  { category: "attorney", side: "P", rank: 1, studentName: "Nominee Attorney One" },
  { category: "attorney", side: "D", rank: 2, studentName: "Nominee Attorney Two" },
  { category: "attorney", side: "P", rank: 3, studentName: "Nominee Attorney Three" },
  { category: "attorney", side: "D", rank: 4, studentName: "Nominee Attorney Four" },
  { category: "witness", side: "P", rank: 1, studentName: "Nominee Witness One" },
  { category: "witness", side: "D", rank: 2, studentName: "Nominee Witness Two" },
  { category: "witness", side: "P", rank: 3, studentName: "Nominee Witness Three" },
  { category: "witness", side: "D", rank: 4, studentName: "Nominee Witness Four" },
];

const roster: JudgeRoleAssignment[] = [
  { side: "P", role: "opening", witnessSlot: null, participantName: "Avery Opening" },
  { side: "P", role: "witness", witnessSlot: 1, participantName: "Blake Witness" },
  { side: "D", role: "closing", witnessSlot: null, participantName: "Dana Defense" },
];

const generalComments = "Both teams were prepared.\nDefense should watch objections.\n总体表现很好。";

function sourceFrom(options: Readonly<{
  roleAssignments?: readonly JudgeRoleAssignment[];
  lifecycleStatus?: JudgeFeedbackSource["lifecycleStatus"];
}> = {}): JudgeFeedbackSource {
  const roleAssignments = options.roleAssignments ?? roster;
  // Exactly the Judge Portal path: editor fields (with scores) → comments only.
  const fields = buildScoreFields("4v4", savedScores, roleAssignments);
  return {
    tournamentName: "NUMT 2026 Fall",
    format: "4v4",
    roundNumber: 1,
    isChampionship: false,
    prosecutionTeam,
    defenseTeam,
    judgeName: "Judge Example",
    lifecycleStatus: options.lifecycleStatus ?? "SUBMITTED",
    roleAssignments,
    comments: feedbackCommentsFromScoreFields(fields),
    generalComments,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function decodeEntities(text: string) {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

// Visible text plus every attribute value: confidential data must not hide in
// markup either.
function render(document: JudgeFeedbackDocument | null) {
  const markup = renderToStaticMarkup(createElement(JudgeFeedbackDocumentView, { document }));
  const text = decodeEntities(markup.replace(/<[^>]+>/g, "\n"));
  const attributes = [...markup.matchAll(/\s[\w-]+="([^"]*)"/g)].map((match) => decodeEntities(match[1]));
  return { markup, text, attributes };
}

const allowedNumbers = [
  "NUMT 2026 Fall",
  "Round 1",
  "Team 101",
  "Team 202",
  "Witness 1",
  "Witness 2",
  ...Array.from({ length: 40 }, (_, line) => `Line ${line + 1}:`),
  "witness 2:",
];

// After removing the expected labels and comment text, no numeral may remain:
// no score, total, differential, rank, or count.
function assertNoNumerals(text: string) {
  let remaining = text;
  for (const allowed of allowedNumbers.sort((a, b) => b.length - a.length)) {
    remaining = remaining.split(allowed).join(" ");
  }
  assert.doesNotMatch(remaining, /\d/, `unexpected numeral in: ${remaining.replace(/\s+/g, " ").slice(0, 400)}`);
}

const forbiddenWords = [
  /score/i,
  /total/i,
  /individual awards/i,
  /outstanding/i,
  /\brank/i,
  /nominee/i,
  /\bwins?\b/i,
  /differential/i,
  /margin/i,
  /result/i,
  /winner/i,
  /standing/i,
];

test("A. feedback export contains no score, total, breakdown, or ranking", () => {
  const source = sourceFrom();
  const fields = buildScoreFields("4v4", savedScores, roster);
  const preview = calculateBallotPreview(fields);
  for (const recipient of ["P", "D"] as const) {
    const document = buildJudgeFeedbackDocument(source, { recipient, includeGeneralComments: true });
    const serialized = JSON.stringify(document);
    assert.doesNotMatch(serialized, /"(value|score|total|prosecutionTotal|defenseTotal|winner|margin|differential|award|awardNominations|rank)"/i);
    const { text, attributes } = render(document);
    for (const pattern of forbiddenWords) {
      assert.doesNotMatch(text, pattern);
      for (const attribute of attributes) assert.doesNotMatch(attribute, pattern);
    }
    assertNoNumerals(text);
    // Field keys identify a witness position (e.g. P:direct_exam:1), not a score.
    assertNoNumerals(attributes.join(" ").replace(/\b[PD]:[a-z_]+:(\d|none)\b/g, " "));
    // Totals are multi-digit, so assertNoNumerals (which removes only the
    // allow-listed labels and comment line prefixes) would catch them anywhere.
    assert.ok(preview.prosecutionTotal > 9 && preview.defenseTotal > 9);
    assert.doesNotMatch(
      text.replace(/Line \d+:/g, " "),
      new RegExp(`\\b(${preview.prosecutionTotal}|${preview.defenseTotal})\\b`)
    );
  }
  // The source handed to the document carries comments only.
  for (const comment of source.comments) {
    assert.deepEqual(Object.keys(comment).sort(), ["category", "comment", "side", "slot"]);
  }
});

test("B. Individual Awards are entirely absent from the feedback export", () => {
  // Award state exists in the Judge Portal, but nothing in the feedback API
  // accepts it; confirm none of it can reach the output.
  const awards = buildAwardFields(nominations);
  assert.equal(awards.filter((award) => award.studentName).length, 8);
  for (const recipient of ["P", "D"] as const) {
    const { text, markup } = render(
      buildJudgeFeedbackDocument(sourceFrom(), { recipient, includeGeneralComments: true })
    );
    for (const nomination of nominations) assert.ok(!text.includes(nomination.studentName));
    assert.doesNotMatch(markup, /award/i);
    assert.doesNotMatch(text, /Outstanding Attorneys|Outstanding Witnesses|Individual Awards|Rank/);
  }
});

test("C. every permitted comment is preserved exactly, including long, multiline, and Chinese text", () => {
  const document = buildJudgeFeedbackDocument(sourceFrom(), { recipient: "P", includeGeneralComments: true });
  const byKey = new Map(document.entries.map((entry) => [entry.key, entry]));
  assert.equal(byKey.get("P:direct_exam:1")?.comment, longComment);
  assert.equal(byKey.get("P:witness_direct:1")?.comment, chineseComment);
  assert.equal(byKey.get("P:opening:none")?.comment, "P opening: strong roadmap.\nGood eye contact.");
  assert.equal(document.generalComments, generalComments);

  const { markup } = render(document);
  // renderToStaticMarkup escapes text but keeps newlines; pre-wrap prints them.
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  for (const comment of [longComment, chineseComment, generalComments, "P closing: tie back to theory."]) {
    assert.ok(markup.includes(escape(comment)), `missing comment: ${comment.slice(0, 40)}`);
  }
  // Whitespace-only and missing comments read as "No written comments."
  assert.equal(byKey.get("P:witness_cross:1")?.comment, "   ");
  assert.match(markup, new RegExp(`data-feedback-key="P:witness_cross:1"[\\s\\S]*?${NO_WRITTEN_COMMENTS}`));
  assert.equal(byKey.get("P:direct_exam:2")?.comment, "");
  // Every Prosecution category is present in reading order (4v4: 10 fields).
  assert.deepEqual(
    document.entries.map((entry) => entry.key),
    [
      "P:opening:none",
      "P:direct_exam:1",
      "P:witness_direct:1",
      "P:witness_cross:1",
      "P:direct_exam:2",
      "P:witness_direct:2",
      "P:witness_cross:2",
      "P:cross_exam:1",
      "P:cross_exam:2",
      "P:closing:none",
    ]
  );
  // General Comments appear only when included for the recipient.
  const withoutGeneral = buildJudgeFeedbackDocument(sourceFrom(), { recipient: "P", includeGeneralComments: false });
  assert.equal(withoutGeneral.generalComments, null);
  const rendered = render(withoutGeneral).text;
  assert.ok(!rendered.includes("General Comments"));
  assert.ok(!rendered.includes("Defense should watch objections."));
});

test("D. each recipient report contains only that team's feedback", () => {
  const source = sourceFrom();
  const prosecution = render(buildJudgeFeedbackDocument(source, { recipient: "P", includeGeneralComments: false }));
  const defense = render(buildJudgeFeedbackDocument(source, { recipient: "D", includeGeneralComments: false }));

  for (const secret of ["SECRET-DEFENSE-OPENING", "SECRET-DEFENSE-CROSS", "SECRET-DEFENSE-WITNESS", "SECRET-DEFENSE-CLOSING", "Dana Defense"]) {
    assert.ok(!prosecution.text.includes(secret), `Prosecution report leaked ${secret}`);
    assert.ok(defense.text.includes(secret), `Defense report missing ${secret}`);
  }
  for (const own of ["P opening: strong roadmap.", "P cross of D witness 2", "P closing: tie back", "Avery Opening", "Blake Witness", "开场陈述"]) {
    assert.ok(prosecution.text.includes(own), `Prosecution report missing ${own}`);
    assert.ok(!defense.text.includes(own), `Defense report leaked ${own}`);
  }
  // Header: "Round 1 · π · Team 101", "Judge: …", "Plaintiff · Lincoln Academy".
  assert.match(prosecution.text, /Round 1 · π · Team 101/);
  assert.match(prosecution.text, /Judge: Judge Example/);
  assert.match(prosecution.text, /Plaintiff · Lincoln Academy/);
  assert.ok(!prosecution.text.includes("Riverside High"));
  assert.match(defense.text, /Round 1 · Δ · Team 202/);
  assert.match(defense.text, /Defendant · Riverside High/);
  assert.ok(!defense.text.includes("Lincoln Academy"));
  // Civil case: no criminal side labels (the fixture participant "Dana Defense" aside).
  assert.doesNotMatch((prosecution.text + defense.text).replaceAll("Dana Defense", ""), /Prosecution|Defense\b/);
  assert.match(prosecution.markup, /data-feedback-record="P"/);
  assert.match(defense.markup, /data-feedback-record="D"/);
  // The Defense team's cross-examination of Prosecution witness 1 belongs to
  // the Defense report, labelled by the witness it examined.
  const defenseDocument = buildJudgeFeedbackDocument(source, { recipient: "D", includeGeneralComments: false });
  assert.deepEqual(
    defenseDocument.entries.find((entry) => entry.key === "D:cross_exam:1"),
    { key: "D:cross_exam:1", group: "π Plaintiff Witness 1", label: "Crossing Attorney", participantName: null, comment: "D cross: SECRET-DEFENSE-CROSS" }
  );
  // File name proposal names only the recipient team.
  assert.equal(defenseDocument.title, "NUMT 2026 Fall - Round 1 - D - Team 202 - Judge Feedback");
});

test("E. historical Ballots without Round Roster assignments export without guessing names or mutating data", () => {
  const source = deepFreeze(sourceFrom({ roleAssignments: [] }));
  const before = JSON.stringify(source);
  const document = buildJudgeFeedbackDocument(source, { recipient: "P", includeGeneralComments: true });
  assert.equal(JSON.stringify(source), before);
  assert.ok(document.entries.every((entry) => entry.participantName === null));
  const { text } = render(document);
  assert.ok(text.includes(PARTICIPANT_NOT_RECORDED));
  for (const name of ["Avery Opening", "Blake Witness", "Dana Defense"]) assert.ok(!text.includes(name));
  assert.ok(text.includes("P opening: strong roadmap."));
});

test("unsubmitted Ballots are labelled as not final and an unselected recipient prints no Ballot content", () => {
  const draft = render(buildJudgeFeedbackDocument(sourceFrom({ lifecycleStatus: "DRAFT" }), { recipient: "P", includeGeneralComments: false }));
  assert.match(draft.markup, /data-feedback-draft/);
  const submitted = render(buildJudgeFeedbackDocument(sourceFrom(), { recipient: "P", includeGeneralComments: false }));
  assert.doesNotMatch(submitted.markup, /data-feedback-draft/);

  const unselected = render(null);
  assert.match(unselected.markup, /data-feedback-record="unselected"/);
  assert.ok(!unselected.text.includes("P opening"));
  assert.ok(!unselected.text.includes("Team 101"));
});

test("the ADMIN feedback response parser keeps only comment fields", async () => {
  const payload = {
    tournamentName: "NUMT 2026 Fall",
    format: "6v6",
    roundNumber: 2,
    isChampionship: false,
    prosecutionTeam,
    defenseTeam,
    judgeName: "Judge Example",
    lifecycleStatus: "SUBMITTED",
    roleAssignments: [{ side: "P", role: "opening", witnessSlot: null, participantName: "Avery Opening" }],
    comments: [{ side: "P", category: "opening", slot: null, comment: "Kept", value: 9 }],
    generalComments: "",
    // Never sent by the server; must not survive parsing even if present.
    prosecutionTotal: 77,
    awardNominations: nominations,
  };
  const parsed = parseJudgeFeedbackSource(payload);
  assert.ok(parsed);
  assert.doesNotMatch(JSON.stringify(parsed), /value|prosecutionTotal|awardNominations|Nominee/);
  assert.equal(parsed.comments[0].comment, "Kept");
  assert.equal(parseJudgeFeedbackSource({ ...payload, comments: [{ side: "X" }] }), null);
  assert.equal(parseJudgeFeedbackSource({ ...payload, format: "5v5" }), null);

  const calls: string[] = [];
  const respond = (status: number, body: unknown): typeof fetch =>
    (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  assert.equal((await loadBallotFeedbackSource("ballot/1", respond(200, payload))).kind, "OK");
  assert.equal(calls[0], "/api/ballots/feedback?id=ballot%2F1");
  assert.equal((await loadBallotFeedbackSource("b", respond(409, { error: "BALLOT_NOT_SUBMITTED" }))).kind, "NOT_SUBMITTED");
  assert.equal((await loadBallotFeedbackSource("b", respond(403, { error: "FORBIDDEN" }))).kind, "FORBIDDEN");
  assert.equal((await loadBallotFeedbackSource("b", respond(404, { error: "NOT_FOUND" }))).kind, "UNAVAILABLE");
  assert.equal((await loadBallotFeedbackSource("b", respond(200, { bad: true }))).kind, "FAILED");
});
