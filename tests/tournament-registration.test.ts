import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as XLSX from "xlsx";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import { normalizeStructuredEnglishScore } from "../lib/registration/english-level";
import type { AdminRegistrationsData } from "../lib/registration/registration-client";
import { buildRegistrationWorkbook } from "../lib/registration/registration-excel";
import {
  createRegistrationHandlers,
  type RegistrationRateLimiter,
} from "../lib/registration/registration-service";
import {
  planCodeBasedTeamFormation,
  type CodeBasedRegistrationRecord,
} from "../lib/registration/team-formation";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const ORIGIN = "https://trialtab.example";
const NOW = new Date("2030-04-01T12:00:00.000Z");

// ---------------------------------------------------------------------------
// Pure unit tests: structured English score validation & team formation
// ---------------------------------------------------------------------------

test("structured English score normalization validates ranges and maps onto 0-100", () => {
  const toeflOld = normalizeStructuredEnglishScore("TOEFL_IBT", "108");
  assert.equal(toeflOld.ok, true);
  if (toeflOld.ok) assert.equal(toeflOld.normalizedScore, 90);

  const toeflNew = normalizeStructuredEnglishScore("TOEFL_NEW_6", "5.0");
  assert.equal(toeflNew.ok, true);
  if (toeflNew.ok) assert.equal(toeflNew.normalizedScore, 84);

  const ielts = normalizeStructuredEnglishScore("IELTS", "7.5");
  assert.equal(ielts.ok, true);
  if (ielts.ok) assert.equal(ielts.normalizedScore, 86);

  const det = normalizeStructuredEnglishScore("DUOLINGO", "130");
  assert.equal(det.ok, true);
  if (det.ok) assert.equal(det.normalizedScore, 84);

  const qual = normalizeStructuredEnglishScore("QUALITATIVE", "NATIVE");
  assert.equal(qual.ok, true);
  if (qual.ok) assert.equal(qual.normalizedScore, 96);

  assert.equal(normalizeStructuredEnglishScore("TOEFL_IBT", "125").ok, false);
  assert.equal(normalizeStructuredEnglishScore("TOEFL_NEW_6", "6.5").ok, false);
  assert.equal(normalizeStructuredEnglishScore("IELTS", "7.3").ok, false);
  assert.equal(normalizeStructuredEnglishScore("DUOLINGO", "5").ok, false);
  assert.equal(normalizeStructuredEnglishScore("QUALITATIVE", "INVALID").ok, false);
});

test("planCodeBasedTeamFormation groups full teams by internal group key and free agents by English level", () => {
  const makeRecord = (
    id: string,
    overrides: Partial<CodeBasedRegistrationRecord>
  ): CodeBasedRegistrationRecord => ({
    id,
    createdAt: `2030-04-01T10:00:${id.padStart(2, "0")}.000Z`,
    displayEmail: `${id}@example.com`,
    chineseName: `队员${id}`,
    englishName: `Member ${id}`,
    preferredRole: null,
    school: null,
    wechatId: null,
    registrationType: "FREE_AGENT",
    teamJoinCode: null,
    teamName: null,
    englishScoreType: "TOEFL_IBT",
    englishScoreRaw: "100",
    englishScoreNormalized: 83,
    englishScoreOverride: null,
    assignedTeamId: null,
    ...overrides,
  });

  const records: CodeBasedRegistrationRecord[] = [
    ...[1, 2, 3, 4].map((n) =>
      makeRecord(`f${n}`, {
        registrationType: "FULL_TEAM",
        teamJoinCode: "GROUPKEY01",
      })
    ),
    ...[1, 2].map((n) =>
      makeRecord(`inc${n}`, {
        registrationType: "FULL_TEAM",
        teamJoinCode: "GROUPKEY02",
      })
    ),
    makeRecord("fa1", { englishScoreNormalized: 96 }),
    makeRecord("fa2", { englishScoreNormalized: 94 }),
    makeRecord("fa3", { englishScoreNormalized: 93 }),
    makeRecord("fa4", { englishScoreNormalized: 91 }),
    makeRecord("fa5", { englishScoreNormalized: 90 }),
    makeRecord("fa6", { englishScoreNormalized: 64 }),
    makeRecord("fa7", { englishScoreNormalized: 62 }),
    makeRecord("fa8", { englishScoreNormalized: 60 }),
    makeRecord("fa9", { englishScoreNormalized: 58 }),
  ];

  const plan = planCodeBasedTeamFormation(records, {
    minTeamSize: 4,
    maxTeamSize: 8,
  });

  assert.equal(plan.fullTeams.length, 2);
  assert.equal(plan.fullTeams[0].groupKey, "GROUPKEY01");
  assert.equal(plan.fullTeams[0].status, "READY");
  assert.equal(plan.fullTeams[1].groupKey, "GROUPKEY02");
  assert.equal(plan.fullTeams[1].status, "INCOMPLETE");

  assert.equal(plan.unparsedFreeAgents.length, 0);
  assert.equal(plan.freeAgentTeams.length, 2);
  assert.deepEqual(
    plan.freeAgentTeams.map((t) => t.members.length),
    [5, 4]
  );
  assert.equal(plan.freeAgentTeams[0].minScore >= 90, true);
  assert.equal(plan.freeAgentTeams[1].maxScore <= 64, true);
});

