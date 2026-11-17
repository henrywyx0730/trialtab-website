import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as XLSX from "xlsx";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createCriticalAdminMutationHandlers } from "../lib/authorization/critical-admin-mutations";
import { createTeamRosterHandlers } from "../lib/authorization/team-roster-management";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import { readRosterFile } from "../lib/teams/roster-workbook";
import {
  importDisplayName,
  memberNameKeys,
  parseTeamLabel,
  planRosterImport,
  readTeamMemberFields,
  type ImportSourceRow,
  type RosterSnapshotTeam,
} from "../lib/teams/team-roster";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

// All participant names below are fictional.
const HEADERS = ["队伍", "中文名", "证书姓名", "性别", "就读学校", "高中毕业年份", "英语能力（托福/雅思/其他）", "是否有模拟法庭、辩论比赛经验"];

// Mirrors the NUMT 2026 Fall 学员信息表 layout: one sheet, a header row, each team label as a merged
// cell spanning its members, full-width merged blank separator rows, and columns TrialTab ignores.
function fallStyleWorkbook(teams: ReadonlyArray<Readonly<{ label: string; members: ReadonlyArray<readonly [string, string]> }>>) {
  const rows: unknown[][] = [HEADERS];
  const merges: XLSX.Range[] = [];
  teams.forEach((team, index) => {
    if (index > 0) {
      merges.push({ s: { r: rows.length, c: 0 }, e: { r: rows.length, c: 7 } });
      rows.push([null, null, null, null, null, null, null, null]);
    }
    const start = rows.length;
    team.members.forEach(([chinese, english], memberIndex) => {
      rows.push([memberIndex === 0 ? team.label : null, chinese, english, "女", "某中学", "2029", "托福100", "无"]);
    });
    if (team.members.length > 1) merges.push({ s: { r: start, c: 0 }, e: { r: rows.length - 1, c: 0 } });
  });
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!merges"] = merges;
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
  const bytes = XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return bytes;
}

function fictionalTeams(count = 10) {
  const chineseLabels = ["一队", "二队", "三队", "四队", "五队", "六队", "七队", "八队", "九队", "十队"];
  return Array.from({ length: count }, (_, team) => ({
    label: chineseLabels[team],
    members: Array.from({ length: 4 + (team % 3) }, (_, member) => [`测试${team + 1}号${member + 1}`, `Student T${team + 1}M${member + 1}`] as const),
  }));
}

const snapshotTeams = (members: Record<string, readonly string[]> = {}): RosterSnapshotTeam[] =>
  Array.from({ length: 10 }, (_, index) => {
    const teamNumber = String(index + 1);
    return {
      id: `team-${teamNumber}`,
      teamNumber,
      name: null,
      members: (members[teamNumber] ?? []).map((name, member) => ({ id: `m-${teamNumber}-${member}`, name })),
    };
  });

const row = (rowNumber: number, teamLabel: string | null, chineseName: string | null, englishName: string | null, extra: Partial<ImportSourceRow> = {}): ImportSourceRow => ({
  rowNumber,
  teamLabel,
  chineseName,
  englishName,
  preferredRole: null,
  sidePreference: null,
  ...extra,
});

// ---------------------------------------------------------------------------
// Team labels, names and member fields
// ---------------------------------------------------------------------------

test("team labels map to existing team numbers and anything unclear is rejected", () => {
  const cases: Array<[string, string | null]> = [
    ["一队", "1"], ["二队", "2"], ["十队", "10"], ["第三队", "3"], ["1队", "1"], ["10队", "10"], ["第 4 队", "4"],
    ["Team 1", "1"], ["team 7", "7"], ["TEAM 10", "10"], ["T5", "5"], ["#6", "6"], ["8", "8"], ["九组", "9"], ["十一队", "11"],
    ["", null], ["队", null], ["Team", null], ["Team A", null], ["一二队", null], ["1/2", null], ["Team 1 and 2", null], ["0", null], ["零队", null],
  ];
  for (const [label, expected] of cases) assert.equal(parseTeamLabel(label), expected, label);
  assert.equal(parseTeamLabel(null), null);
  assert.equal(parseTeamLabel(3), "3");
});

