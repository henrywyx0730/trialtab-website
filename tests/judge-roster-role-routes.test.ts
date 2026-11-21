import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { roundRosterVersion } from "../lib/authorization/round-roster-version";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

// Judge-controlled participant selection: PATCH /api/rosters records one role
// on the existing RoundRoleAssignment roster, for assigned Judges and ADMINs,
// with compare-and-set on the participant the caller last saw.

const origin = "https://numt.example";
const now = new Date("2030-01-02T03:04:05.000Z");
const configuration = parseSessionSecurityConfiguration({
  applicationOrigin: origin,
  environment: "test",
});
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 71).toString("base64")}`,
});
const users = [
  "judge-presiding",
  "judge-scoring",
  "judge-unassigned",
  "judge-other-tournament",
  "admin-a",
  "outsider",
] as const;
type UserId = (typeof users)[number];

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-judge-roster-role-");
  deployCommittedMigrations(process.cwd(), temporary);
  const { PrismaClient } = await import("../app/generated/prisma/client");
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
      { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({ data: users.map((id) => ({ id })) });
  await database.tournamentMembership.createMany({
    data: [
      { id: "m-presiding", userId: "judge-presiding", tournamentId: "tournament-a", role: "JUDGE" },
      { id: "m-scoring", userId: "judge-scoring", tournamentId: "tournament-a", role: "JUDGE" },
      { id: "m-unassigned", userId: "judge-unassigned", tournamentId: "tournament-a", role: "JUDGE" },
      { id: "m-other", userId: "judge-other-tournament", tournamentId: "tournament-b", role: "JUDGE" },
      { id: "m-admin", userId: "admin-a", tournamentId: "tournament-a", role: "ADMIN" },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-p", tournamentId: "tournament-a", teamNumber: "101" },
      { id: "team-d", tournamentId: "tournament-a", teamNumber: "102" },
      { id: "team-x", tournamentId: "tournament-a", teamNumber: "103" },
      { id: "team-b1", tournamentId: "tournament-b", teamNumber: "201" },
      { id: "team-b2", tournamentId: "tournament-b", teamNumber: "202" },
    ],
  });
  await database.teamMember.createMany({
    data: [
      { id: "p-ann", teamId: "team-p", name: "Ann Prosecutor" },
      { id: "p-ben", teamId: "team-p", name: "Ben Prosecutor" },
      { id: "d-cal", teamId: "team-d", name: "Cal Defender" },
      { id: "x-dee", teamId: "team-x", name: "Dee Unrelated" },
      { id: "b-eve", teamId: "team-b1", name: "Eve Foreign" },
    ],
  });
  await database.pairing.createMany({
    data: [
      { id: "pairing-1", tournamentId: "tournament-a", roundNumber: 1, prosecutionId: "team-p", defenseId: "team-d" },
      { id: "pairing-2", tournamentId: "tournament-a", roundNumber: 2, prosecutionId: "team-x", defenseId: "team-p" },
      { id: "pairing-b", tournamentId: "tournament-b", roundNumber: 1, prosecutionId: "team-b1", defenseId: "team-b2" },
    ],
  });
  await database.judge.createMany({
    data: [
      { id: "judge-1", tournamentId: "tournament-a", name: "Presiding Judge", accessCode: "c1" },
      { id: "judge-2", tournamentId: "tournament-a", name: "Scoring Judge", accessCode: "c2" },
      { id: "judge-3", tournamentId: "tournament-a", name: "Unassigned Judge", accessCode: "c3" },
      { id: "judge-b", tournamentId: "tournament-b", name: "Other Judge", accessCode: "c4" },
    ],
  });
  await database.tournamentIdentity.createMany({
    data: [
      { id: "i-1", tournamentId: "tournament-a", type: "JUDGE", claimedByUserId: "judge-presiding", judgeId: "judge-1", claimedAt: now },
      { id: "i-2", tournamentId: "tournament-a", type: "JUDGE", claimedByUserId: "judge-scoring", judgeId: "judge-2", claimedAt: now },
      { id: "i-3", tournamentId: "tournament-a", type: "JUDGE", claimedByUserId: "judge-unassigned", judgeId: "judge-3", claimedAt: now },
      { id: "i-b", tournamentId: "tournament-b", type: "JUDGE", claimedByUserId: "judge-other-tournament", judgeId: "judge-b", claimedAt: now },
    ],
  });
  await database.judgeAssignment.createMany({
    data: [
      { id: "a-presiding", pairingId: "pairing-1", judgeId: "judge-1", position: "PRESIDING", status: "assigned" },
      { id: "a-scoring", pairingId: "pairing-1", judgeId: "judge-2", position: "SCORING", status: "assigned" },
      { id: "a-unassigned-other", pairingId: "pairing-2", judgeId: "judge-3", position: "PRESIDING", status: "assigned" },
      { id: "a-b", pairingId: "pairing-b", judgeId: "judge-b", position: "PRESIDING", status: "assigned" },
    ],
  });
  // The scoring Judge already submitted a scored Ballot for this pairing.
  await database.ballot.create({
    data: {
      id: "ballot-scoring",
      pairingId: "pairing-1",
      judgeAssignmentId: "a-scoring",
      judgeName: "Scoring Judge",
      prosecutionTotal: 9,
      defenseTotal: 7,
      winnerTeamId: "team-p",
      margin: 2,
      generalComments: "Submitted comments",
      provenance: "JUDGE_ONLINE",
      lifecycleStatus: "SUBMITTED",
      submitted: true,
      scores: {
        create: [
          { side: "P", category: "opening", slot: null, value: 9, comment: "Strong opening" },
          { side: "D", category: "opening", slot: null, value: 7, comment: null },
        ],
      },
      awardNominations: {
        create: [
          { teamId: "team-p", studentName: "Ann Prosecutor", category: "attorney", side: "P", rank: 1, points: 5 },
        ],
      },
    },
  });

  const lifecycle = createSessionLifecycleService({ database });
  const sessions = new Map<string, Awaited<ReturnType<typeof lifecycle.createForUser>>>();
  for (const userId of users) {
    sessions.set(userId, await lifecycle.createForUser({ userId, now }));
  }
  const requests = createSessionRequestService({
    lifecycleService: lifecycle,
    getConfiguration: () => configuration,
    getCsrfKeyring: () => csrfKeyring,
    async renewCookie() {},
  });
  const authorization = createAuthenticatedAuthorizationService({
    policy: createAuthorizationPolicyService({ database }),
    resolveAuthenticatedRequest: requests.resolveAuthenticatedRequest,
    validateAuthenticatedRequestMutation: requests.validateAuthenticatedRequestMutation,
  });
  const { createRosterMutationHandlers } = await import("../lib/authorization/roster-mutations");
  const handlers = createRosterMutationHandlers({
    database,
    authenticateMutation: authorization.authenticateMutation,
    now: () => now,
  });

  function headersFor(userId: UserId, csrf = true) {
    const session = sessions.get(userId);
    assert.ok(session);
    const headers = new Headers({
      cookie: `${configuration.cookieName}=${session.token}`,
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    if (csrf) headers.set("x-numt-csrf", createSessionCsrfToken(session.session.id, csrfKeyring));
    return headers;
  }

  function patch(userId: UserId, body: Record<string, unknown>, csrf = true) {
    return handlers.saveRosterRole(
      new Request(`${origin}/api/rosters`, {
        method: "PATCH",
        headers: headersFor(userId, csrf),
        body: JSON.stringify({
          pairingId: "pairing-1",
          side: "P",
          role: "opening",
          witnessSlot: null,
          memberId: null,
          expectedMemberId: null,
          ...body,
        }),
      })
    );
  }

  function adminPost(version: string, assignments: unknown[]) {
    const headers = headersFor("admin-a");
    headers.set("if-match", version);
    return handlers.saveRoster(
      new Request(`${origin}/api/rosters`, {
        method: "POST",
        headers,
        body: JSON.stringify({ pairingId: "pairing-1", teamId: "team-p", side: "P", assignments }),
      })
    );
  }

  const roster = () =>
    database.roundRoleAssignment.findMany({
      where: { pairingId: "pairing-1" },
      select: { teamId: true, memberId: true, side: true, role: true, witnessSlot: true },
      orderBy: [{ side: "asc" }, { role: "asc" }, { witnessSlot: "asc" }],
    });
  const scoredBallot = () =>
    database.ballot.findUnique({
      where: { id: "ballot-scoring" },
      include: {
        scores: { orderBy: [{ side: "asc" }, { category: "asc" }] },
        awardNominations: true,
        revisions: true,
      },
    });

  return { database, temporary, patch, adminPost, roster, scoredBallot };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function fixture(run: (context: Fixture) => Promise<void>) {
  const context = await makeFixture();
  const info = console.info;
  console.info = () => {};
  try {
    await run(context);
  } finally {
    console.info = info;
    await context.database.$disconnect();
    context.temporary.cleanup();
  }
}

type RoleAssignmentBody = {
  roleAssignments?: Array<{ side: string; role: string; witnessSlot: number | null; participantName: string; memberId?: string }>;
  error?: string;
};

async function body(response: Response) {
  return (await response.json()) as RoleAssignmentBody;
}

test("an assigned Judge records participants on an empty roster; other roles are preserved and multiple roles are allowed", () =>
  fixture(async ({ patch, roster }) => {
    assert.deepEqual(await roster(), []);

    const opening = await patch("judge-presiding", { memberId: "p-ann" });
    assert.equal(opening.status, 200);
    assert.equal(opening.headers.get("cache-control"), "private, no-store");
    assert.deepEqual((await body(opening)).roleAssignments, [
      { side: "P", role: "opening", witnessSlot: null, participantName: "Ann Prosecutor", memberId: "p-ann" },
    ]);

    // The same student may perform several roles; the opposing team's
    // crossing attorney is recorded on the Defense side.
    assert.equal((await patch("judge-presiding", { role: "closing", memberId: "p-ann" })).status, 200);
    assert.equal(
      (await patch("judge-presiding", { side: "D", role: "cross_attorney", witnessSlot: 1, memberId: "d-cal" })).status,
      200
    );
    assert.deepEqual(await roster(), [
      { teamId: "team-d", memberId: "d-cal", side: "D", role: "cross_attorney", witnessSlot: 1 },
      { teamId: "team-p", memberId: "p-ann", side: "P", role: "closing", witnessSlot: null },
      { teamId: "team-p", memberId: "p-ann", side: "P", role: "opening", witnessSlot: null },
    ]);

    // The other assigned Judge's own Ballot is SUBMITTED, so that Judge may no
    // longer change participants (covered in detail below).
    const witness = await patch("judge-scoring", { role: "witness", witnessSlot: 2, memberId: "p-ben" });
    assert.equal(witness.status, 409);
    assert.equal((await body(witness)).error, "BALLOT_SUBMITTED");

    // Clearing a role removes only that role.
    const cleared = await patch("judge-presiding", { role: "closing", memberId: null, expectedMemberId: "p-ann" });
    assert.equal(cleared.status, 200);
    assert.deepEqual(await roster(), [
      { teamId: "team-d", memberId: "d-cal", side: "D", role: "cross_attorney", witnessSlot: 1 },
      { teamId: "team-p", memberId: "p-ann", side: "P", role: "opening", witnessSlot: null },
    ]);

    // Retrying an already-applied selection is a no-op success.
    assert.equal((await patch("judge-presiding", { memberId: "p-ann", expectedMemberId: "p-ann" })).status, 200);
    assert.equal((await roster()).length, 2);
  }));

test("two Judges cannot silently overwrite each other's participant selection", () =>
  fixture(async ({ database, patch, roster }) => {
    // Reopen the scoring Judge's Ballot so both Judges may select participants.
    await database.ballot.update({
      where: { id: "ballot-scoring" },
      data: { lifecycleStatus: "REOPENED", submitted: false },
    });
    // Both Judges opened the Ballot while opening was unassigned.
    assert.equal((await patch("judge-presiding", { memberId: "p-ann", expectedMemberId: null })).status, 200);

    const stale = await patch("judge-scoring", { memberId: "p-ben", expectedMemberId: null });
    assert.equal(stale.status, 409);
    const conflict = await body(stale);
    assert.equal(conflict.error, "CONCURRENT_MODIFICATION");
    // The losing Judge is told who is recorded now.
    assert.deepEqual(conflict.roleAssignments, [
      { side: "P", role: "opening", witnessSlot: null, participantName: "Ann Prosecutor", memberId: "p-ann" },
    ]);
    assert.deepEqual(await roster(), [
      { teamId: "team-p", memberId: "p-ann", side: "P", role: "opening", witnessSlot: null },
    ]);

    // After seeing the current value, the second Judge may deliberately change it.
    assert.equal((await patch("judge-scoring", { memberId: "p-ben", expectedMemberId: "p-ann" })).status, 200);
    // A different role never conflicts with the other Judge's selection.
    assert.equal((await patch("judge-presiding", { role: "closing", memberId: "p-ann" })).status, 200);
    assert.deepEqual(await roster(), [
      { teamId: "team-p", memberId: "p-ann", side: "P", role: "closing", witnessSlot: null },
      { teamId: "team-p", memberId: "p-ben", side: "P", role: "opening", witnessSlot: null },
    ]);
  }));

test("choosing the participant already recorded is Saved even from a stale view (no false conflict)", () =>
  fixture(async ({ database, patch, roster }) => {
    await database.ballot.update({
      where: { id: "ballot-scoring" },
      data: { lifecycleStatus: "REOPENED", submitted: false },
    });
    assert.equal((await patch("judge-presiding", { memberId: "p-ann", expectedMemberId: null })).status, 200);
    // The scoring Judge still sees "Unassigned" and picks the same student.
    const same = await patch("judge-scoring", { memberId: "p-ann", expectedMemberId: null });
    assert.equal(same.status, 200);
    assert.deepEqual((await body(same)).roleAssignments, [
      { side: "P", role: "opening", witnessSlot: null, participantName: "Ann Prosecutor", memberId: "p-ann" },
    ]);
    // A stale view that asks for a different student is still a real conflict.
    assert.equal((await patch("judge-scoring", { memberId: "p-ben", expectedMemberId: null })).status, 409);
    // Clearing an already-empty role from a stale view is also idempotent.
    assert.equal((await patch("judge-scoring", { role: "closing", memberId: null, expectedMemberId: "p-ben" })).status, 200);
    assert.deepEqual(await roster(), [
      { teamId: "team-p", memberId: "p-ann", side: "P", role: "opening", witnessSlot: null },
    ]);
  }));

test("Judges cannot edit unrelated pairings, tournaments, or teams, and wrong-team participants are rejected", () =>
  fixture(async ({ database, patch, roster }) => {
    // Missing CSRF: refused before any write.
    assert.equal((await patch("judge-presiding", { memberId: "p-ann" }, false)).status, 403);
    // A Judge of the same tournament not assigned to this pairing.
    assert.equal((await patch("judge-unassigned", { memberId: "p-ann" })).status, 403);
    // A Judge of another tournament, and a user with no membership, learn nothing.
    assert.equal((await patch("judge-other-tournament", { memberId: "p-ann" })).status, 404);
    assert.equal((await patch("outsider", { memberId: "p-ann" })).status, 404);
    // The assigned Judge cannot reach another pairing of the same tournament.
    assert.equal((await patch("judge-presiding", { pairingId: "pairing-2", memberId: "p-ann" })).status, 403);
    assert.equal((await patch("judge-presiding", { pairingId: "pairing-b", memberId: "b-eve" })).status, 404);

    // Members of the opposing team (on this side), an unrelated team, or
    // another tournament are refused server-side.
    for (const memberId of ["d-cal", "x-dee", "b-eve", "missing-member"]) {
      assert.equal((await patch("judge-presiding", { memberId })).status, 404, memberId);
    }
    assert.equal((await patch("judge-presiding", { side: "D", memberId: "p-ann" })).status, 404);

    // Malformed roles and slots outside the format.
    for (const invalid of [
      { role: "bailiff" },
      { role: "opening", witnessSlot: 1 },
      { role: "witness", witnessSlot: 3 },
      { role: "witness", witnessSlot: null },
      { side: "X" },
      { memberId: 7 },
      { memberId: "" },
    ]) {
      assert.equal((await patch("judge-presiding", { memberId: "p-ann", ...invalid })).status, 400, JSON.stringify(invalid));
    }
    assert.deepEqual(await roster(), []);
    assert.equal(await database.roundRoleAssignment.count(), 0);
  }));

test("a submitted Ballot stays locked for its Judge; ADMIN corrections still work and never touch scored Ballots", () =>
  fixture(async ({ patch, adminPost, roster, scoredBallot }) => {
    const before = await scoredBallot();
    assert.equal(before?.lifecycleStatus, "SUBMITTED");

    const locked = await patch("judge-scoring", { memberId: "p-ann" });
    assert.equal(locked.status, 409);
    assert.equal((await body(locked)).error, "BALLOT_SUBMITTED");
    assert.deepEqual(await roster(), []);

    // The other Judge (open Ballot) and the ADMIN can still record and correct.
    assert.equal((await patch("judge-presiding", { memberId: "p-ann" })).status, 200);
    assert.equal((await patch("admin-a", { memberId: "p-ben", expectedMemberId: "p-ann" })).status, 200);
    assert.equal((await patch("admin-a", { role: "closing", memberId: "p-ben" })).status, 200);

    // The Official Roster page still detects that the roster changed since it
    // loaded, then saves with the current version.
    const staleAdmin = await adminPost(roundRosterVersion([]), []);
    assert.equal(staleAdmin.status, 409);
    const current = roundRosterVersion(
      (await roster()).map(({ memberId, role, witnessSlot }) => ({ memberId, role, witnessSlot }))
    );
    const corrected = await adminPost(current, [
      { memberId: "p-ann", side: "P", role: "opening", witnessSlot: null },
    ]);
    assert.equal(corrected.status, 200);
    assert.deepEqual(await roster(), [
      { teamId: "team-p", memberId: "p-ann", side: "P", role: "opening", witnessSlot: null },
    ]);

    // Scores, comments, award nominations, lifecycle, and revisions: unchanged.
    assert.deepEqual(await scoredBallot(), before);
  }));

test("ambiguous legacy rows read as unassigned and are replaced by one deliberate selection", () =>
  fixture(async ({ database, patch, roster }) => {
    await database.roundRoleAssignment.createMany({
      data: [
        { pairingId: "pairing-1", teamId: "team-p", memberId: "p-ann", side: "P", role: "opening" },
        { pairingId: "pairing-1", teamId: "team-p", memberId: "p-ben", side: "P", role: "opening" },
      ],
    });
    // Judges were shown "Unassigned" for this ambiguous role, so that is the
    // expected value; a guessed current member is refused.
    assert.equal((await patch("judge-presiding", { memberId: "p-ben", expectedMemberId: "p-ann" })).status, 409);
    assert.equal((await patch("judge-presiding", { memberId: "p-ben", expectedMemberId: null })).status, 200);
    assert.deepEqual(await roster(), [
      { teamId: "team-p", memberId: "p-ben", side: "P", role: "opening", witnessSlot: null },
    ]);
  }));
