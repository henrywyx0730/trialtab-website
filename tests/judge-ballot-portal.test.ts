import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildAwardFields,
  buildScoreFields,
  calculateBallotPreview,
  createJudgeBallotContent,
  loadAssignedJudgePairings,
  loadJudgeBallot,
  loadJudgeTournaments,
  saveJudgeBallot,
  savedBallotMatchesContent,
  selectAuthorizedJudgeTournament,
  submitJudgeBallot,
  type JudgePairing,
} from "../lib/ballots/judge-ballot-portal";
import { awardCandidates } from "../lib/ballots/judge-ballot-portal";

type FetchCall = {
  input: RequestInfo | URL;
  init: RequestInit | undefined;
};

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function queuedFetch(...responses: Array<Response | Error>) {
  const calls: FetchCall[] = [];
  const implementation = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    calls.push({ input, init });
    const next = responses.shift();
    if (!next) throw new Error("Unexpected fetch call");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { calls, implementation };
}

function completeFields(format: "4v4" | "6v6", value = 8) {
  return buildScoreFields(format).map((field) => ({
    ...field,
    value: String(value),
  }));
}

const pairing = {
  id: "pairing-a",
  tournamentId: "tournament-a",
  roundNumber: 2,
  room: "Courtroom 301",
  isChampionship: false,
  prosecutionTeam: { id: "team-p", teamNumber: "101", name: "P Team" },
  defenseTeam: { id: "team-d", teamNumber: "202", name: "D Team" },
  roleAssignments: [
    { side: "P" as const, role: "opening", witnessSlot: null, participantName: "Pat Opening" },
    { side: "P" as const, role: "direct_attorney", witnessSlot: 1, participantName: "Pat Direct" },
    { side: "P" as const, role: "witness", witnessSlot: 1, participantName: "Pat Witness" },
    { side: "D" as const, role: "cross_attorney", witnessSlot: 1, participantName: "Dana Cross" },
  ],
  teamMembers: [
    { side: "P" as const, name: "Pat Direct", preferredRole: "Attorney" as const },
    { side: "P" as const, name: "Pat Opening", preferredRole: "Both" as const },
    { side: "P" as const, name: "Pat Spare", preferredRole: "Attorney" as const },
    { side: "P" as const, name: "Pat Witness", preferredRole: "Witness" as const },
    { side: "D" as const, name: "Dana Cross", preferredRole: null },
    { side: "D" as const, name: "Dana Witness", preferredRole: "Witness" as const },
  ],
} satisfies JudgePairing;

test("official score fields preserve 4v4 and 6v6 scoring structures", () => {
  const four = buildScoreFields("4v4");
  const six = buildScoreFields("6v6");

  assert.equal(four.length, 20);
  assert.equal(six.length, 28);
  assert.ok(four.every((field) => field.comment === ""));
  assert.ok(six.every((field) => field.comment === ""));
  assert.deepEqual(
    four.filter((field) => field.category === "opening").map((field) => field.side),
    ["P", "D"]
  );
  assert.equal(
    four.filter(
      (field) =>
        field.side === "D" && field.category === "cross_exam" && field.slot === 2
    ).length,
    1
  );
  assert.equal(
    six.filter((field) => field.slot === 3).length,
    8
  );
});

test("score fields map every performance category to the explicit Round roster participant", () => {
  const fields = buildScoreFields("4v4", [], pairing.roleAssignments);

  assert.equal(
    fields.find((field) => field.key === "P:opening:none")?.participantName,
    "Pat Opening"
  );
  assert.equal(
    fields.find((field) => field.key === "P:direct_exam:1")?.participantName,
    "Pat Direct"
  );
  assert.equal(
    fields.find((field) => field.key === "P:witness_direct:1")?.participantName,
    "Pat Witness"
  );
  assert.equal(
    fields.find((field) => field.key === "P:witness_cross:1")?.participantName,
    "Pat Witness"
  );
  assert.equal(
    fields.find((field) => field.key === "D:cross_exam:1")?.participantName,
    "Dana Cross"
  );
  assert.equal(
    fields.find((field) => field.key === "D:closing:none")?.participantName,
    null
  );
});

