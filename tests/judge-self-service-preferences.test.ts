import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { createAdminJudgeManagementHandlers } from "../lib/authorization/admin-judge-management";
import {
  judgeAssignmentMutationMessage,
  judgeEligibleForPairing,
  judgeEligibleForPairingPosition,
} from "../lib/authorization/admin-judge-assignment-presentation";
import type { AdminJudge } from "../lib/authorization/admin-judges-client";
import type { AdminPairing } from "../lib/authorization/admin-pairings-client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createJudgeAssignmentManagementHandlers } from "../lib/authorization/judge-assignment-management";
import { createJudgePreferencesHandlers } from "../lib/authorization/judge-preferences";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  parseJudgeAvailability,
  UNRESTRICTED_JUDGE_AVAILABILITY,
} from "../lib/judges/judge-availability";
import {
  describeJudgeConflictSummary,
  findConflictingExistingAssignment,
  judgeHasTeamConflict,
  normalizeConflictNote,
  parseJudgeConflictDeclaration,
  resolveEffectiveConflictDeclaration,
  serializeJudgeConflictDeclaration,
} from "../lib/judges/judge-conflicts";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const ORIGIN = "https://trialtab.example";
const NOW = new Date("2030-03-10T12:00:00.000Z");

// ---------------------------------------------------------------------------
// Pure domain rules
// ---------------------------------------------------------------------------

test("conflict declaration parser handles unsubmitted, valid, and corrupt documents fail-closed", () => {
  assert.deepEqual(parseJudgeConflictDeclaration(null), {
    status: "NOT_SUBMITTED",
    updatedAt: null,
  });
  assert.deepEqual(parseJudgeConflictDeclaration("Plain text note"), {
    status: "NOT_SUBMITTED",
    updatedAt: null,
  });

  const serialized = serializeJudgeConflictDeclaration({
    status: "NO_CONFLICTS",
    updatedAt: NOW.toISOString(),
  });
  assert.deepEqual(parseJudgeConflictDeclaration(serialized), {
    status: "NO_CONFLICTS",
    updatedAt: NOW.toISOString(),
  });

  for (const corrupt of [
    '{"trialtabJudgeConflictDeclaration":2,"status":"NO_CONFLICTS","updatedAt":"2030-01-01T00:00:00.000Z"}',
    '{"trialtabJudgeConflictDeclaration":1,"status":"UNKNOWN","updatedAt":"2030-01-01T00:00:00.000Z"}',
    '{"trialtabJudgeConflictDeclaration":1,"status":"NO_CONFLICTS","updatedAt":"not-a-date"}',
    '{"trialtabJudgeConflictDeclaration":1,"status":"NO_CONFLICTS","updatedAt":"2030-01-01T00:00:00.000Z","extra":1}',
  ]) {
    assert.equal(parseJudgeConflictDeclaration(corrupt).status, "INVALID", corrupt);
  }
});

test("effective conflict declaration and summary distinguish unsubmitted, confirmed none, and conflicts", () => {
  assert.equal(
    describeJudgeConflictSummary({ status: "NOT_SUBMITTED", updatedAt: null }, []),
    "Not submitted"
  );
  assert.equal(
    describeJudgeConflictSummary(
      { status: "NO_CONFLICTS", updatedAt: NOW.toISOString() },
      []
    ),
    "No conflicts confirmed"
  );
  assert.equal(
    describeJudgeConflictSummary(
      { status: "NOT_SUBMITTED", updatedAt: null },
      [{ teamNumber: "101" }, { teamNumber: "104" }]
    ),
    "Conflicts: 101, 104"
  );
  assert.equal(
    resolveEffectiveConflictDeclaration(
      { status: "NO_CONFLICTS", updatedAt: NOW.toISOString() },
      1
    ).status,
    "HAS_CONFLICTS"
  );
  assert.equal(normalizeConflictNote("  Alma mater  "), "Alma mater");
  assert.equal(normalizeConflictNote("   "), null);
  assert.equal(normalizeConflictNote("a".repeat(201)), "INVALID");
  assert.equal(normalizeConflictNote("line1\nline2"), "INVALID");
});

