import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  correctAdminPaperBallot,
  createAdminPaperBallot,
  loadAdminBallotPairings,
  loadAdminBallotTeamMembers,
  loadAdminEditableBallot,
  updateAdminPairingAllLoss,
  type AdminBallotContent,
} from "../lib/authorization/admin-ballot-entry-client";

type FetchCall = Readonly<{
  input: RequestInfo | URL;
  init: RequestInit | undefined;
}>;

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

const pairing = {
  id: "pairing-a",
  roundNumber: 2,
  prosecutionId: "team-p",
  defenseId: "team-d",
  room: "Courtroom 2",
  prosecutionAllLossPenalty: false,
  defenseAllLossPenalty: false,
  presidingJudgeName: "Judge One",
  scoringJudgeNames: "Judge Two",
  prosecutionTeam: {
    id: "team-p",
    teamNumber: "101",
    name: "Prosecution Academy",
  },
  defenseTeam: {
    id: "team-d",
    teamNumber: "202",
    name: "Defense Institute",
  },
};

const scores: AdminBallotContent["scores"] = [
  {
    side: "P",
    category: "opening",
    slot: null,
    value: 8,
    comment: "Clear theory",
  },
  {
    side: "D",
    category: "opening",
    slot: null,
    value: 7,
    comment: null,
  },
];

const awards: AdminBallotContent["awardNominations"] = [
  {
    category: "attorney",
    side: "P",
    rank: 1,
    studentName: "Student One",
  },
];

const ballot = {
  id: "ballot-a",
  pairingId: pairing.id,
  judgeName: "Judge One",
  provenance: "ADMIN_PAPER",
  lifecycleStatus: "SUBMITTED",
  submitted: true,
  revisionNumber: 1,
  pairing: { tournamentId: "tournament-a" },
  scores,
  awardNominations: awards,
};

const authenticated = {
  authenticated: true,
  user: { id: "admin-a" },
  csrfToken: "csrf-token",
};

test("ADMIN ballot loaders accept only bounded tournament data", async () => {
  const pairingFetch = queuedFetch(json([pairing]));
  assert.deepEqual(
    await loadAdminBallotPairings("tournament/a", pairingFetch.implementation),
    { kind: "SUCCESS", pairings: [pairing] }
  );
  assert.equal(
    pairingFetch.calls[0].input,
    "/api/pairings?tournamentId=tournament%2Fa"
  );
  assert.equal(pairingFetch.calls[0].init?.cache, "no-store");
  assert.equal(pairingFetch.calls[0].init?.credentials, "same-origin");

  assert.deepEqual(
    await loadAdminBallotPairings(
      "tournament-a",
      queuedFetch(
        json([{ ...pairing, defenseAllLossPenalty: true }])
      ).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadAdminBallotPairings(
      "tournament-a",
      queuedFetch(
        json([
          {
            ...pairing,
            defenseTeam: { ...pairing.defenseTeam, id: "foreign-team" },
          },
        ])
      ).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
});

test("ADMIN ballot member and correction loaders fail closed", async () => {
  const memberFetch = queuedFetch(
    json([{ id: "member-a", name: "Student One", preferredRole: "Attorney" }])
  );
  assert.deepEqual(
    await loadAdminBallotTeamMembers("team/a", memberFetch.implementation),
    {
      kind: "SUCCESS",
      members: [
        { id: "member-a", name: "Student One", preferredRole: "Attorney" },
      ],
    }
  );
  assert.equal(memberFetch.calls[0].input, "/api/team-members?teamId=team%2Fa");

  assert.deepEqual(
    await loadAdminEditableBallot(
      "ballot/a",
      queuedFetch(json(ballot)).implementation
    ),
    { kind: "SUCCESS", ballot }
  );
  assert.equal(ballot.scores[0].comment, "Clear theory");
  assert.deepEqual(
    await loadAdminEditableBallot(
      "ballot-a",
      queuedFetch(json({ ...ballot, revisionNumber: 0 })).implementation
    ),
    { kind: "UNAVAILABLE" }
  );
  assert.deepEqual(
    await loadAdminEditableBallot(
      "ballot-a",
      queuedFetch(json({}, 401)).implementation
    ),
    { kind: "ANONYMOUS" }
  );
  assert.deepEqual(
    await loadAdminEditableBallot(
      "ballot-a",
      queuedFetch(json({}, 403)).implementation
    ),
    { kind: "FORBIDDEN" }
  );
});

test("ADMIN paper-ballot mutations use modern Session CSRF", async () => {
  const content = {
    judgeName: "Judge One",
    scores,
    awardNominations: ballot.awardNominations,
  };
  const responseBallot = {
    ...ballot,
    prosecutionTotal: 8,
    defenseTotal: 7,
    margin: 1,
  };
  const createFetch = queuedFetch(json(authenticated), json(responseBallot));
  const created = await createAdminPaperBallot(
    { pairingId: pairing.id, content },
    createFetch.implementation
  );
  assert.equal(created.kind, "SUCCESS");
  assert.equal(createFetch.calls[0].input, "/api/auth/me");
  assert.equal(createFetch.calls[1].input, "/api/ballots");
  assert.equal(createFetch.calls[1].init?.method, "POST");
  assert.equal(
    new Headers(createFetch.calls[1].init?.headers).get("x-numt-csrf"),
    "csrf-token"
  );
  assert.deepEqual(JSON.parse(String(createFetch.calls[1].init?.body)), {
    pairingId: pairing.id,
    ...content,
  });

  const correctionFetch = queuedFetch(json(authenticated), json(responseBallot));
  const corrected = await correctAdminPaperBallot(
    {
      ballotId: ballot.id,
      expectedRevisionNumber: 1,
      reason: "Corrected transcription",
      content,
    },
    correctionFetch.implementation
  );
  assert.equal(corrected.kind, "SUCCESS");
  assert.equal(correctionFetch.calls[1].init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(correctionFetch.calls[1].init?.body)), {
    ballotId: ballot.id,
    expectedRevisionNumber: 1,
    reason: "Corrected transcription",
    ...content,
  });
});

test("All Loss mutation and conflicts remain bounded", async () => {
  const allLossFetch = queuedFetch(json(authenticated), json({ ok: true }));
  assert.deepEqual(
    await updateAdminPairingAllLoss(
      pairing.id,
      true,
      allLossFetch.implementation
    ),
    { kind: "SUCCESS" }
  );
  assert.equal(allLossFetch.calls[1].init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(allLossFetch.calls[1].init?.body)), {
    id: pairing.id,
    allLossPenalty: true,
  });

  const conflictFetch = queuedFetch(
    json(authenticated),
    json({ error: "CONCURRENT_MODIFICATION" }, 409)
  );
  assert.deepEqual(
    await correctAdminPaperBallot(
      {
        ballotId: ballot.id,
        expectedRevisionNumber: 1,
        reason: "Correction",
        content: {
          judgeName: ballot.judgeName,
          scores,
          awardNominations: [],
        },
      },
      conflictFetch.implementation
    ),
    { kind: "CONFLICT", error: "CONCURRENT_MODIFICATION" }
  );
});

test("Paper Ballot Entry never claims an unconfirmed save failed and explains a repeated entry", () => {
  const source = readFileSync("app/ballots/page.tsx", "utf8");
  assert.doesNotMatch(source, /No success was recorded/);
  assert.match(source, /could not confirm whether this ballot was saved/);
  assert.match(source, /Check Ballot Review/);
  assert.match(source, /result\.error === "DUPLICATE_JUDGE_BALLOT"/);
});