test("draft restoration retains saved scores, per-score comments, and award nominations", () => {
  const scores = buildScoreFields("4v4", [
    {
      side: "P",
      category: "opening",
      slot: null,
      value: 9,
      comment: "Strong case framing",
    },
    {
      side: "D",
      category: "cross_exam",
      slot: 2,
      value: 7,
      comment: "Good control",
    },
  ]);
  const awards = buildAwardFields([
    {
      category: "attorney",
      side: "P",
      rank: 1,
      studentName: "Alex Advocate",
    },
  ]);

  assert.equal(
    scores.find((field) => field.key === "P:opening:none")?.value,
    "9"
  );
  assert.equal(
    scores.find((field) => field.key === "P:opening:none")?.comment,
    "Strong case framing"
  );
  assert.equal(
    scores.find((field) => field.key === "D:cross_exam:2")?.value,
    "7"
  );
  assert.equal(
    scores.find((field) => field.key === "D:cross_exam:2")?.comment,
    "Good control"
  );
  assert.deepEqual(awards[0], {
    key: "attorney:1",
    category: "attorney",
    rank: 1,
    side: "P",
    studentName: "Alex Advocate",
  });
});

test("live calculations report winners, differential, and exact ties", () => {
  const prosecutionWin = completeFields("4v4", 7).map((field) =>
    field.side === "P" ? { ...field, value: "8" } : field
  );
  assert.deepEqual(calculateBallotPreview(prosecutionWin), {
    complete: true,
    prosecutionTotal: 80,
    defenseTotal: 70,
    differential: 10,
    winner: "P",
    prosecutionBallotWins: 1,
    defenseBallotWins: 0,
  });

  assert.deepEqual(calculateBallotPreview(completeFields("4v4", 8)), {
    complete: true,
    prosecutionTotal: 80,
    defenseTotal: 80,
    differential: 0,
    winner: "TIE",
    prosecutionBallotWins: 0.5,
    defenseBallotWins: 0.5,
  });
  assert.equal(calculateBallotPreview(buildScoreFields("4v4")).complete, false);

  const withComments = completeFields("4v4", 8).map((field, index) => ({
    ...field,
    comment: `Independent note ${index + 1}`,
  }));
  assert.deepEqual(
    calculateBallotPreview(withComments),
    calculateBallotPreview(completeFields("4v4", 8))
  );
});

test("submission payload requires every official score and preserves awards", () => {
  const incomplete = createJudgeBallotContent({
    scoreFields: buildScoreFields("4v4"),
    awardFields: buildAwardFields(),
    generalComments: "",
    requireComplete: true,
  });
  assert.equal(incomplete.kind, "INCOMPLETE");

  const awards = buildAwardFields().map((award) =>
    award.key === "witness:2"
      ? { ...award, side: "D" as const, studentName: "Wendy Witness" }
      : award
  );
  const scoreFields = completeFields("4v4").map((field, index) => ({
    ...field,
    comment: index === 0 ? "  Specific opening feedback.  " : "",
  }));
  const complete = createJudgeBallotContent({
    scoreFields,
    awardFields: awards,
    generalComments: "  Deliberated carefully.  ",
    requireComplete: true,
  });
  assert.equal(complete.kind, "READY");
  if (complete.kind !== "READY") return;
  assert.equal(complete.content.scores.length, 20);
  assert.equal(complete.content.scores[0].comment, "Specific opening feedback.");
  assert.equal(complete.content.scores[1].comment, null);
  assert.deepEqual(complete.content.awardNominations, [
    {
      category: "witness",
      side: "D",
      rank: 2,
      studentName: "Wendy Witness",
    },
  ]);
  assert.equal(complete.content.generalComments, "Deliberated carefully.");
});