test("names keep their original characters; matching ignores case and spacing", () => {
  assert.equal(importDisplayName("ENGLISH_WITH_CHINESE", " Student  One ", "测试 一"), "Student One (测试 一)");
  assert.equal(importDisplayName("ENGLISH", "Student One", "测试一"), "Student One");
  assert.equal(importDisplayName("CHINESE", "Student One", "测试一"), "测试一");
  assert.equal(importDisplayName("ENGLISH_WITH_CHINESE", null, "测试一"), "测试一");
  assert.deepEqual([...memberNameKeys("Student One (测试一)")].sort(), ["student one", "student one (测试一)", "测试一"].sort());
  assert.ok(memberNameKeys("STUDENT  one").has("student one"));
});

test("member fields are validated and roles or sides are never inferred", () => {
  assert.deepEqual(readTeamMemberFields({ name: "  测试 学生  " }), {
    ok: true,
    fields: { name: "测试 学生", preferredRole: null, sidePreference: null, characterName: null, notes: null },
  });
  assert.equal(readTeamMemberFields({ name: "" }).ok, false);
  assert.equal(readTeamMemberFields({ name: "x".repeat(121) }).ok, false);
  assert.deepEqual(readTeamMemberFields({ name: "A", preferredRole: "attorney" }), { ok: false, problem: "INVALID_ROLE" });
  assert.deepEqual(readTeamMemberFields({ name: "A", sidePreference: "Prosecution" }), { ok: false, problem: "INVALID_SIDE" });
  const full = readTeamMemberFields({ name: "A", preferredRole: "Witness", sidePreference: "D", characterName: "Dr. Example", notes: "Line one" });
  assert.ok(full.ok && full.fields.preferredRole === "Witness" && full.fields.sidePreference === "D");
});

// ---------------------------------------------------------------------------
// Workbook and CSV reading
// ---------------------------------------------------------------------------

test("a Fall-format workbook reads every participant with its merged team label", () => {
  const result = readRosterFile(XLSX, fallStyleWorkbook(fictionalTeams()), "NUMT2026秋季赛学员信息表.xlsx");
  assert.ok(result.ok);
  assert.equal(result.sheetName, "Sheet1");
  assert.deepEqual(result.columns, { team: "队伍", chinese: "中文名", english: "证书姓名" });
  assert.deepEqual(result.ignoredColumns, HEADERS.slice(3));
  assert.equal(result.blankRows, 9);
  const expected = fictionalTeams().reduce((total, team) => total + team.members.length, 0);
  assert.equal(result.rows.length, expected);
  // Every row carries its team label from the merged cell, and names exactly as written.
  assert.ok(result.rows.every((item) => item.teamLabel && /队$/u.test(item.teamLabel)));
  assert.deepEqual(result.rows[1], { rowNumber: 3, teamLabel: "一队", chineseName: "测试1号2", englishName: "Student T1M2", preferredRole: null, sidePreference: null });
  const plan = planRosterImport(result.rows, snapshotTeams(), "ENGLISH_WITH_CHINESE");
  assert.equal(plan.counts.NEW, expected);
  assert.equal(plan.rows.find((item) => item.rowNumber === 2)?.name, "Student T1M1 (测试1号1)");
  assert.ok(plan.rows.every((item) => item.preferredRole === null && item.sidePreference === null));
});

