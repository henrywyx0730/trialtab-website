import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createRoundFeedbackExportHandlers } from "../lib/authorization/round-feedback-export";
import { caseSideLabel } from "../lib/case-sides";
import { loadFeedbackFont } from "../lib/feedback-pdf/feedback-font";
import {
  fileSegment,
  planRoundFeedback,
  type RoundBallotRecord,
  type RoundPairingRecord,
} from "../lib/feedback-pdf/round-feedback-plan";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import { compactText, extractPdfContentStreams, extractPdfPages } from "./e2e/support/pdf-text";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";
import { readNestedZip } from "./feedback-archive-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

// ---------------------------------------------------------------- planning

const team = (teamNumber: string, name: string | null = null) => ({ id: `team-${teamNumber}`, teamNumber, name });

function ballot(id: string, judgeName: string, overrides: Partial<RoundBallotRecord> = {}): RoundBallotRecord {
  return {
    id,
    judgeName,
    lifecycleStatus: "SUBMITTED",
    submitted: true,
    generalComments: null,
    comments: [
      { side: "P", category: "opening", slot: null, comment: `P comment ${id}` },
      { side: "D", category: "opening", slot: null, comment: `D comment ${id}` },
    ],
    ...overrides,
  };
}

function pairing(id: string, p: string, d: string, ballots: RoundBallotRecord[]): RoundPairingRecord {
  return {
    id,
    roundNumber: 1,
    isChampionship: false,
    prosecutionTeam: team(p),
    defenseTeam: team(d),
    roleAssignments: [],
    ballots,
  };
}

const plan = (pairings: RoundPairingRecord[]) =>
  planRoundFeedback({ tournamentName: "NUMT 2026 Fall", format: "4v4", roundNumber: 1, pairings });

test("one submitted Ballot produces two team-specific PDFs with predictable paths", () => {
  const result = plan([pairing("x", "9", "1", [ballot("b1", "Henry Wu")])]);
  assert.equal(result.archiveName, "NUMT-2026-Fall-Round-1-Feedback.zip");
  assert.equal(result.eligibleBallots, 1);
  assert.deepEqual(
    result.documents.map((document) => [document.path, document.side]),
    [
      ["Team-9-Round-1-Feedback.zip/Round-1-P-Team-9-Henry-Wu.pdf", "P"],
      ["Team-1-Round-1-Feedback.zip/Round-1-D-Team-1-Henry-Wu.pdf", "D"],
    ]
  );
  // Team ZIPs are listed in team-number order.
  assert.deepEqual(
    result.teamArchives.map((archive) => archive.name),
    ["Team-1-Round-1-Feedback.zip", "Team-9-Round-1-Feedback.zip"]
  );
});

test("two Judges on one pairing produce four PDFs; a five-pairing round produces twenty", () => {
  assert.equal(plan([pairing("x", "9", "1", [ballot("a", "Henry Wu"), ballot("b", "Shelley Wang")])]).documents.length, 4);
  const full = plan(
    Array.from({ length: 5 }, (_, index) =>
      pairing(`p${index}`, String(index * 2 + 2), String(index * 2 + 1), [
        ballot(`a${index}`, "Henry Wu"),
        ballot(`b${index}`, "Shelley Wang"),
      ])
    )
  );
  assert.equal(full.eligibleBallots, 10);
  assert.equal(full.documents.length, 20);
  assert.equal(new Set(full.documents.map((document) => document.path)).size, 20);
  // Ten team ZIPs, Team 1 … Team 10, each holding only that team's PDFs.
  assert.deepEqual(
    full.teamArchives.map((archive) => archive.name),
    Array.from({ length: 10 }, (_, index) => `Team-${index + 1}-Round-1-Feedback.zip`)
  );
  for (const document of full.documents) {
    const team = document.side === "P" ? document.source.prosecutionTeam : document.source.defenseTeam;
    assert.equal(document.teamId, team.id);
    assert.equal(document.teamArchive, `Team-${team.teamNumber}-Round-1-Feedback.zip`);
    assert.match(document.fileName, new RegExp(`^Round-1-${document.side}-Team-${team.teamNumber}-`));
  }
  for (const archive of full.teamArchives) {
    assert.equal(full.documents.filter((document) => document.teamArchive === archive.name).length, 2);
  }
});