// ---------------------------------------------------------------------------
// End-to-end integration tests: Captain full-team submit, Free Agents, Sync & Lock
// ---------------------------------------------------------------------------

async function createIntegrationFixture(customRateLimit?: RegistrationRateLimiter) {
  const temporary = createDisposableTestDatabase("numt-registration-");
  deployCommittedMigrations(process.cwd(), temporary);
  const adapter = new PrismaBetterSqlite3({ url: temporary.databaseUrl });
  const database = new PrismaClient({ adapter });

  const csrfKey = Buffer.alloc(32, 88).toString("base64");
  const sessionConfig = parseSessionSecurityConfiguration({
    applicationOrigin: ORIGIN,
    environment: "test",
  });
  const csrfKeyring = parseCsrfKeyring({
    encodedKeys: `k1:${csrfKey}`,
    activeKeyVersion: "k1",
  });
  const sessionLifecycle = createSessionLifecycleService({ database });
  const sessionRequest = createSessionRequestService({
    lifecycleService: sessionLifecycle,
    getConfiguration: () => sessionConfig,
    getCsrfKeyring: () => csrfKeyring,
    async renewCookie() {},
  });
  const authService = createAuthenticatedAuthorizationService({
    policy: createAuthorizationPolicyService({ database }),
    resolveAuthenticatedRequest: sessionRequest.resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation:
      sessionRequest.validateAuthenticatedRequestMutation,
  });

  const handlers = createRegistrationHandlers({
    database,
    authenticateRead: authService.authenticateRead,
    authenticateMutation: authService.authenticateMutation,
    now: () => NOW,
    rateLimit: customRateLimit ?? (async () => ({ allowed: true })),
  });

  const tournament = await database.tournament.create({
    data: {
      name: "NUMT 2026 Spring Open",
      rounds: 4,
      format: "4v4",
    },
  });

  // Pre-existing Team 1 so default sync starting at 1 must skip 1 and create Team 2 & Team 3.
  await database.team.create({
    data: {
      tournamentId: tournament.id,
      teamNumber: "1",
      name: null,
    },
  });

  const adminUser = await database.user.create({ data: { status: "ACTIVE" } });
  const judgeUser = await database.user.create({ data: { status: "ACTIVE" } });

  await database.tournamentMembership.create({
    data: { userId: adminUser.id, tournamentId: tournament.id, role: "ADMIN" },
  });
  await database.tournamentMembership.create({
    data: { userId: judgeUser.id, tournamentId: tournament.id, role: "JUDGE" },
  });
  await backfillFixtureRoleGrants(database);

  const issueSession = async (userId: string) => {
    const created = await sessionLifecycle.createForUser({ userId, now: NOW });
    const csrfToken = createSessionCsrfToken(created.session.id, csrfKeyring);
    const cookie = `${sessionConfig.cookieName}=${created.token}`;
    return { cookie, csrfToken };
  };

  const adminAuth = await issueSession(adminUser.id);
  const judgeAuth = await issueSession(judgeUser.id);

  const adminRead = (url: string, auth = adminAuth) =>
    new Request(url, {
      method: "GET",
      headers: { cookie: auth.cookie },
    });

  const adminMutate = (
    url: string,
    method: "POST" | "PATCH",
    body: unknown,
    auth = adminAuth
  ) =>
    new Request(url, {
      method,
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        cookie: auth.cookie,
        "x-numt-csrf": auth.csrfToken,
      },
      body: JSON.stringify(body),
    });

  const publicSubmit = (slug: string, body: unknown, ip = "203.0.113.10") =>
    new Request(`${ORIGIN}/api/register/${slug}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify(body),
    });

  return {
    database,
    handlers,
    tournament,
    adminAuth,
    judgeAuth,
    adminRead,
    adminMutate,
    publicSubmit,
    async cleanup() {
      await database.$disconnect();
      temporary.cleanup();
    },
  };
}

function makeMemberPayload(
  overrides: Partial<{
    email: string;
    chineseName: string;
    englishName: string;
    certificateName: string;
    gender: "男" | "女";
    school: string;
    graduationYear: string;
    phone: string;
    wechatId: string;
    parentPhone: string;
    counselorSupport: "是" | "否" | "无留学顾问";
    mockTrialExperience: string;
    preferredRole: string;
    englishScoreType: string;
    englishScoreRaw: string;
  }> = {}
) {
  return {
    email: "member@example.com",
    chineseName: "张三",
    englishName: "Alex Zhang",
    certificateName: "ZHANG SAN",
    gender: "男" as const,
    school: "Shanghai High",
    graduationYear: "2027",
    phone: "13800000001",
    wechatId: "alex_wx",
    parentPhone: "13900000001",
    counselorSupport: "是" as const,
    mockTrialExperience: "无",
    englishScoreType: "TOEFL_IBT",
    englishScoreRaw: "105",
    ...overrides,
  };
}

test("public registration page hides internal English-level team-formation rules from participants", () => {
  const source = readFileSync("app/register/[slug]/page.tsx", "utf8");
  assert.doesNotMatch(source, /按英语水平|同级分队|同级组队/u);
});

test("full lifecycle: captain submits whole team with all required teacher fields, free agents, Excel export, sync & lock", async () => {
  const fx = await createIntegrationFixture();
  try {
    const { handlers, tournament, adminRead, adminMutate, publicSubmit, judgeAuth } =
      fx;

    // 1. Auth enforcement on admin routes.
    assert.equal(
      (
        await handlers.readAdminRegistrations(
          new Request(`${ORIGIN}/api/registrations?tournamentId=${tournament.id}`)
        )
      ).status,
      401
    );
    assert.equal(
      (
        await handlers.readAdminRegistrations(
          adminRead(
            `${ORIGIN}/api/registrations?tournamentId=${tournament.id}`,
            judgeAuth
          )
        )
      ).status,
      403
    );

    // 2. Admin enables registration form.
    const configRes = await handlers.configureAdminRegistrationForm(
      adminMutate(`${ORIGIN}/api/registrations`, "POST", {
        tournamentId: tournament.id,
        slug: "spring-2026",
        status: "OPEN",
        minTeamSize: 4,
        maxTeamSize: 8,
      })
    );
    assert.equal(configRes.status, 200);

    // 3. Public GET returns only tournament + form metadata (no PII).
    const pubGet = await handlers.readPublicForm(
      new Request(`${ORIGIN}/api/register/spring-2026`),
      "spring-2026"
    );
    assert.equal(pubGet.status, 200);
    const pubBody = (await pubGet.json()) as {
      tournament: { name: string };
      form: { slug: string; status: string; minTeamSize: number; maxTeamSize: number };
    };
    assert.equal(pubBody.form.slug, "spring-2026");
    assert.equal(pubBody.form.minTeamSize, 4);
    assert.equal(pubBody.form.maxTeamSize, 8);

    // 4. Full Team with <4 members or missing required fields is rejected.
    const tooSmallRes = await handlers.submitPublicRegistration(
      publicSubmit("spring-2026", {
        registrationType: "FULL_TEAM",
        members: [1, 2, 3].map((i) =>
          makeMemberPayload({
            email: `small${i}@example.com`,
            chineseName: `小队${i}`,
            englishName: `Small ${i}`,
          })
        ),
      }),
      "spring-2026"
    );
    assert.equal(tooSmallRes.status, 400);

    const missingCertRes = await handlers.submitPublicRegistration(
      publicSubmit("spring-2026", {
        registrationType: "FREE_AGENT",
        members: [makeMemberPayload({ email: "nocert@example.com", certificateName: "" })],
      }),
      "spring-2026"
    );
    assert.equal(missingCertRes.status, 400);

    // 5. Captain submits a valid 5-member Full Team in one request (role optional, all 14 teacher fields required).
    const fullTeamRes = await handlers.submitPublicRegistration(
      publicSubmit("spring-2026", {
        registrationType: "FULL_TEAM",
        members: [
          makeMemberPayload({
            email: "alice@example.com",
            chineseName: "张雨桐",
            englishName: "Alice Zhang",
            certificateName: "Yutong Zhang",
            gender: "女",
            school: "Shanghai High",
            wechatId: "captain_wx",
            preferredRole: "Attorney",
            englishScoreType: "TOEFL_IBT",
            englishScoreRaw: "110",
            mockTrialExperience: "2025 Fall NUMT Attorney",
          }),
          makeMemberPayload({
            email: "brian@example.com",
            chineseName: "李明轩",
            englishName: "Brian Li",
            certificateName: "Mingxuan Li",
            englishScoreType: "IELTS",
            englishScoreRaw: "7.5",
          }),
          makeMemberPayload({
            email: "cathy@example.com",
            chineseName: "王思涵",
            englishName: "Cathy Wang",
            certificateName: "Sihan Wang",
            gender: "女",
            preferredRole: "",
            englishScoreType: "TOEFL_NEW_6",
            englishScoreRaw: "5.0",
          }),
          makeMemberPayload({
            email: "david@example.com",
            chineseName: "陈子豪",
            englishName: "David Chen",
            certificateName: "Zihao Chen",
            preferredRole: "Witness",
            englishScoreType: "DUOLINGO",
            englishScoreRaw: "130",
          }),
          makeMemberPayload({
            email: "emma@example.com",
            chineseName: "刘欣怡",
            englishName: "Emma Liu",
            certificateName: "Xinyi Liu",
            gender: "女",
            englishScoreType: "QUALITATIVE",
            englishScoreRaw: "INTERNATIONAL_SCHOOL",
          }),
        ],
      }),
      "spring-2026"
    );
    assert.equal(fullTeamRes.status, 201);
    const fullReceipt = (await fullTeamRes.json()) as {
      registrationType: string;
      memberCount: number;
      members: Array<{ englishName: string }>;
    };
    assert.equal(fullReceipt.registrationType, "FULL_TEAM");
    assert.equal(fullReceipt.memberCount, 5);
    assert.equal(fullReceipt.members.length, 5);

    // Duplicate email across submissions is rejected with 409 ALREADY_REGISTERED.
    const dupRes = await handlers.submitPublicRegistration(
      publicSubmit("spring-2026", {
        registrationType: "FREE_AGENT",
        members: [
          makeMemberPayload({
            email: "ALICE@example.com",
            chineseName: "张雨桐",
            englishName: "Alice Zhang",
          }),
        ],
      }),
      "spring-2026"
    );
    assert.equal(dupRes.status, 409);
    assert.equal(((await dupRes.json()) as { error: string }).error, "ALREADY_REGISTERED");

    // 6. Add 4 Free Agents.
    const freeAgentSpecs = [
      { email: "fa1@example.com", zh: "散队一", en: "Free One", type: "TOEFL_IBT", raw: "110" },
      { email: "fa2@example.com", zh: "散队二", en: "Free Two", type: "TOEFL_NEW_6", raw: "5.5" },
      { email: "fa3@example.com", zh: "散队三", en: "Free Three", type: "IELTS", raw: "7.5" },
      { email: "fa4@example.com", zh: "散队四", en: "Free Four", type: "QUALITATIVE", raw: "INTERNATIONAL_SCHOOL" },
    ] as const;
    for (const spec of freeAgentSpecs) {
      const res = await handlers.submitPublicRegistration(
        publicSubmit("spring-2026", {
          registrationType: "FREE_AGENT",
          members: [
            makeMemberPayload({
              email: spec.email,
              chineseName: spec.zh,
              englishName: spec.en,
              englishScoreType: spec.type,
              englishScoreRaw: spec.raw,
            }),
          ],
        }),
        "spring-2026"
      );
      assert.equal(res.status, 201);
    }

    // 7. Admin reads registrations, exports Excel workbook, and overrides one Free Agent's score.
    const adminListRes = await handlers.readAdminRegistrations(
      adminRead(`${ORIGIN}/api/registrations?tournamentId=${tournament.id}`)
    );
    assert.equal(adminListRes.status, 200);
    const adminData = (await adminListRes.json()) as AdminRegistrationsData;

    const workbook = buildRegistrationWorkbook(adminData, 1);
    assert.deepEqual(workbook.SheetNames, ["全部报名明细", "分队结果"]);
    const detailRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      workbook.Sheets["全部报名明细"]
    );
    assert.equal(detailRows.length, 9);
    assert.equal(detailRows[0]["证书姓名"], "Yutong Zhang");
    assert.equal(detailRows[0]["模拟法庭/辩论经验"], "2025 Fall NUMT Attorney");
    const teamRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      workbook.Sheets["分队结果"]
    );
    assert.equal(teamRows.length, 2);

    const fa4 = adminData.submissions.find((s) => s.displayEmail === "fa4@example.com");
    assert.ok(fa4);

    const overrideRes = await handlers.mutateAdminSubmission(
      adminMutate(`${ORIGIN}/api/registrations`, "PATCH", {
        action: "UPDATE_SUBMISSION",
        tournamentId: tournament.id,
        submissionId: fa4.id,
        englishScoreOverride: 88,
      })
    );
    assert.equal(overrideRes.status, 200);

    // 8. Atomic Sync & Lock starting at default 1 (skips pre-existing Team 1 -> creates Team 2 & Team 3, name=null).
    const syncRes = await handlers.syncAdminRegistrationsToTeams(
      adminMutate(`${ORIGIN}/api/registrations/sync`, "POST", {
        tournamentId: tournament.id,
      })
    );
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as {
      syncedTeamCount: number;
      syncedMemberCount: number;
      createdTeams: Array<{ teamNumber: string; memberCount: number; source: string }>;
      state: { form: { status: string } };
    };
    assert.equal(syncBody.syncedTeamCount, 2);
    assert.equal(syncBody.syncedMemberCount, 9);
    assert.deepEqual(
      syncBody.createdTeams.map((t) => ({
        teamNumber: t.teamNumber,
        memberCount: t.memberCount,
        source: t.source,
      })),
      [
        { teamNumber: "2", memberCount: 5, source: "FULL_TEAM" },
        { teamNumber: "3", memberCount: 4, source: "FREE_AGENT" },
      ]
    );
    assert.equal(syncBody.state.form.status, "LOCKED");

    const team2 = await fx.database.team.findFirst({
      where: { tournamentId: tournament.id, teamNumber: "2" },
      include: { members: true },
    });
    assert.ok(team2);
    assert.equal(team2.name, null);
    assert.equal(team2.members.length, 5);
    const team2CaptainIdentity = await fx.database.tournamentIdentity.findFirst({
      where: {
        tournamentId: tournament.id,
        type: "PARTICIPANT",
        claimedByUserId: { not: null },
        teamMember: { teamId: team2.id },
      },
    });
    assert.ok(team2CaptainIdentity, "Full Team captain should automatically get Team Portal access on sync");
    assert.ok(
      team2.members.some(
        (m) =>
          m.name === "Alice Zhang (张雨桐)" &&
          m.preferredRole === "Attorney" &&
          m.notes === "Shanghai High · WeChat: captain_wx"
      )
    );
    assert.ok(
      team2.members.some(
        (m) => m.name === "Brian Li (李明轩)" && m.preferredRole === null
      )
    );

    const unassignedCount = await fx.database.registrationSubmission.count({
      where: { tournamentId: tournament.id, assignedTeamId: null },
    });
    assert.equal(unassignedCount, 0);

    // 9. After locking: public submission and re-sync are blocked.
    const postLockSubmit = await handlers.submitPublicRegistration(
      publicSubmit("spring-2026", {
        registrationType: "FREE_AGENT",
        members: [makeMemberPayload({ email: "late@example.com" })],
      }),
      "spring-2026"
    );
    assert.equal(postLockSubmit.status, 409);
    assert.equal(
      ((await postLockSubmit.json()) as { error: string }).error,
      "REGISTRATION_CLOSED"
    );

    const postLockSync = await handlers.syncAdminRegistrationsToTeams(
      adminMutate(`${ORIGIN}/api/registrations/sync`, "POST", {
        tournamentId: tournament.id,
      })
    );
    assert.equal(postLockSync.status, 409);
    assert.equal(
      ((await postLockSync.json()) as { error: string }).error,
      "FORM_LOCKED"
    );
  } finally {
    await fx.cleanup();
  }
});

test("public submission respects rate limiting and CLOSED form status", async () => {
  let allowed = false;
  const fx = await createIntegrationFixture(async () => ({ allowed }));
  try {
    await fx.handlers.configureAdminRegistrationForm(
      fx.adminMutate(`${ORIGIN}/api/registrations`, "POST", {
        tournamentId: fx.tournament.id,
        slug: "rate-limit-test",
        status: "CLOSED",
        minTeamSize: 4,
        maxTeamSize: 8,
      })
    );

    const limited = await fx.handlers.submitPublicRegistration(
      fx.publicSubmit("rate-limit-test", {
        registrationType: "FREE_AGENT",
        members: [makeMemberPayload({ email: "a@example.com" })],
      }),
      "rate-limit-test"
    );
    assert.equal(limited.status, 429);
    assert.equal(((await limited.json()) as { error: string }).error, "RATE_LIMITED");

    allowed = true;
    const closed = await fx.handlers.submitPublicRegistration(
      fx.publicSubmit("rate-limit-test", {
        registrationType: "FREE_AGENT",
        members: [makeMemberPayload({ email: "a@example.com" })],
      }),
      "rate-limit-test"
    );
    assert.equal(closed.status, 409);
    assert.equal(
      ((await closed.json()) as { error: string }).error,
      "REGISTRATION_CLOSED"
    );
  } finally {
    await fx.cleanup();
  }
});

test("admin can move Free Agents between groups without reshuffling others and reset to auto grouping", async () => {
  const fx = await createIntegrationFixture();
  try {
    await fx.handlers.configureAdminRegistrationForm(
      fx.adminMutate(`${ORIGIN}/api/registrations`, "POST", {
        tournamentId: fx.tournament.id,
        slug: "drag-drop-test",
        status: "OPEN",
        minTeamSize: 4,
        maxTeamSize: 8,
      })
    );

    const scores = ["115", "112", "110", "108", "78", "76", "74", "72"];
    for (let i = 0; i < scores.length; i += 1) {
      const res = await fx.handlers.submitPublicRegistration(
        fx.publicSubmit("drag-drop-test", {
          registrationType: "FREE_AGENT",
          members: [
            makeMemberPayload({
              email: `dd${i}@example.com`,
              chineseName: `散队${i}`,
              englishName: `Agent ${i}`,
              englishScoreType: "TOEFL_IBT",
              englishScoreRaw: scores[i],
            }),
          ],
        }),
        "drag-drop-test"
      );
      assert.equal(res.status, 201);
    }

    const initialRes = await fx.handlers.readAdminRegistrations(
      fx.adminRead(`${ORIGIN}/api/registrations?tournamentId=${fx.tournament.id}`)
    );
    const initial = (await initialRes.json()) as AdminRegistrationsData;
    assert.equal(initial.plan.freeAgentTeams.length, 2);
    assert.deepEqual(
      initial.plan.freeAgentTeams.map((t) => t.members.length),
      [4, 4]
    );
    assert.equal(initial.plan.freeAgentTeams[0].isManual, false);

    // Move first member of group 1 to group 2 -> 3 (INCOMPLETE) and 5 (READY)
    const movedMemberId = initial.plan.freeAgentTeams[0].members[0].record.id;
    const moveRes = await fx.handlers.mutateAdminSubmission(
      fx.adminMutate(`${ORIGIN}/api/registrations`, "PATCH", {
        action: "MOVE_FREE_AGENT",
        tournamentId: fx.tournament.id,
        submissionId: movedMemberId,
        targetGroupNumber: 2,
      })
    );
    assert.equal(moveRes.status, 200);
    const afterMove = (await moveRes.json()) as AdminRegistrationsData;
    assert.deepEqual(
      afterMove.plan.freeAgentTeams.map((t) => ({
        groupNumber: t.groupNumber,
        count: t.members.length,
        status: t.status,
        isManual: t.isManual,
      })),
      [
        { groupNumber: 1, count: 3, status: "INCOMPLETE", isManual: true },
        { groupNumber: 2, count: 5, status: "READY", isManual: true },
      ]
    );
    assert.ok(
      afterMove.plan.freeAgentTeams[1].members.some(
        (m) => m.record.id === movedMemberId
      )
    );

    // Reset back to automatic DP grouping -> 4 + 4 (both READY, isManual: false)
    const resetRes = await fx.handlers.mutateAdminSubmission(
      fx.adminMutate(`${ORIGIN}/api/registrations`, "PATCH", {
        action: "RESET_FREE_AGENT_GROUPS",
        tournamentId: fx.tournament.id,
      })
    );
    assert.equal(resetRes.status, 200);
    const afterReset = (await resetRes.json()) as AdminRegistrationsData;
    assert.deepEqual(
      afterReset.plan.freeAgentTeams.map((t) => ({
        count: t.members.length,
        status: t.status,
        isManual: t.isManual,
      })),
      [
        { count: 4, status: "READY", isManual: false },
        { count: 4, status: "READY", isManual: false },
      ]
    );
  } finally {
    await fx.cleanup();
  }
});