test("a team label is never carried to rows outside its merged cell", () => {
  const sheet = XLSX.utils.aoa_to_sheet([HEADERS, ["一队", "测试甲", "Student A"], [null, "测试乙", "Student B"]]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
  const result = readRosterFile(XLSX, XLSX.write(workbook, { type: "array", bookType: "xlsx" }), "roster.xlsx");
  assert.ok(result.ok);
  const plan = planRosterImport(result.rows, snapshotTeams(), "ENGLISH_WITH_CHINESE");
  assert.deepEqual(plan.rows.map((item) => item.status), ["NEW", "UNKNOWN_TEAM"]);
});

test("UTF-8 CSV with a BOM and Chinese names reads the same way", () => {
  const csv = "﻿team_number,participant_name,preferred_role\nTeam 2,测试同学,Witness\n2队,Another Student,\n";
  const result = readRosterFile(XLSX, new TextEncoder().encode(csv).buffer as ArrayBuffer, "participants.csv");
  assert.ok(result.ok);
  assert.deepEqual(result.rows.map(({ teamLabel, englishName, preferredRole }) => [teamLabel, englishName, preferredRole]), [
    ["Team 2", "测试同学", "Witness"],
    ["2队", "Another Student", null],
  ]);
});

test("unrecognizable or ambiguous files are refused before any preview", () => {
  const book = (sheets: Record<string, unknown[][]>) => {
    const workbook = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
    return XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  };
  const read = (bytes: ArrayBuffer) => {
    const result = readRosterFile(XLSX, bytes, "x.xlsx");
    return result.ok ? "OK" : result.problem;
  };
  assert.equal(read(book({ Sheet1: [["学校", "年级"], ["A", "B"]] })), "NO_HEADER_ROW");
  assert.equal(read(book({ Sheet1: [["队伍", "中文名", "姓名"], ["一队", "甲", "乙"]] })), "AMBIGUOUS_COLUMNS");
  assert.equal(read(book({ A: [["队伍", "中文名"], ["一队", "甲"]], B: [["Team", "Name"], ["1", "B"]] })), "MULTIPLE_SHEETS");
  assert.equal(read(book({ Sheet1: [["队伍", "中文名"]] })), "NO_PARTICIPANTS");
  assert.equal(read(new TextEncoder().encode("not a workbook").buffer as ArrayBuffer), "NO_HEADER_ROW");
  assert.equal(readRosterFile(XLSX, new ArrayBuffer(3 * 1024 * 1024), "big.xlsx").ok, false);
});

// ---------------------------------------------------------------------------
// Import plan
// ---------------------------------------------------------------------------

test("the plan sorts every row into exactly one outcome and never guesses", () => {
  const existing = { "1": ["Ada Example (测试甲)"], "2": ["Ben Example"], "3": ["Cy Example", "Cy Example (测试丙)"], "4": ["Dee Example"] };
  const plan = planRosterImport(
    [
      row(2, "一队", "测试甲", "Ada Example"), // same stored name -> UNCHANGED
      row(3, "二队", "测试乙", "Ben Example"), // same person, different stored name -> UPDATE_AVAILABLE
      row(4, "三队", "测试丙", "Cy Example"), // matches two members -> CONFLICT
      row(5, "五队", "测试丁", "Dee Example"), // already on Team 4 -> CONFLICT
      row(6, "六队", "测试戊", "Eve Example"), // NEW
      row(7, "六队", "测试戊", "Eve Example"), // repeats row 6 -> DUPLICATE_IN_FILE
      row(8, "七队", "测试己", "Fay Example"), // also on Team 8 in the file -> CONFLICT (both)
      row(9, "八队", "测试己", "Fay Example"),
      row(10, "十一队", "测试庚", "Gus Example"), // no Team 11 -> UNKNOWN_TEAM
      row(11, "Team X", "测试辛", "Hal Example"), // unrecognizable -> UNKNOWN_TEAM
      row(12, null, "测试壬", "Ivy Example"), // no team -> UNKNOWN_TEAM
      row(13, "九队", null, null, { preferredRole: "Attorney" }), // no names -> INVALID
      row(14, "九队", "测试癸", "Jo Example", { preferredRole: "Lawyer" }), // unknown role -> INVALID
      row(15, "十队", "测试子", null), // missing English name -> NEW, flagged
    ],
    snapshotTeams(existing),
    "ENGLISH_WITH_CHINESE"
  );
  assert.deepEqual(
    plan.rows.map(({ rowNumber, status }) => [rowNumber, status]),
    [
      [2, "UNCHANGED"], [3, "UPDATE_AVAILABLE"], [4, "CONFLICT"], [5, "CONFLICT"], [6, "NEW"], [7, "DUPLICATE_IN_FILE"],
      [8, "CONFLICT"], [9, "CONFLICT"], [10, "UNKNOWN_TEAM"], [11, "UNKNOWN_TEAM"], [12, "UNKNOWN_TEAM"], [13, "INVALID"], [14, "INVALID"], [15, "NEW"],
    ]
  );
  assert.equal(plan.rows[1].existingName, "Ben Example");
  assert.equal(plan.rows[1].name, "Ben Example (测试乙)");
  assert.deepEqual(plan.rows[13].missing, ["ENGLISH_NAME"]);
  assert.equal(plan.rows[13].name, "测试子");
  assert.match(plan.rows[3].reason!, /Team 4/u);
  assert.equal(plan.counts.NEW, 2);
});

// ---------------------------------------------------------------------------
// Server: roster read, member management, import preview and apply
// ---------------------------------------------------------------------------

const now = new Date("2031-05-06T07:08:09.000Z");
const origin = "https://numt.example";
const configuration = parseSessionSecurityConfiguration({ applicationOrigin: origin, environment: "test" });
const csrfKeyring = parseCsrfKeyring({ activeKeyVersion: "test", encodedKeys: `test:${Buffer.alloc(32, 63).toString("base64")}` });

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-team-roster-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });
  await database.tournament.createMany({
    data: [
      { id: "fall", name: "NUMT 2026 Fall", rounds: 4, format: "4v4" },
      { id: "other", name: "Other", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({ data: [{ id: "admin" }, { id: "judge" }, { id: "other-admin" }] });
  await database.tournamentMembership.createMany({
    data: [
      { id: "m-admin", userId: "admin", tournamentId: "fall", role: "ADMIN" },
      { id: "m-judge", userId: "judge", tournamentId: "fall", role: "JUDGE" },
      { id: "m-other", userId: "other-admin", tournamentId: "other", role: "ADMIN" },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      ...Array.from({ length: 10 }, (_, index) => ({ id: `fall-${index + 1}`, tournamentId: "fall", teamNumber: String(index + 1) })),
      { id: "other-1", tournamentId: "other", teamNumber: "1" },
    ],
  });
  await database.pairing.create({ data: { id: "pairing-1", tournamentId: "fall", roundNumber: 1, prosecutionId: "fall-1", defenseId: "fall-2", room: "Room 1" } });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<string, Awaited<ReturnType<typeof sessions.createForUser>>>();
  for (const userId of ["admin", "judge", "other-admin"]) issued.set(userId, await sessions.createForUser({ userId, now }));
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
  const roster = createTeamRosterHandlers({
    database,
    authenticateRead: authorization.authenticateRead,
    authenticateMutation: authorization.authenticateMutation,
    now: () => now,
  });
  const mutations = createCriticalAdminMutationHandlers({ database, authenticateMutation: authorization.authenticateMutation, now: () => now });
  function request(method: string, path: string, body?: unknown, userId = "admin") {
    const session = issued.get(userId)!;
    const headers: Record<string, string> = { cookie: `${configuration.cookieName}=${session.token}` };
    if (method !== "GET") {
      Object.assign(headers, {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "x-numt-csrf": createSessionCsrfToken(session.session.id, csrfKeyring),
      });
    }
    return new Request(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  const json = async (response: Response) => (await response.json()) as Record<string, unknown>;
  return { temporary, database, roster, mutations, request, json };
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

async function teamsAndPairings(database: PrismaClient) {
  return {
    teams: await database.team.findMany({ orderBy: { id: "asc" } }),
    pairings: await database.pairing.findMany({ orderBy: { id: "asc" } }),
  };
}

test("previewing writes nothing; importing creates members on existing teams only", () =>
  fixture(async ({ roster, request, json, database }) => {
    const parsed = readRosterFile(XLSX, fallStyleWorkbook(fictionalTeams()), "NUMT2026秋季赛学员信息表.xlsx");
    assert.ok(parsed.ok);
    const before = await teamsAndPairings(database);
    const body = { tournamentId: "fall", format: "ENGLISH_WITH_CHINESE", rows: parsed.rows };

    const preview = await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "PREVIEW" }));
    assert.equal(preview.status, 200);
    const plan = await json(preview);
    assert.equal(await database.teamMember.count(), 0);
    assert.equal((plan.counts as Record<string, number>).NEW, parsed.rows.length);

    const applied = await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "APPLY", digest: plan.digest, confirmUpdates: [] }));
    assert.equal(applied.status, 200);
    const summary = await json(applied);
    assert.equal(summary.created, parsed.rows.length);
    assert.equal(await database.teamMember.count(), parsed.rows.length);
    const firstTeam = await database.teamMember.findMany({ where: { teamId: "fall-1" }, orderBy: { name: "asc" } });
    assert.equal(firstTeam[0].name, "Student T1M1 (测试1号1)");
    assert.ok(firstTeam.every((member) => member.preferredRole === null && member.sidePreference === null));
    // Teams and pairings are untouched: same rows, same ids.
    assert.deepEqual(await teamsAndPairings(database), before);

    // Repeating the same import creates nothing.
    const again = await json(await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "PREVIEW" })));
    assert.equal((again.counts as Record<string, number>).UNCHANGED, parsed.rows.length);
    const repeat = await json(await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "APPLY", digest: again.digest, confirmUpdates: [] })));
    assert.equal(repeat.created, 0);
    assert.equal(repeat.unchanged, parsed.rows.length);
    assert.equal(await database.teamMember.count(), parsed.rows.length);
  }));