test("drafts, reopened Ballots, and empty pairings are reported, never exported", () => {
  const result = plan([
    pairing("x", "9", "1", [
      ballot("ok", "Henry Wu"),
      ballot("draft", "Draft Judge", { lifecycleStatus: "DRAFT", submitted: false }),
      ballot("reopened", "Reopened Judge", { lifecycleStatus: "REOPENED", submitted: false }),
    ]),
    pairing("y", "3", "4", []),
  ]);
  assert.equal(result.eligibleBallots, 1);
  assert.equal(result.documents.length, 2);
  assert.ok(result.documents.every((document) => document.ballotId === "ok"));
  assert.deepEqual(result.skipped, [
    { pairingLabel: "π Team 3 v. Δ Team 4", judgeName: null, reason: "No Ballot entered" },
    { pairingLabel: "π Team 9 v. Δ Team 1", judgeName: "Draft Judge", reason: "Draft — not submitted" },
    { pairingLabel: "π Team 9 v. Δ Team 1", judgeName: "Reopened Judge", reason: "Reopened — awaiting resubmission" },
  ]);
  const empty = plan([]);
  assert.equal(empty.documents.length, 0);
  assert.equal(empty.eligibleBallots, 0);
});

test("duplicate and unsafe names never collide or escape their folder", () => {
  const result = plan([
    pairing("x", "9", "1", [ballot("a", "Judge Same"), ballot("b", "Judge Same"), ballot("c", "../../etc/passwd"), ballot("d", "王 法官")]),
  ]);
  const paths = result.documents.map((document) => document.path);
  assert.equal(new Set(paths).size, paths.length);
  assert.ok(paths.includes("Team-9-Round-1-Feedback.zip/Round-1-P-Team-9-Judge-Same.pdf"));
  assert.ok(paths.includes("Team-9-Round-1-Feedback.zip/Round-1-P-Team-9-Judge-Same-2.pdf"));
  assert.ok(paths.includes("Team-9-Round-1-Feedback.zip/Round-1-P-Team-9-etc-passwd.pdf"));
  assert.ok(paths.includes("Team-1-Round-1-Feedback.zip/Round-1-D-Team-1-王-法官.pdf"));
  for (const path of paths) {
    assert.equal(path.split("/").length, 2);
    assert.ok(!path.includes(".."));
    assert.doesNotMatch(path, /[\\:*?"<>|]/);
  }
  assert.equal(fileSegment("   ", "Judge"), "Judge");
});

test("case-side labels: civil by default, criminal available, P/D unchanged", () => {
  assert.deepEqual(caseSideLabel("P"), { side: "P", symbol: "π", ascii: "P", name: "Plaintiff", full: "π Plaintiff" });
  assert.deepEqual(caseSideLabel("D"), { side: "D", symbol: "Δ", ascii: "D", name: "Defense", full: "Δ Defense" });
  assert.equal(caseSideLabel("P", "criminal").name, "Prosecution");
  assert.equal(caseSideLabel("D", "criminal").full, "Δ Defense");
});

// ---------------------------------------------------------------- handlers

const origin = "https://numt.example";
const now = new Date("2026-11-21T10:00:00.000Z");
const configuration = parseSessionSecurityConfiguration({ applicationOrigin: origin, environment: "test" });
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 57).toString("base64")}`,
});

const longComment = Array.from(
  { length: 70 },
  (_, line) => `Line ${line + 1}: thorough foundation and composed redirect under pressure.`
).join("\n");
const chinese = "开场陈述很有说服力，逻辑清晰。\n建议：放慢语速！“引号”与（括号）。";

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-round-feedback-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });
  await database.tournament.createMany({
    data: [
      { id: "t-a", name: "NUMT 2026 Fall", rounds: 4, format: "4v4" },
      { id: "t-b", name: "Other Invitational", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({
    data: ["admin-a", "admin-b", "judge-a", "participant-a", "outsider"].map((id) => ({ id })),
  });
  await database.tournamentMembership.createMany({
    data: [
      { id: "m1", userId: "admin-a", tournamentId: "t-a", role: "ADMIN" },
      { id: "m2", userId: "admin-b", tournamentId: "t-b", role: "ADMIN" },
      { id: "m3", userId: "judge-a", tournamentId: "t-a", role: "JUDGE" },
      { id: "m4", userId: "participant-a", tournamentId: "t-a", role: "PARTICIPANT" },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: Array.from({ length: 10 }, (_, index) => ({
      id: `team-${index + 1}`,
      tournamentId: "t-a",
      teamNumber: String(index + 1),
      name: `School ${index + 1}`,
    })),
  });
  await database.team.create({ data: { id: "team-b", tournamentId: "t-b", teamNumber: "1" } });
  await database.teamMember.create({ data: { id: "member-9", teamId: "team-9", name: "Avery Roster" } });

  // Round 1: five pairings, two submitted Ballots each, plus one draft and one
  // reopened Ballot that must be excluded. Round 2 exists but has no Ballots.
  const round1 = [
    ["9", "1"],
    ["2", "3"],
    ["4", "5"],
    ["6", "7"],
    ["8", "10"],
  ];
  for (const [index, [p, d]] of round1.entries()) {
    await database.pairing.create({
      data: { id: `r1-${index}`, tournamentId: "t-a", roundNumber: 1, prosecutionId: `team-${p}`, defenseId: `team-${d}`, room: `Room ${index}` },
    });
    for (const judge of ["Henry Wu", "Shelley Wang"]) {
      const id = `r1-${index}-${judge.split(" ")[0].toLowerCase()}`;
      await database.ballot.create({
        data: {
          id,
          pairingId: `r1-${index}`,
          judgeName: judge,
          prosecutionTotal: 97,
          defenseTotal: 83,
          winnerTeamId: `team-${p}`,
          margin: 14,
          lifecycleStatus: "SUBMITTED",
          submitted: true,
          generalComments: `GENERAL ${id}: both teams discussed.`,
        },
      });
      await database.score.createMany({
        data: [
          { id: `${id}-po`, ballotId: id, side: "P", category: "opening", value: 9, comment: `PCOMMENT ${id}` },
          { id: `${id}-do`, ballotId: id, side: "D", category: "opening", value: 6, comment: `DCOMMENT ${id}` },
          { id: `${id}-pd`, ballotId: id, side: "P", category: "direct_exam", slot: 1, value: 7, comment: index === 0 ? longComment : null },
          { id: `${id}-pw`, ballotId: id, side: "P", category: "witness_direct", slot: 1, value: 8, comment: index === 0 ? chinese : "" },
          { id: `${id}-dc`, ballotId: id, side: "D", category: "cross_exam", slot: 1, value: 10, comment: `DCROSS ${id}` },
        ],
      });
      await database.awardNomination.createMany({
        data: [1, 2, 3, 4].flatMap((rank) => [
          { id: `${id}-aa${rank}`, ballotId: id, teamId: `team-${p}`, studentName: `NomineeAttorney ${rank}`, category: "attorney", side: "P", rank, points: 5 - rank },
          { id: `${id}-aw${rank}`, ballotId: id, teamId: `team-${d}`, studentName: `NomineeWitness ${rank}`, category: "witness", side: "D", rank, points: 5 - rank },
        ]),
      });
    }
  }
  await database.roundRoleAssignment.create({
    data: { id: "roster-9", pairingId: "r1-0", teamId: "team-9", memberId: "member-9", side: "P", role: "opening" },
  });
  await database.ballot.createMany({
    data: [
      { id: "r1-draft", pairingId: "r1-1", judgeName: "Draft Judge", lifecycleStatus: "DRAFT", submitted: false, generalComments: "DRAFT SECRET" },
      { id: "r1-reopened", pairingId: "r1-2", judgeName: "Reopened Judge", lifecycleStatus: "REOPENED", submitted: false },
    ],
  });
  await database.score.create({ data: { id: "draft-s", ballotId: "r1-draft", side: "P", category: "opening", value: 5, comment: "DRAFT COMMENT" } });
  await database.pairing.create({ data: { id: "r2-0", tournamentId: "t-a", roundNumber: 2, prosecutionId: "team-1", defenseId: "team-2" } });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<string, Awaited<ReturnType<typeof sessions.createForUser>>>();
  for (const userId of ["admin-a", "admin-b", "judge-a", "participant-a", "outsider"]) {
    issued.set(userId, await sessions.createForUser({ userId, now }));
  }
  const requestSessions = createSessionRequestService({
    lifecycleService: sessions,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeyring,
    async renewCookie() {},
  });
  const authorization = createAuthenticatedAuthorizationService({
    policy: createAuthorizationPolicyService({ database }),
    resolveAuthenticatedRequest: requestSessions.resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation: requestSessions.validateAuthenticatedRequestMutation,
  });
  const handlers = createRoundFeedbackExportHandlers({
    database,
    authenticateRead: authorization.authenticateRead,
    authenticateMutation: authorization.authenticateMutation,
    loadFont: loadFeedbackFont,
    now: () => now,
  });

  function get(query: string, userId?: string) {
    const headers = new Headers();
    if (userId) headers.set("cookie", `${configuration.cookieName}=${issued.get(userId)!.token}`);
    return handlers.preview(new Request(`${origin}/api/feedback/round?${query}`, { headers }));
  }
  function post(body: unknown, userId?: string, csrf = true) {
    const headers = new Headers({ origin, "sec-fetch-site": "same-origin", "content-type": "application/json" });
    if (userId) {
      const session = issued.get(userId)!;
      headers.set("cookie", `${configuration.cookieName}=${session.token}`);
      if (csrf) headers.set("x-numt-csrf", createSessionCsrfToken(session.session.id, csrfKeyring));
    }
    return handlers.exportArchive(
      new Request(`${origin}/api/feedback/round`, { method: "POST", headers, body: JSON.stringify(body) })
    );
  }
  return { temporary, database, get, post };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function fixture(run: (context: Fixture) => Promise<void>) {
  const context = await makeFixture();
  try {
    await run(context);
  } finally {
    await context.database.$disconnect();
    context.temporary.cleanup();
  }
}

async function snapshot(database: PrismaClient) {
  return JSON.stringify(
    await database.ballot.findMany({
      orderBy: { id: "asc" },
      include: { scores: { orderBy: { id: "asc" } }, awardNominations: { orderBy: { id: "asc" } }, revisions: true },
    })
  ) + JSON.stringify(await database.roundRoleAssignment.findMany({ orderBy: { id: "asc" } }));
}

const allowedLabels = [
  "NUMT 2026 Fall",
  ...Array.from({ length: 10 }, (_, index) => `Team ${index + 1}`),
  ...Array.from({ length: 10 }, (_, index) => `School ${index + 1}`),
  "Round 1",
  "Witness 1",
  "Witness 2",
  ...Array.from({ length: 70 }, (_, line) => `Line ${line + 1}:`),
].map(compactText).sort((a, b) => b.length - a.length);

function assertConfidential(text: string, context: string) {
  const compact = compactText(text);
  let remaining = compact;
  for (const label of allowedLabels) remaining = remaining.split(label).join("|");
  // Ballot ids like r1-0 appear inside comment markers; strip those markers too.
  remaining = remaining.replace(/r\d-\d-(henry|shelley)/g, "|");
  assert.doesNotMatch(remaining, /\d/, `${context}: numeral outside labels: ${remaining.match(/.{0,30}\d.{0,30}/)?.[0]}`);
  for (const pattern of [/score/i, /total/i, /individualawards/i, /outstanding/i, /rank/i, /nominee/i, /(plaintiff|defendant|prosecution|defense)wins/i, /differential/i, /margin/i, /winner/i, /result/i, /standing/i]) {
    assert.doesNotMatch(compact, pattern, `${context}: ${pattern}`);
  }
}

test("batch export is ADMIN-only, validated, and tournament-scoped", () =>
  fixture(async ({ get, post }) => {
    assert.equal((await get("tournamentId=t-a&round=1")).status, 401);
    assert.equal((await post({ tournamentId: "t-a", roundNumber: 1 })).status, 401);
    for (const userId of ["admin-b", "judge-a", "participant-a", "outsider"]) {
      const preview = await get("tournamentId=t-a&round=1", userId);
      assert.ok([403, 404].includes(preview.status), `${userId} preview ${preview.status}`);
      assert.equal(preview.headers.get("cache-control"), "private, no-store");
      assert.doesNotMatch(await preview.text(), /COMMENT|GENERAL|Henry|School/);
      const archive = await post({ tournamentId: "t-a", roundNumber: 1 }, userId);
      assert.ok([403, 404].includes(archive.status), `${userId} export ${archive.status}`);
      assert.notEqual(archive.headers.get("content-type"), "application/zip");
    }
    // CSRF is required for the export.
    assert.equal((await post({ tournamentId: "t-a", roundNumber: 1 }, "admin-a", false)).status, 403);
    for (const query of ["tournamentId=t-a", "tournamentId=t-a&round=0", "tournamentId=t-a&round=abc", "round=1"]) {
      assert.equal((await get(query, "admin-a")).status, 400, query);
    }
    assert.equal((await post({ tournamentId: "t-a", roundNumber: "1; drop" }, "admin-a")).status, 400);
    assert.equal((await post({ tournamentId: "t-a", roundNumber: 1, generalComments: [{ ballotId: "x", sides: ["Q"] }] }, "admin-a")).status, 400);
  }));

test("review summary counts eligible Ballots, lists exclusions, and holds General Comments for approval", () =>
  fixture(async ({ get }) => {
    const response = await get("tournamentId=t-a&round=1", "admin-a");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const text = await response.text();
    assert.doesNotMatch(text, /"value"|Total|winner|margin|Nominee|award|DRAFT SECRET|DRAFT COMMENT/i);
    const body = JSON.parse(text) as {
      eligibleBallots: number;
      documentCount: number;
      teamArchiveCount: number;
      archiveName: string;
      files: string[];
      skipped: { judgeName: string | null; reason: string }[];
      generalComments: { ballotId: string }[];
    };
    assert.equal(body.eligibleBallots, 10);
    assert.equal(body.documentCount, 20);
    assert.equal(body.archiveName, "NUMT-2026-Fall-Round-1-Feedback.zip");
    assert.equal(body.files.length, 20);
    assert.equal(body.teamArchiveCount, 10);
    assert.deepEqual(
      body.skipped.map((item) => [item.judgeName, item.reason]).sort(),
      [["Draft Judge", "Draft — not submitted"], ["Reopened Judge", "Reopened — awaiting resubmission"]]
    );
    assert.equal(body.generalComments.length, 10);

    const empty = (await (await get("tournamentId=t-a&round=2", "admin-a")).json()) as { documentCount: number; skipped: unknown[] };
    assert.equal(empty.documentCount, 0);
    assert.equal(empty.skipped.length, 1);
  }));

test("a full round exports ten team ZIPs of confidential, team-only PDFs in one ZIP without writing anything", () =>
  fixture(async ({ database, post }) => {
    const before = await snapshot(database);
    const response = await post(
      {
        tournamentId: "t-a",
        roundNumber: 1,
        // One Judge's General Comments approved for the π team only; another
        // Judge's approved for both teams of that pairing.
        generalComments: [
          { ballotId: "r1-0-henry", sides: ["P"] },
          { ballotId: "r1-1-shelley", sides: ["P", "D"] },
        ],
      },
      "admin-a"
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/zip");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.match(response.headers.get("content-disposition") ?? "", /filename="NUMT-2026-Fall-Round-1-Feedback\.zip"/);
    const archive = Buffer.from(await response.arrayBuffer());
    const { teams, files: entries, archiveComment } = readNestedZip(archive);
    assert.equal(archiveComment, 0);
    // The round ZIP holds only the ten team ZIPs, in team-number order, stored
    // (each team ZIP is itself compressed). No loose PDFs, folders, or extras.
    assert.deepEqual(
      teams.map((team) => team.name),
      Array.from({ length: 10 }, (_, index) => `Team-${index + 1}-Round-1-Feedback.zip`)
    );
    assert.ok(teams.every((team) => team.method === 0 && team.extraLength === 0 && team.commentLength === 0 && team.utf8));
    assert.ok(teams.every((team) => team.inner.archiveComment === 0));
    assert.ok(teams.every((team) => team.inner.entries.every((entry) => entry.method === 8)));
    // Recipient isolation: each team ZIP holds exactly that team's two PDFs
    // (one per Judge) and nothing addressed to any other team.
    for (const team of teams) {
      const teamNumber = /^Team-(\d+)-/.exec(team.name)?.[1];
      assert.deepEqual(
        team.inner.entries.map((entry) => entry.name.replace(/-(Henry-Wu|Shelley-Wang)\.pdf$/, "")).sort(),
        [`Round-1-${["9", "2", "4", "6", "8"].includes(teamNumber ?? "") ? "P" : "D"}-Team-${teamNumber}`, `Round-1-${["9", "2", "4", "6", "8"].includes(teamNumber ?? "") ? "P" : "D"}-Team-${teamNumber}`],
        team.name
      );
    }
    assert.equal(entries.length, 20);
    assert.ok(entries.every((entry) => entry.extraLength === 0 && entry.commentLength === 0 && entry.utf8));
    assert.ok(entries.every((entry) => /^Team-(\d+)-Round-1-Feedback\.zip\/Round-1-(P|D)-Team-\1-(Henry-Wu|Shelley-Wang)\.pdf$/.test(entry.name)));
    // Raw archive bytes: no score values, totals, or nominee names anywhere.
    assert.ok(!archive.includes(Buffer.from("Nominee")));

    const pairings = [["9", "1"], ["2", "3"], ["4", "5"], ["6", "7"], ["8", "10"]];
    for (const entry of entries) {
      const [, file] = entry.name.split("/");
      const [, , sideAscii, , teamNumber, ...judgeParts] = file.replace(/\.pdf$/, "").split("-");
      const side = sideAscii === "P" ? "P" : "D";
      const judge = judgeParts.join(" ");
      const index = pairings.findIndex(([p, d]) => (side === "P" ? p : d) === teamNumber);
      assert.ok(index >= 0, entry.name);
      const ballotId = `r1-${index}-${judge.split(" ")[0].toLowerCase()}`;
      const pdf = entry.data;
      assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
      const pages = extractPdfPages(pdf);
      const text = pages.join("\n");
      const compact = compactText(text);
      const context = entry.name;

      // Header: tournament, "Round 1 · π · Team 9", Judge.
      assert.ok(compact.includes(compactText("NUMT 2026 Fall")), context);
      assert.ok(compact.includes(compactText(`Round 1 ${caseSideLabel(side).symbol} Team ${teamNumber}`)), `${context}: header`);
      assert.ok(compact.includes(compactText(`Judge: ${judge}`)), context);
      assert.ok(compact.includes(compactText(`${caseSideLabel(side).name} · School ${teamNumber}`).replace("·", "")), context);
      // Own comments present; opponent's absent.
      const own = side === "P" ? `PCOMMENT ${ballotId}` : `DCOMMENT ${ballotId}`;
      const opponent = side === "P" ? `DCOMMENT ${ballotId}` : `PCOMMENT ${ballotId}`;
      assert.ok(compact.includes(compactText(own)), `${context}: own comment`);
      assert.ok(!compact.includes(compactText(opponent)), `${context}: opponent comment leaked`);
      if (side === "D") assert.ok(compact.includes(compactText(`DCROSS ${ballotId}`)), context);
      else assert.ok(!compact.includes("DCROSS"), context);
      // General Comments only where approved (r1-0-henry → π only;
      // r1-1-shelley → both teams).
      const general = compact.includes(compactText(`GENERAL ${ballotId}`));
      assert.equal(general, (ballotId === "r1-0-henry" && side === "P") || ballotId === "r1-1-shelley", `${context}: general comments`);
      assert.ok(!compact.includes("DRAFT"), context);
      assertConfidential(text, context);
      // Participant names from the Round Roster only.
      if (ballotId.startsWith("r1-0") && side === "P") assert.ok(compact.includes("AveryRoster"), context);
      else assert.ok(!compact.includes("AveryRoster"), context);
      // Long and Chinese feedback, complete and untruncated.
      if (index === 0 && side === "P") {
        assert.ok(pages.length > 1, `${context}: long feedback flows to later pages`);
        for (let line = 1; line <= 70; line += 1) {
          assert.ok(compact.includes(compactText(`Line ${line}: thorough foundation and composed redirect under pressure.`)), `${context}: line ${line}`);
        }
        assert.ok(compact.includes(compactText(chinese)), `${context}: chinese`);
      }
      // A subtle grey divider is stroked after every category (10 in 4v4).
      const content = extractPdfContentStreams(pdf).join("\n");
      const greyDividers = content.match(/0\.78 0\.78 0\.78 RG[\s\S]*?\bS\b/g) ?? [];
      assert.ok(greyDividers.length >= 10, `${context}: ${greyDividers.length} grey dividers`);
    }
    assert.equal(await snapshot(database), before);
  }));

test("empty rounds produce no ZIP and stale General Comments approvals are rejected", () =>
  fixture(async ({ post }) => {
    const empty = await post({ tournamentId: "t-a", roundNumber: 2 }, "admin-a");
    assert.equal(empty.status, 409);
    assert.deepEqual(await empty.json(), { error: "NO_ELIGIBLE_BALLOTS" });
    const noRound = await post({ tournamentId: "t-a", roundNumber: 3 }, "admin-a");
    assert.equal(noRound.status, 409);
    // Approving a draft's General Comments (not reviewable) means the review is stale.
    const stale = await post({ tournamentId: "t-a", roundNumber: 1, generalComments: [{ ballotId: "r1-draft", sides: ["P"] }] }, "admin-a");
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: "STALE_REVIEW" });
  }));