test("existing assignment compatibility blocks removing assigned round, position, or conflicting assigned team", () => {
  const existing = [
    {
      roundNumber: 2,
      isChampionship: false,
      position: "SCORING" as const,
      prosecutionId: "team-1",
      defenseId: "team-2",
    },
  ];
  assert.deepEqual(
    findConflictingExistingAssignment(
      { kind: "RESTRICTED", rounds: [1, 3], positions: ["PRESIDING", "SCORING"], championship: false },
      new Set(),
      existing
    ),
    { kind: "UNAVAILABLE", roundNumber: 2, isChampionship: false, position: "SCORING" }
  );
  assert.deepEqual(
    findConflictingExistingAssignment(
      { kind: "RESTRICTED", rounds: [2], positions: ["PRESIDING"], championship: false },
      new Set(),
      existing
    ),
    { kind: "UNAVAILABLE", roundNumber: 2, isChampionship: false, position: "SCORING" }
  );
  assert.deepEqual(
    findConflictingExistingAssignment(
      UNRESTRICTED_JUDGE_AVAILABILITY,
      new Set(["team-2"]),
      existing
    ),
    { kind: "TEAM_CONFLICT", teamId: "team-2", roundNumber: 2, isChampionship: false }
  );
  assert.deepEqual(
    findConflictingExistingAssignment(
      { kind: "RESTRICTED", rounds: [2, 4], positions: ["SCORING"], championship: false },
      new Set(["team-3"]),
      existing
    ),
    { kind: "OK" }
  );
  assert.equal(
    judgeHasTeamConflict(["team-2"], { prosecutionId: "team-1", defenseId: "team-2" }),
    true
  );
  assert.equal(
    judgeHasTeamConflict(["team-3"], { prosecutionId: "team-1", defenseId: "team-2" }),
    false
  );
});

test("Pairings selector excludes conflicted Judges and explains JUDGE_TEAM_CONFLICT", () => {
  const pairing: AdminPairing = {
    id: "p1",
    roundNumber: 1,
    room: "Room 101",
    prosecutionId: "team-1",
    defenseId: "team-2",
    presidingJudgeName: null,
    scoringJudgeNames: null,
    prosecutionTeam: { id: "team-1", teamNumber: "101", name: "Alpha" },
    defenseTeam: { id: "team-2", teamNumber: "102", name: "Beta" },
  };
  const conflictedJudge: AdminJudge = {
    id: "j1",
    name: "Judge One",
    legacyContactEmail: null,
    identityContactEmail: null,
    verifiedAccountEmail: "j1@example.com",
    identityStatus: "CLAIMED",
    invitationStatus: "CLAIMED",
    accessStatus: "ACTIVE",
    availability: UNRESTRICTED_JUDGE_AVAILABILITY,
    conflictDeclaration: { status: "HAS_CONFLICTS", updatedAt: NOW.toISOString() },
    conflicts: [
      { teamId: "team-2", teamNumber: "102", teamName: "Beta", note: "Alma mater" },
    ],
    assignments: [],
  };
  const clearJudge: AdminJudge = {
    ...conflictedJudge,
    id: "j2",
    name: "Judge Two",
    conflictDeclaration: { status: "NO_CONFLICTS", updatedAt: NOW.toISOString() },
    conflicts: [],
  };

  assert.equal(judgeEligibleForPairing(conflictedJudge, pairing), false);
  assert.equal(
    judgeEligibleForPairingPosition(conflictedJudge, pairing, "SCORING"),
    false
  );
  assert.equal(judgeEligibleForPairing(clearJudge, pairing), true);
  assert.equal(
    judgeEligibleForPairingPosition(clearJudge, pairing, "SCORING"),
    true
  );
  assert.match(
    judgeAssignmentMutationMessage(
      { kind: "INVALID", error: "JUDGE_TEAM_CONFLICT" },
      "ASSIGN"
    ),
    /declared conflict with a team/
  );
});

// ---------------------------------------------------------------------------
// Integration: Judge self-service API + Pairings conflict enforcement + Admin read
// ---------------------------------------------------------------------------