test("existing members change only when confirmed, and a changed roster requires a new preview", () =>
  fixture(async ({ roster, request, json, database }) => {
    await database.teamMember.create({ data: { id: "existing", teamId: "fall-2", name: "Ben Example", preferredRole: "Witness" } });
    const body = { tournamentId: "fall", format: "ENGLISH_WITH_CHINESE", rows: [row(2, "二队", "测试乙", "Ben Example"), row(3, "二队", "测试丙", "New Example")] };
    const plan = await json(await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "PREVIEW" })));
    assert.deepEqual((plan.rows as Array<{ status: string }>).map(({ status }) => status), ["UPDATE_AVAILABLE", "NEW"]);

    // Not confirmed: the existing member keeps its name and role.
    const skipped = await json(await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "APPLY", digest: plan.digest, confirmUpdates: [] })));
    assert.equal(skipped.created, 1);
    assert.equal(skipped.updated, 0);
    assert.equal((await database.teamMember.findUniqueOrThrow({ where: { id: "existing" } })).name, "Ben Example");

    // The roster changed (row 3 now exists), so the old digest is refused and nothing is written.
    const stale = await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "APPLY", digest: plan.digest, confirmUpdates: [2] }));
    assert.equal(stale.status, 409);
    assert.deepEqual(await json(stale), { error: "PLAN_CHANGED" });

    const fresh = await json(await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "PREVIEW" })));
    const confirmed = await json(await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "APPLY", digest: fresh.digest, confirmUpdates: [2] })));
    assert.equal(confirmed.updated, 1);
    const updated = await database.teamMember.findUniqueOrThrow({ where: { id: "existing" } });
    assert.equal(updated.name, "Ben Example (测试乙)");
    assert.equal(updated.preferredRole, "Witness");
    // Confirming a row that is not an available update is refused.
    const wrong = await roster.importRoster(request("POST", "/api/team-roster/import", { ...body, mode: "APPLY", digest: fresh.digest, confirmUpdates: [3] }));
    assert.ok([400, 409].includes(wrong.status));
  }));