test("a draft payload keeps Comments without scores as explicit nulls, never zero", () => {
  const fields = buildScoreFields("4v4").map((field) =>
    field.key === "P:opening:none"
      ? { ...field, comment: "  Strong roadmap, no score yet.  " }
      : field.key === "D:closing:none"
        ? { ...field, value: "6" }
        : field
  );
  const draft = createJudgeBallotContent({
    scoreFields: fields,
    awardFields: buildAwardFields(),
    generalComments: "",
    requireComplete: false,
  });
  assert.equal(draft.kind, "READY");
  if (draft.kind !== "READY") return;
  assert.deepEqual(draft.content.scores, [
    { side: "P", category: "opening", slot: null, value: null, comment: "Strong roadmap, no score yet." },
    { side: "D", category: "closing", slot: null, value: 6, comment: null },
  ]);
  // Submission still refuses the unscored item.
  assert.equal(
    createJudgeBallotContent({ scoreFields: fields, awardFields: buildAwardFields(), generalComments: "", requireComplete: true }).kind,
    "INCOMPLETE"
  );
  // A saved draft row with no value reloads as a blank score with its Comment.
  const reloaded = buildScoreFields("4v4", [
    { side: "P", category: "opening", slot: null, value: null, comment: "Strong roadmap, no score yet." },
  ]);
  const opening = reloaded.find((field) => field.key === "P:opening:none");
  assert.equal(opening?.value, "");
  assert.equal(opening?.comment, "Strong roadmap, no score yet.");
  assert.equal(calculateBallotPreview(reloaded).prosecutionTotal, 0);
  assert.equal(calculateBallotPreview(reloaded).complete, false);
});

test("'Draft saved' requires the server's Ballot to hold exactly what was sent", () => {
  const content = {
    scores: [
      { side: "P" as const, category: "opening", slot: null, value: null, comment: "Keep me." },
      { side: "D" as const, category: "closing", slot: null, value: 6, comment: null },
    ],
    awardNominations: [{ category: "witness" as const, side: "D" as const, rank: 1, studentName: "Wendy" }],
    generalComments: "General.",
  };
  const saved = {
    scores: [
      { side: "D" as const, category: "closing", slot: null, value: 6, comment: null },
      { side: "P" as const, category: "opening", slot: null, value: null, comment: "Keep me." },
    ],
    awardNominations: content.awardNominations,
    generalComments: "General.",
  };
  assert.equal(savedBallotMatchesContent(saved, content), true);
  // A dropped Comment, a changed or missing score, or lost General Comments is not "saved".
  assert.equal(savedBallotMatchesContent({ ...saved, scores: [saved.scores[0]] }, content), false);
  assert.equal(
    savedBallotMatchesContent({ ...saved, scores: [saved.scores[0], { ...saved.scores[1], comment: null }] }, content),
    false
  );
  assert.equal(
    savedBallotMatchesContent({ ...saved, scores: [saved.scores[0], { ...saved.scores[1], value: 0 }] }, content),
    false
  );
  assert.equal(savedBallotMatchesContent({ ...saved, generalComments: null }, content), false);
  assert.equal(savedBallotMatchesContent({ ...saved, awardNominations: [] }, content), false);
});

test("assigned pairing and own-ballot reads use only scoped production endpoints", async () => {
  const tournamentFetch = queuedFetch(
    json([
      {
        id: "tournament-a",
        name: "Tournament A",
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "legacy_v1",
        roles: ["JUDGE"],
      },
      {
        id: "tournament-admin",
        name: "ADMIN-only Tournament",
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
        roles: ["ADMIN"],
      },
      {
        id: "tournament-future-role",
        name: "Future-role Tournament",
        rounds: 4,
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
        roles: ["OBSERVER"],
      },
    ])
  );
  assert.deepEqual(await loadJudgeTournaments(tournamentFetch.implementation), {
    kind: "OK",
    tournaments: [
      {
        id: "tournament-a",
        name: "Tournament A",
        rounds: 4,
        format: "4v4",
      },
    ],
  });
  assert.equal(tournamentFetch.calls[0].input, "/api/tournaments");

  const pairingFetch = queuedFetch(json([pairing]));
  assert.deepEqual(
    await loadAssignedJudgePairings("tournament-a", pairingFetch.implementation),
    { kind: "OK", pairings: [pairing] }
  );
  assert.equal(
    pairingFetch.calls[0].input,
    "/api/judge/pairings?tournamentId=tournament-a"
  );
  assert.equal(pairingFetch.calls[0].init?.credentials, "same-origin");
  assert.equal(pairingFetch.calls[0].init?.cache, "no-store");

  const ballotFetch = queuedFetch(json({ ballot: null }));
  assert.deepEqual(
    await loadJudgeBallot("pairing-a", ballotFetch.implementation),
    { kind: "OK", ballot: null }
  );
  assert.equal(
    ballotFetch.calls[0].input,
    "/api/judge/ballots?pairingId=pairing-a"
  );
});