async function createIntegrationFixture() {
  const temporary = createDisposableTestDatabase("numt-judge-prefs-");
  deployCommittedMigrations(process.cwd(), temporary);
  const adapter = new PrismaBetterSqlite3({ url: temporary.databaseUrl });
  const database = new PrismaClient({ adapter });

  const csrfKey = Buffer.alloc(32, 77).toString("base64");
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

  const preferencesHandlers = createJudgePreferencesHandlers({
    database,
    authenticateRead: authService.authenticateRead,
    authenticateMutation: authService.authenticateMutation,
    now: () => NOW,
  });
  const assignmentHandlers = createJudgeAssignmentManagementHandlers({
    database,
    authenticateRead: authService.authenticateRead,
    authenticateMutation: authService.authenticateMutation,
    now: () => NOW,
  });
  const adminJudgeHandlers = createAdminJudgeManagementHandlers({
    database,
    authenticateRead: authService.authenticateRead,
    authenticateMutation: authService.authenticateMutation,
    now: () => NOW,
    getInvitations: () => {
      throw new Error("unused in read test");
    },
    credentials: {
      revokeCredentialsForIdentity: async () => undefined,
    } as never,
  });

  await database.tournament.create({
    data: { id: "t1", name: "Spring Beta 2", rounds: 4, format: "4v4" },
  });
  await database.team.createMany({
    data: [
      { id: "team-101", tournamentId: "t1", teamNumber: "101", name: "Alpha" },
      { id: "team-102", tournamentId: "t1", teamNumber: "102", name: "Beta" },
      { id: "team-103", tournamentId: "t1", teamNumber: "103", name: "Gamma" },
      { id: "team-104", tournamentId: "t1", teamNumber: "104", name: "Delta" },
    ],
  });
  await database.pairing.createMany({
    data: [
      {
        id: "pairing-r1-a",
        tournamentId: "t1",
        roundNumber: 1,
        prosecutionId: "team-101",
        defenseId: "team-102",
      },
      {
        id: "pairing-r1-b",
        tournamentId: "t1",
        roundNumber: 1,
        prosecutionId: "team-103",
        defenseId: "team-104",
      },
      {
        id: "pairing-r2-a",
        tournamentId: "t1",
        roundNumber: 2,
        prosecutionId: "team-101",
        defenseId: "team-103",
      },
    ],
  });

  const adminUser = await database.user.create({ data: { id: "user-admin" } });
  const judgeUser = await database.user.create({ data: { id: "user-judge" } });
  const otherUser = await database.user.create({ data: { id: "user-other" } });

  await database.userEmail.createMany({
    data: [
      {
        userId: adminUser.id,
        displayEmail: "admin@example.com",
        normalizedEmail: "admin@example.com",
        verifiedAt: NOW,
        isPrimary: true,
      },
      {
        userId: judgeUser.id,
        displayEmail: "judge@example.com",
        normalizedEmail: "judge@example.com",
        verifiedAt: NOW,
        isPrimary: true,
      },
    ],
  });

  await database.tournamentMembership.createMany({
    data: [
      { userId: adminUser.id, tournamentId: "t1", role: "ADMIN" },
      { userId: judgeUser.id, tournamentId: "t1", role: "JUDGE" },
      { userId: otherUser.id, tournamentId: "t1", role: "PARTICIPANT" },
    ],
  });
  await backfillFixtureRoleGrants(database);

  const judge = await database.judge.create({
    data: {
      id: "judge-1",
      tournamentId: "t1",
      name: "Judge Morgan",
      accessCode: "legacy-unused",
    },
  });
  await database.tournamentIdentity.create({
    data: {
      tournamentId: "t1",
      type: "JUDGE",
      judgeId: judge.id,
      claimedByUserId: judgeUser.id,
      claimedAt: NOW,
    },
  });

  const makeSession = async (userId: string) => {
    const created = await sessionLifecycle.createForUser({ userId, now: NOW });
    const csrfToken = createSessionCsrfToken(created.session.id, csrfKeyring);
    const cookie = `${sessionConfig.cookieName}=${created.token}`;
    return {
      get: (path: string) =>
        new Request(`${ORIGIN}${path}`, {
          method: "GET",
          headers: { Cookie: cookie },
        }),
      mutate: (
        method: "POST" | "PUT" | "PATCH" | "DELETE",
        path: string,
        body: unknown,
        includeCsrf = true
      ) =>
        new Request(`${ORIGIN}${path}`, {
          method,
          headers: {
            Cookie: cookie,
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
            ...(includeCsrf ? { "x-numt-csrf": csrfToken } : {}),
          },
          body: JSON.stringify(body),
        }),
    };
  };

  return {
    database,
    temporary,
    preferencesHandlers,
    assignmentHandlers,
    adminJudgeHandlers,
    admin: await makeSession(adminUser.id),
    judge: await makeSession(judgeUser.id),
    participant: await makeSession(otherUser.id),
  };
}