test("roster and import endpoints are tournament-scoped ADMIN only", () =>
  fixture(async ({ roster, request, database }) => {
    const rows = [row(2, "一队", "测试甲", "Ada Example")];
    for (const userId of ["judge", "other-admin"]) {
      const read = await roster.listRoster(request("GET", "/api/team-roster?tournamentId=fall", undefined, userId));
      assert.equal(read.status, 403, userId);
      const preview = await roster.importRoster(request("POST", "/api/team-roster/import", { tournamentId: "fall", format: "ENGLISH", rows, mode: "PREVIEW" }, userId));
      assert.equal(preview.status, 403, userId);
    }
    const forged = await roster.importRoster(
      new Request(`${origin}/api/team-roster/import`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ tournamentId: "fall", format: "ENGLISH", rows, mode: "PREVIEW" }),
      })
    );
    assert.ok([401, 403].includes(forged.status));
    const malformed = await roster.importRoster(request("POST", "/api/team-roster/import", { tournamentId: "fall", format: "SHOUTING", rows, mode: "PREVIEW" }));
    assert.equal(malformed.status, 400);
    assert.equal(await database.teamMember.count(), 0);
    const ok = await roster.listRoster(request("GET", "/api/team-roster?tournamentId=fall"));
    assert.equal(ok.status, 200);
    const teams = (await ok.json()) as Array<{ teamNumber: string; members: unknown[] }>;
    assert.deepEqual(teams.map(({ teamNumber }) => teamNumber), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  }));