test("Judge navigation accepts only a tournament in the live JUDGE projection", () => {
  const tournaments = [
    { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" as const },
    { id: "tournament-b", name: "Tournament B", rounds: 4, format: "6v6" as const },
  ];
  assert.equal(
    selectAuthorizedJudgeTournament(tournaments, "tournament-b")?.id,
    "tournament-b"
  );
  assert.equal(
    selectAuthorizedJudgeTournament(tournaments, "foreign-tournament")?.id,
    "tournament-a"
  );
});

test("draft saves and submissions reuse live CSRF and expected revisions", async () => {
  const ballot = {
    id: "ballot-a",
    pairingId: "pairing-a",
    judgeName: "Judge A",
    prosecutionTotal: null,
    defenseTotal: null,
    winnerTeamId: null,
    margin: null,
    generalComments: null,
    provenance: "JUDGE_ONLINE",
    lifecycleStatus: "DRAFT",
    submitted: false,
    scores: [],
    awardNominations: [],
  };
  const content = {
    scores: [],
    awardNominations: [],
    generalComments: null,
  };
  const saveFetch = queuedFetch(
    json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf-a" }),
    json({ ballot, revisionNumber: 4 })
  );
  assert.deepEqual(
    await saveJudgeBallot(
      {
        pairingId: "pairing-a",
        ballotId: "ballot-a",
        expectedRevisionNumber: 3,
        content,
      },
      saveFetch.implementation
    ),
    { kind: "OK", ballot, revisionNumber: 4 }
  );
  assert.equal(saveFetch.calls[1].input, "/api/judge/ballots");
  assert.equal(saveFetch.calls[1].init?.method, "PATCH");
  assert.equal(
    new Headers(saveFetch.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-a"
  );
  assert.deepEqual(JSON.parse(String(saveFetch.calls[1].init?.body)), {
    action: "SAVE",
    ballotId: "ballot-a",
    expectedRevisionNumber: 3,
    ...content,
  });

  const submitFetch = queuedFetch(
    json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf-b" }),
    json({ ballot: { ...ballot, lifecycleStatus: "SUBMITTED", submitted: true }, revisionNumber: 5 })
  );
  const submitted = await submitJudgeBallot(
    {
      ballotId: "ballot-a",
      expectedRevisionNumber: 4,
      content,
    },
    submitFetch.implementation
  );
  assert.equal(submitted.kind, "OK");
  assert.equal(
    JSON.parse(String(submitFetch.calls[1].init?.body)).expectedRevisionNumber,
    4
  );
});

test("conflicts, expired sessions, and failed saves remain bounded", async () => {
  const input = {
    pairingId: "pairing-a",
    ballotId: "ballot-a",
    expectedRevisionNumber: 2,
    content: { scores: [], awardNominations: [], generalComments: null },
  };
  assert.deepEqual(
    await saveJudgeBallot(
      input,
      queuedFetch(
        json({ authenticated: true, user: { id: "user-a" }, csrfToken: "csrf" }),
        json({ error: "CONCURRENT_MODIFICATION" }, 409)
      ).implementation
    ),
    { kind: "CONFLICT" }
  );
  assert.deepEqual(
    await saveJudgeBallot(
      input,
      queuedFetch(json({ authenticated: false }, 401)).implementation
    ),
    { kind: "AUTHENTICATION_REQUIRED" }
  );
  assert.deepEqual(
    await saveJudgeBallot(
      input,
      queuedFetch(new Error("offline")).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("Judge portal restores modern sessions and contains no legacy or browser-stored authority", () => {
  const source = [
    readFileSync("app/judge/page.tsx", "utf8"),
    readFileSync("app/judge/judge-portal.tsx", "utf8"),
  ].join("\n");
  assert.match(source, /restoreAuthenticationContext/);
  assert.match(source, /loadAssignedJudgePairings/);
  assert.match(source, /loadJudgeBallot/);
  assert.match(source, /saveJudgeBallot/);
  assert.match(source, /submitJudgeBallot/);
  assert.match(source, /beforeunload/);
  assert.match(source, /expectedRevisionNumber/);
  assert.match(source, /SubmissionConfirmation/);
  assert.match(source, /lifecycleStatus === "SUBMITTED"/);
  assert.match(source, /lifecycleStatus === "REOPENED"/);
  assert.match(source, /field\.participantName/);
  assert.match(source, /Unassigned participant/);
  assert.doesNotMatch(
    source,
    /localStorage|sessionStorage|numtAccount|accessCode|\/api\/login|judgeId|identityId|console\.(log|error)/
  );
});

test("both award pickers expose the complete combined rosters regardless of preferred role or Round roster", () => {
  const awards = buildAwardFields([]);
  const everyone = pairing.teamMembers.map((member) => `${member.side}:${member.name}`);
  for (const key of ["attorney:1", "attorney:4", "witness:1", "witness:4"]) {
    const award = awards.find((item) => item.key === key)!;
    // No side chosen and with a side chosen: still both full rosters.
    assert.deepEqual(
      awardCandidates(award, awards, pairing).map((member) => `${member.side}:${member.name}`),
      everyone,
      key
    );
    assert.deepEqual(
      awardCandidates({ ...award, side: "D" }, awards, pairing).map((member) => `${member.side}:${member.name}`),
      everyone,
      `${key} with side`
    );
  }
  // A Witness-preferred member is an attorney candidate and vice versa.
  const attorneyNames = awardCandidates(awards[0]!, awards, pairing).map((member) => member.name);
  assert.ok(attorneyNames.includes("Pat Witness") && attorneyNames.includes("Dana Witness"));
  const witness = awards.find((item) => item.key === "witness:1")!;
  assert.ok(awardCandidates(witness, awards, pairing).some((member) => member.name === "Pat Spare"));
});

test("award pickers exclude duplicates only within the same category", () => {
  const awards = buildAwardFields([
    { category: "attorney", side: "P", rank: 1, studentName: "Pat Direct" },
  ]);
  const attorneyTwo = awards.find((item) => item.key === "attorney:2")!;
  const witnessOne = awards.find((item) => item.key === "witness:1")!;
  const attorneyOne = awards.find((item) => item.key === "attorney:1")!;
  assert.ok(!awardCandidates(attorneyTwo, awards, pairing).some((member) => member.name === "Pat Direct"));
  // The same student can still be ranked as a witness, and rank 1 keeps its own choice.
  assert.ok(awardCandidates(witnessOne, awards, pairing).some((member) => member.name === "Pat Direct"));
  assert.ok(awardCandidates(attorneyOne, awards, pairing).some((member) => member.name === "Pat Direct"));
  // Same name on the other team is a different student.
  const withTwin = { teamMembers: [...pairing.teamMembers, { side: "D" as const, name: "Pat Direct", preferredRole: null }] };
  assert.ok(awardCandidates(attorneyTwo, awards, withTwin).some((member) => member.side === "D" && member.name === "Pat Direct"));
});

test("participant names never mark the Ballot as having unsaved changes", async () => {
  const { ballotEditorFingerprint } = await import("../lib/ballots/judge-ballot-portal");
  const awardFields = buildAwardFields();
  const withoutRoster = buildScoreFields("4v4", [], []);
  const withRoster = buildScoreFields("4v4", [], [
    { side: "P", role: "opening", witnessSlot: null, participantName: "Pat Opening", memberId: "m-1" },
  ]);
  assert.equal(withRoster.find((field) => field.key === "P:opening:none")?.participantName, "Pat Opening");
  assert.equal(
    ballotEditorFingerprint({ scoreFields: withoutRoster, awardFields, generalComments: "" }),
    ballotEditorFingerprint({ scoreFields: withRoster, awardFields, generalComments: "" })
  );
  // Scores, comments, awards, and General Comments still count.
  const scored = withRoster.map((field) =>
    field.key === "P:opening:none" ? { ...field, value: "8" } : field
  );
  assert.notEqual(
    ballotEditorFingerprint({ scoreFields: withRoster, awardFields, generalComments: "" }),
    ballotEditorFingerprint({ scoreFields: scored, awardFields, generalComments: "" })
  );
});

test("every score category maps to the Round roster role its participant performs", async () => {
  const { rosterRoleForCategory } = await import("../lib/ballots/judge-ballot-portal");
  assert.deepEqual(
    ["opening", "direct_exam", "witness_direct", "witness_cross", "cross_exam", "closing", "other"].map(
      rosterRoleForCategory
    ),
    ["opening", "direct_attorney", "witness", "witness", "cross_attorney", "closing", null]
  );
});

test("participant selections save one role with CSRF and report conflicts, locks, and failures", async () => {
  const { saveJudgeRosterRole } = await import("../lib/ballots/judge-ballot-portal");
  const recorded = {
    side: "D",
    role: "cross_attorney",
    witnessSlot: 1,
    participantName: "Dana Cross",
    memberId: "m-dana",
  };
  const input = {
    pairingId: "pairing-1",
    side: "D" as const,
    role: "cross_attorney" as const,
    witnessSlot: 1,
    memberId: "m-dana",
    expectedMemberId: null,
  };
  const ok = queuedFetch(
    json({ authenticated: true, csrfToken: "csrf-live" }),
    json({ roleAssignments: [recorded] })
  );
  assert.deepEqual(await saveJudgeRosterRole(input, ok.implementation), {
    kind: "OK",
    roleAssignments: [recorded],
  });
  const patch = ok.calls[1];
  assert.equal(String(patch?.input), "/api/rosters");
  assert.equal(patch?.init?.method, "PATCH");
  assert.equal(new Headers(patch?.init?.headers).get("x-numt-csrf"), "csrf-live");
  assert.deepEqual(JSON.parse(String(patch?.init?.body)), input);

  const changed = queuedFetch(
    json({ authenticated: true, csrfToken: "csrf-live" }),
    json({ error: "CONCURRENT_MODIFICATION", roleAssignments: [{ ...recorded, participantName: "Other", memberId: "m-other" }] }, 409)
  );
  const conflict = await saveJudgeRosterRole(input, changed.implementation);
  assert.equal(conflict.kind, "CHANGED");
  assert.equal(conflict.kind === "CHANGED" && conflict.roleAssignments[0]?.participantName, "Other");

  const locked = queuedFetch(
    json({ authenticated: true, csrfToken: "csrf-live" }),
    json({ error: "BALLOT_SUBMITTED" }, 409)
  );
  assert.deepEqual(await saveJudgeRosterRole(input, locked.implementation), { kind: "BALLOT_SUBMITTED" });

  for (const [status, kind] of [
    [403, "FORBIDDEN"],
    [404, "FORBIDDEN"],
    [400, "INVALID"],
    [503, "UNAVAILABLE"],
  ] as const) {
    const failed = queuedFetch(
      json({ authenticated: true, csrfToken: "csrf-live" }),
      json({ error: "X" }, status)
    );
    assert.deepEqual(await saveJudgeRosterRole(input, failed.implementation), { kind });
  }
  const offline = queuedFetch(json({ authenticated: true, csrfToken: "csrf-live" }), new Error("offline"));
  assert.deepEqual(await saveJudgeRosterRole(input, offline.implementation), { kind: "UNAVAILABLE" });
  // A malformed success body is never reported as saved.
  const malformed = queuedFetch(
    json({ authenticated: true, csrfToken: "csrf-live" }),
    json({ roleAssignments: [{ side: "X" }] })
  );
  assert.deepEqual(await saveJudgeRosterRole(input, malformed.implementation), { kind: "UNAVAILABLE" });
});

test("the Judge Ballot offers participant selectors and one student picker per award rank", () => {
  const source = readFileSync("app/judge/judge-portal.tsx", "utf8");
  assert.match(source, /function ParticipantSelect\(/);
  assert.match(source, /saveJudgeRosterRole\(\{/);
  // The side select survives only for typed names when no members are imported.
  assert.match(source, /pickFromMembers \? \(\s*<AwardStudentSelect/);
});