test("Judge self-service preferences enforce auth, CSRF, conflict validation, hard-blocking on Pairings, and Option A assignment protection", async () => {
  const fixture = await createIntegrationFixture();
  try {
    // 1. Auth & role isolation
    const anonRes = await fixture.preferencesHandlers.readPreferences(
      new Request(`${ORIGIN}/api/judge/preferences?tournamentId=t1`)
    );
    assert.equal(anonRes.status, 401);

    const participantRes = await fixture.preferencesHandlers.readPreferences(
      fixture.participant.get("/api/judge/preferences?tournamentId=t1")
    );
    assert.equal(participantRes.status, 403);

    const adminOnlyRes = await fixture.preferencesHandlers.readPreferences(
      fixture.admin.get("/api/judge/preferences?tournamentId=t1")
    );
    assert.equal(adminOnlyRes.status, 403);

    // 2. Initial GET returns unsubmitted state and tournament teams
    const initialRes = await fixture.preferencesHandlers.readPreferences(
      fixture.judge.get("/api/judge/preferences?tournamentId=t1")
    );
    assert.equal(initialRes.status, 200);
    const initialBody = (await initialRes.json()) as {
      availability: { kind: string };
      conflictDeclaration: { status: string; updatedAt: string | null };
      conflicts: unknown[];
      teams: { id: string; teamNumber: string }[];
      assignedConstraints: { rounds: number[]; teamIds: string[] };
    };
    assert.equal(initialBody.availability.kind, "UNRESTRICTED");
    assert.equal(initialBody.conflictDeclaration.status, "NOT_SUBMITTED");
    assert.equal(initialBody.conflicts.length, 0);
    assert.deepEqual(
      initialBody.teams.map((t) => t.teamNumber),
      ["101", "102", "103", "104"]
    );

    // 3. Missing CSRF is rejected
    const noCsrfRes = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate(
        "PUT",
        "/api/judge/preferences",
        {
          tournamentId: "t1",
          availability: { allAvailable: true, rounds: [1, 2, 3, 4], positions: ["PRESIDING", "SCORING"], championship: true },
          noConflicts: true,
          conflicts: [],
        },
        false
      )
    );
    assert.equal(noCsrfRes.status, 403);

    // 4. Invalid conflict combinations are rejected
    const emptyWithoutConfirm = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: { allAvailable: true, rounds: [1, 2, 3, 4], positions: ["PRESIDING", "SCORING"], championship: true },
        noConflicts: false,
        conflicts: [],
      })
    );
    assert.equal(emptyWithoutConfirm.status, 400);

    const bothNoConflictsAndList = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: { allAvailable: true, rounds: [1, 2, 3, 4], positions: ["PRESIDING", "SCORING"], championship: true },
        noConflicts: true,
        conflicts: [{ teamId: "team-101", note: null }],
      })
    );
    assert.equal(bothNoConflictsAndList.status, 400);

    // 5. Save explicit "No conflicts" + restricted availability (Rounds 1, 2; Scoring only)
    const saveNoneRes = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: {
          allAvailable: false,
          rounds: [1, 2],
          positions: ["SCORING"],
          championship: false,
        },
        noConflicts: true,
        conflicts: [],
      })
    );
    assert.equal(saveNoneRes.status, 200);
    const savedNone = (await saveNoneRes.json()) as {
      availability: { kind: string; rounds?: number[]; positions?: string[] };
      conflictDeclaration: { status: string; updatedAt: string | null };
    };
    assert.equal(savedNone.availability.kind, "RESTRICTED");
    assert.deepEqual(savedNone.availability.rounds, [1, 2]);
    assert.deepEqual(savedNone.availability.positions, ["SCORING"]);
    assert.equal(savedNone.conflictDeclaration.status, "NO_CONFLICTS");
    assert.ok(savedNone.conflictDeclaration.updatedAt);

    // 6. Save a conflict against Team 101 (with note)
    const saveConflictRes = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: {
          allAvailable: false,
          rounds: [1, 2],
          positions: ["SCORING"],
          championship: false,
        },
        noConflicts: false,
        conflicts: [{ teamId: "team-101", note: "Former coach" }],
      })
    );
    assert.equal(saveConflictRes.status, 200);

    // Verify Admin /api/judges exposes availability + conflicts read-only
    const adminListRes = await fixture.adminJudgeHandlers.listJudges(
      fixture.admin.get("/api/judges?tournamentId=t1")
    );
    assert.equal(adminListRes.status, 200);
    const adminJudges = (await adminListRes.json()) as {
      id: string;
      conflictDeclaration: { status: string };
      conflicts: { teamId: string; teamNumber: string; note: string | null }[];
    }[];
    assert.equal(adminJudges.length, 1);
    assert.equal(adminJudges[0].conflictDeclaration.status, "HAS_CONFLICTS");
    assert.deepEqual(adminJudges[0].conflicts, [
      {
        teamId: "team-101",
        teamNumber: "101",
        teamName: "Alpha",
        note: "Former coach",
      },
    ]);

    // 7. Hard-block on Pairings: assigning Judge to pairing-r1-a (101 vs 102) fails with JUDGE_TEAM_CONFLICT
    const blockedAssign = await fixture.assignmentHandlers.createAssignment(
      fixture.admin.mutate("POST", "/api/judge-assignments", {
        judgeId: "judge-1",
        pairingId: "pairing-r1-a",
        position: "SCORING",
      })
    );
    assert.equal(blockedAssign.status, 409);
    assert.deepEqual(await blockedAssign.json(), { error: "JUDGE_TEAM_CONFLICT" });

    // Assigning Judge to pairing-r1-b (103 vs 104, Scoring) SUCCEEDS
    const allowedAssign = await fixture.assignmentHandlers.createAssignment(
      fixture.admin.mutate("POST", "/api/judge-assignments", {
        judgeId: "judge-1",
        pairingId: "pairing-r1-b",
        position: "SCORING",
      })
    );
    assert.equal(allowedAssign.status, 201);

    // 8. Option A protection: Judge cannot drop Round 1, drop SCORING, or mark Team 103/104 conflicted
    const dropAssignedRound = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: {
          allAvailable: false,
          rounds: [2],
          positions: ["SCORING"],
          championship: false,
        },
        noConflicts: false,
        conflicts: [{ teamId: "team-101", note: "Former coach" }],
      })
    );
    assert.equal(dropAssignedRound.status, 409);
    assert.equal(
      ((await dropAssignedRound.json()) as { error: string }).error,
      "EXISTING_ASSIGNMENT_UNAVAILABLE"
    );

    const dropAssignedPosition = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: {
          allAvailable: false,
          rounds: [1, 2],
          positions: ["PRESIDING"],
          championship: false,
        },
        noConflicts: false,
        conflicts: [{ teamId: "team-101", note: "Former coach" }],
      })
    );
    assert.equal(dropAssignedPosition.status, 409);
    assert.equal(
      ((await dropAssignedPosition.json()) as { error: string }).error,
      "EXISTING_ASSIGNMENT_UNAVAILABLE"
    );

    const conflictAssignedTeam = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: {
          allAvailable: false,
          rounds: [1, 2],
          positions: ["SCORING"],
          championship: false,
        },
        noConflicts: false,
        conflicts: [{ teamId: "team-103", note: "Sibling" }],
      })
    );
    assert.equal(conflictAssignedTeam.status, 409);
    assert.equal(
      ((await conflictAssignedTeam.json()) as { error: string }).error,
      "EXISTING_ASSIGNMENT_TEAM_CONFLICT"
    );

    // Still allowed to add unassigned Team 102 and keep Round 1 Scoring
    const validUpdate = await fixture.preferencesHandlers.updatePreferences(
      fixture.judge.mutate("PUT", "/api/judge/preferences", {
        tournamentId: "t1",
        availability: {
          allAvailable: false,
          rounds: [1, 3],
          positions: ["PRESIDING", "SCORING"],
          championship: true,
        },
        noConflicts: false,
        conflicts: [
          { teamId: "team-101", note: "Former coach" },
          { teamId: "team-102", note: null },
        ],
      })
    );
    assert.equal(validUpdate.status, 200);
    const storedJudge = await fixture.database.judge.findUnique({
      where: { id: "judge-1" },
      select: { preferences: true },
    });
    assert.equal(parseJudgeAvailability(storedJudge?.preferences).kind, "RESTRICTED");
  } finally {
    await fixture.database.$disconnect();
    fixture.temporary.cleanup();
  }
});