test("ADMINs add, edit and remove participants; duplicates and in-use removals are refused", () =>
  fixture(async ({ mutations, roster, request, json, database }) => {
    const created = await mutations.createTeamMember(request("POST", "/api/team-members", { teamId: "fall-3", name: "  Kim Example  ", preferredRole: "Attorney" }));
    assert.equal(created.status, 200);
    const member = await json(created);
    assert.equal(member.name, "Kim Example");
    assert.equal(member.sidePreference, null);

    const duplicate = await mutations.createTeamMember(request("POST", "/api/team-members", { teamId: "fall-3", name: "kim  example (测试金)" }));
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await json(duplicate), { error: "MEMBER_DUPLICATE" });
    assert.equal((await mutations.createTeamMember(request("POST", "/api/team-members", { teamId: "fall-3", name: "Lee", preferredRole: "Judge" }))).status, 400);

    const edited = await mutations.updateTeamMember(
      request("PATCH", "/api/team-members", { id: member.id, name: "Kim Example (测试金)", preferredRole: "Both", sidePreference: "P", characterName: "Witness One", notes: "Prefers mornings" })
    );
    assert.equal(edited.status, 200);
    const stored = await database.teamMember.findUniqueOrThrow({ where: { id: member.id as string } });
    assert.deepEqual(
      [stored.teamId, stored.name, stored.preferredRole, stored.sidePreference, stored.characterName, stored.notes],
      ["fall-3", "Kim Example (测试金)", "Both", "P", "Witness One", "Prefers mornings"]
    );

    // Judges and other tournaments' ADMINs cannot change participants.
    assert.equal((await mutations.updateTeamMember(request("PATCH", "/api/team-members", { id: member.id, name: "X" }, "judge"))).status, 403);
    assert.equal((await mutations.deleteTeamMember(request("DELETE", `/api/team-members?id=${member.id}`, undefined, "other-admin"))).status, 404);
    assert.equal((await mutations.createTeamMember(request("POST", "/api/team-members", { teamId: "other-1", name: "Stolen" }))).status, 404);

    // A participant on a Round roster cannot be removed.
    await database.roundRoleAssignment.create({ data: { pairingId: "pairing-1", teamId: "fall-3", memberId: member.id as string, side: "P", role: "opening" } });
    const inUse = await mutations.deleteTeamMember(request("DELETE", `/api/team-members?id=${member.id}`));
    assert.equal(inUse.status, 409);
    assert.deepEqual(await json(inUse), { error: "MEMBER_IN_USE" });
    const listed = (await (await roster.listRoster(request("GET", "/api/team-roster?tournamentId=fall"))).json()) as Array<{ id: string; members: Array<{ id: string; inUse: boolean }> }>;
    assert.equal(listed.find((team) => team.id === "fall-3")!.members[0].inUse, true);

    await database.roundRoleAssignment.deleteMany({ where: { memberId: member.id as string } });
    const removed = await mutations.deleteTeamMember(request("DELETE", `/api/team-members?id=${member.id}`));
    assert.equal(removed.status, 200);
    assert.equal(await database.teamMember.count({ where: { id: member.id as string } }), 0);
    assert.equal(await database.team.count({ where: { tournamentId: "fall" } }), 10);
  }));

// Optional check against the organizer's real workbook (kept outside the repository):
//   TRIALTAB_ROSTER_WORKBOOK="/path/to/NUMT2026秋季赛学员信息表.xlsx" npx tsx --test tests/team-roster.test.ts
const realWorkbook = process.env.TRIALTAB_ROSTER_WORKBOOK;
test("the organizer's real workbook maps all participants to Teams 1–10", { skip: !realWorkbook || !existsSync(realWorkbook) }, () => {
  const bytes = readFileSync(realWorkbook!);
  const result = readRosterFile(XLSX, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, "workbook.xlsx");
  assert.ok(result.ok);
  assert.deepEqual(result.columns, { team: "队伍", chinese: "中文名", english: "证书姓名" });
  const plan = planRosterImport(result.rows, snapshotTeams(), "ENGLISH_WITH_CHINESE");
  assert.equal(plan.counts.NEW, result.rows.length);
  assert.equal(plan.counts.UNKNOWN_TEAM + plan.counts.INVALID + plan.counts.CONFLICT + plan.counts.DUPLICATE_IN_FILE, 0);
  assert.deepEqual(
    [...new Set(plan.rows.map((item) => item.teamNumber))],
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]
  );
});
