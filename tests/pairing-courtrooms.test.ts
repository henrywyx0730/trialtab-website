import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { updateAdminCourtroomSchedule } from "../lib/authorization/admin-courtrooms-client";
import {
  createAdminPairing,
  updateAdminPairingCourtroom,
  type AdminPairing,
} from "../lib/authorization/admin-pairings-client";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createCriticalAdminMutationHandlers } from "../lib/authorization/critical-admin-mutations";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  COURTROOM_MAX_LENGTH,
  courtroomConflict,
  courtroomKey,
  courtroomLabel,
  normalizeCourtroom,
} from "../lib/pairings/courtroom";
import { PAIRINGS_IMAGE_COLUMNS, pairingsRoundImageRows } from "../lib/pairings/pairings-round-image";
import { createDisposableTestDatabase, deployCommittedMigrations } from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

const now = new Date("2031-03-04T05:06:07.000Z");
const origin = "https://numt.example";
const configuration = parseSessionSecurityConfiguration({ applicationOrigin: origin, environment: "test" });
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 77).toString("base64")}`,
});

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-pairing-courtrooms-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });
  await database.tournament.createMany({
    data: [
      { id: "t1", name: "Tournament One", rounds: 4, format: "4v4" },
      { id: "t2", name: "Tournament Two", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({ data: [{ id: "admin" }, { id: "judge-user" }, { id: "other-admin" }] });
  await database.tournamentMembership.createMany({
    data: [
      { id: "m-admin", userId: "admin", tournamentId: "t1", role: "ADMIN" },
      { id: "m-judge", userId: "judge-user", tournamentId: "t1", role: "JUDGE" },
      { id: "m-other", userId: "other-admin", tournamentId: "t2", role: "ADMIN" },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `team-${n}`, tournamentId: "t1", teamNumber: String(100 + n) })),
  });
  await database.pairing.createMany({
    data: [
      { id: "p-r1-a", tournamentId: "t1", roundNumber: 1, prosecutionId: "team-1", defenseId: "team-2", room: "Room 101" },
      { id: "p-r1-b", tournamentId: "t1", roundNumber: 1, prosecutionId: "team-3", defenseId: "team-4" },
      { id: "p-r2-a", tournamentId: "t1", roundNumber: 2, prosecutionId: "team-1", defenseId: "team-3" },
      { id: "final", tournamentId: "t1", roundNumber: 5, prosecutionId: "team-1", defenseId: "team-2", isChampionship: true, room: "Championship" },
    ],
  });

  const sessions = createSessionLifecycleService({ database });
  const issued = new Map<string, Awaited<ReturnType<typeof sessions.createForUser>>>();
  for (const userId of ["admin", "judge-user", "other-admin"]) {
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
  const handlers = createCriticalAdminMutationHandlers({
    database,
    authenticateMutation: authorization.authenticateMutation,
    now: () => now,
  });
  function request(method: "POST" | "PATCH", body: unknown, userId = "admin") {
    const session = issued.get(userId)!;
    return new Request(`${origin}/api/pairings`, {
      method,
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        cookie: `${configuration.cookieName}=${session.token}`,
        "x-numt-csrf": createSessionCsrfToken(session.session.id, csrfKeyring),
      },
      body: JSON.stringify(body),
    });
  }
  const patch = (body: unknown, userId?: string) => handlers.updatePairing(request("PATCH", body, userId));
  const create = (body: unknown, userId?: string) => handlers.createPairing(request("POST", body, userId));
  const room = async (id: string) => (await database.pairing.findUniqueOrThrow({ where: { id } })).room;
  return { temporary, database, patch, create, room };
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

const errorOf = async (response: Response) => ((await response.json()) as { error?: string }).error;

// ---------------------------------------------------------------------------
// Shared courtroom rules
// ---------------------------------------------------------------------------

test("courtroom names compare without case or extra whitespace; empty is TBD", () => {
  assert.equal(normalizeCourtroom("  Room   101 "), "Room 101");
  assert.equal(normalizeCourtroom("   "), null);
  assert.equal(normalizeCourtroom(null), null);
  assert.equal(courtroomKey("ROOM 101"), courtroomKey(" room  101"));
  assert.equal(courtroomKey(""), "");
  assert.equal(courtroomLabel(null), "TBD");
  assert.equal(courtroomLabel(" Room 2 "), "Room 2");

  const pairings = [
    { id: "a", roundNumber: 1, room: "Room 101" },
    { id: "b", roundNumber: 1, room: null },
    { id: "c", roundNumber: 2, room: "Room 202" },
    { id: "f", roundNumber: 1, room: "Room 9", isChampionship: true },
  ];
  assert.equal(courtroomConflict(pairings, { roundNumber: 1, room: "room 101" })?.id, "a");
  assert.equal(courtroomConflict(pairings, { roundNumber: 1, room: "Room 101", excludePairingId: "a" }), null);
  assert.equal(courtroomConflict(pairings, { roundNumber: 2, room: "Room 101" }), null);
  assert.equal(courtroomConflict(pairings, { roundNumber: 1, room: "" }), null);
  assert.equal(courtroomConflict(pairings, { roundNumber: 1, room: "Room 9" }), null);
});

// ---------------------------------------------------------------------------
// Server: create and update through the existing ADMIN-only /api/pairings handlers
// ---------------------------------------------------------------------------

test("a new pairing stores its courtroom, normalized, or none when left empty", () =>
  fixture(async ({ create, database }) => {
    const created = await create({ tournamentId: "t1", roundNumber: 3, prosecutionId: "team-1", defenseId: "team-4", room: "  Room   303 " });
    assert.equal(created.status, 200);
    const createdId = ((await created.json()) as { id: string }).id;
    assert.equal((await database.pairing.findUniqueOrThrow({ where: { id: createdId } })).room, "Room 303");

    const unassigned = await create({ tournamentId: "t1", roundNumber: 3, prosecutionId: "team-2", defenseId: "team-5", room: "" });
    assert.equal(unassigned.status, 200);
    const unassignedId = ((await unassigned.json()) as { id: string }).id;
    assert.equal((await database.pairing.findUniqueOrThrow({ where: { id: unassignedId } })).room, null);

    const omitted = await create({ tournamentId: "t1", roundNumber: 4, prosecutionId: "team-2", defenseId: "team-6" });
    assert.equal(omitted.status, 200);
  }));

test("creating a pairing in a courtroom already used that round is refused", () =>
  fixture(async ({ create, database }) => {
    const before = await database.pairing.count();
    const duplicate = await create({ tournamentId: "t1", roundNumber: 1, prosecutionId: "team-5", defenseId: "team-6", room: " room 101 " });
    assert.equal(duplicate.status, 409);
    assert.equal(await errorOf(duplicate), "COURTROOM_IN_USE");
    assert.equal(await database.pairing.count(), before);
    // The same courtroom in another round is fine.
    const otherRound = await create({ tournamentId: "t1", roundNumber: 2, prosecutionId: "team-5", defenseId: "team-6", room: "Room 101" });
    assert.equal(otherRound.status, 200);
  }));

test("an ADMIN edits, clears, and reassigns a pairing's courtroom without recreating it", () =>
  fixture(async ({ patch, room, database }) => {
    const before = await database.pairing.findUniqueOrThrow({ where: { id: "p-r1-b" } });
    const set = await patch({ id: "p-r1-b", room: " Room   102 " });
    assert.equal(set.status, 200);
    assert.equal(await room("p-r1-b"), "Room 102");
    const after = await database.pairing.findUniqueOrThrow({ where: { id: "p-r1-b" } });
    // Same pairing, same teams and round; only the courtroom changed.
    assert.deepEqual(
      { ...after, room: before.room },
      { ...before }
    );

    const cleared = await patch({ id: "p-r1-b", room: "" });
    assert.equal(cleared.status, 200);
    assert.equal(await room("p-r1-b"), null);

    // Moving a pairing into a courtroom freed by another pairing works.
    assert.equal((await patch({ id: "p-r1-a", room: "" })).status, 200);
    assert.equal((await patch({ id: "p-r1-b", room: "Room 101" })).status, 200);
    assert.equal(await room("p-r1-b"), "Room 101");
  }));

test("updating into a courtroom used elsewhere in the round is refused and changes nothing", () =>
  fixture(async ({ patch, room }) => {
    for (const value of ["Room 101", "ROOM 101", "  room   101  "]) {
      const duplicate = await patch({ id: "p-r1-b", room: value });
      assert.equal(duplicate.status, 409, value);
      assert.equal(await errorOf(duplicate), "COURTROOM_IN_USE");
    }
    assert.equal(await room("p-r1-b"), null);
    // The pairing that owns the courtroom can re-save it.
    assert.equal((await patch({ id: "p-r1-a", room: "room 101" })).status, 200);
    // Another round may use it.
    assert.equal((await patch({ id: "p-r2-a", room: "Room 101" })).status, 200);
  }));

test("a duplicate saved before this rule never blocks unrelated edits", () =>
  fixture(async ({ patch, database, room }) => {
    await database.pairing.update({ where: { id: "p-r1-b" }, data: { room: "Room 101" } });
    // Re-saving the same courtroom (as Courtroom Schedule does) and changing other fields work.
    assert.equal((await patch({ id: "p-r1-b", room: "Room 101", presidingJudgeName: "Display" })).status, 200);
    // Same body the Paper Ballot Entry "Courtroom All Loss" checkbox sends.
    assert.equal((await patch({ id: "p-r1-b", allLossPenalty: true })).status, 200);
    const flagged = await database.pairing.findUniqueOrThrow({ where: { id: "p-r1-b" } });
    assert.equal(flagged.prosecutionAllLossPenalty, true);
    assert.equal(flagged.defenseAllLossPenalty, true);
    assert.equal(await room("p-r1-b"), "Room 101");
    // Fixing the duplicate is allowed.
    assert.equal((await patch({ id: "p-r1-b", room: "Room 104" })).status, 200);
  }));

test("courtroom edits stay ADMIN-only, tournament-scoped, bounded, and away from finals", () =>
  fixture(async ({ patch, room }) => {
    assert.equal((await patch({ id: "p-r1-b", room: "Judge Room" }, "judge-user")).status, 403);
    // Another tournament's ADMIN cannot even see this pairing (existing IDOR protection).
    assert.equal((await patch({ id: "p-r1-b", room: "Foreign Room" }, "other-admin")).status, 404);
    assert.equal(await room("p-r1-b"), null);
    const tooLong = await patch({ id: "p-r1-b", room: "R".repeat(COURTROOM_MAX_LENGTH + 1) });
    assert.equal(tooLong.status, 400);
    assert.equal((await patch({ id: "p-r1-b", room: 101 })).status, 400);
    assert.equal((await patch({ id: "p-r1-b", room: "R".repeat(COURTROOM_MAX_LENGTH) })).status, 200);
    // Championship pairings keep their own workflow.
    assert.equal((await patch({ id: "final", room: "Room 1" })).status, 409);
    assert.equal(await room("final"), "Championship");
  }));

test("changing a courtroom leaves Judge assignments and Ballots untouched", () =>
  fixture(async ({ patch, database }) => {
    await database.judge.create({ data: { id: "judge-1", tournamentId: "t1", name: "Judge One", accessCode: "legacy-1" } });
    await database.judgeAssignment.create({
      data: { id: "assignment-1", pairingId: "p-r1-b", judgeId: "judge-1", position: "PRESIDING", status: "assigned" },
    });
    await database.ballot.create({ data: { id: "ballot-1", pairingId: "p-r1-b", judgeName: "Judge One" } });
    const assignmentBefore = await database.judgeAssignment.findUniqueOrThrow({ where: { id: "assignment-1" } });
    const ballotBefore = await database.ballot.findUniqueOrThrow({ where: { id: "ballot-1" } });

    assert.equal((await patch({ id: "p-r1-b", room: "Room 102" })).status, 200);
    assert.equal((await patch({ id: "p-r1-b", room: "" })).status, 200);

    assert.deepEqual(await database.judgeAssignment.findUniqueOrThrow({ where: { id: "assignment-1" } }), assignmentBefore);
    assert.deepEqual(await database.ballot.findUniqueOrThrow({ where: { id: "ballot-1" } }), ballotBefore);
    assert.equal(await database.judgeAssignment.count(), 1);
  }));

// ---------------------------------------------------------------------------
// Browser clients
// ---------------------------------------------------------------------------

function recordingFetch(responses: Response[]) {
  const calls: Array<{ input: string; init?: RequestInit }> = [];
  return {
    calls,
    async implementation(input: RequestInfo | URL, init?: RequestInit) {
      calls.push({ input: String(input), init });
      return responses.shift()!;
    },
  };
}
const me = () => Response.json({ authenticated: true, user: { id: "admin" }, csrfToken: "csrf" });

test("the Pairings client sends only the courtroom change and reports a courtroom conflict", async () => {
  const ok = recordingFetch([me(), Response.json({ id: "p" })]);
  assert.deepEqual(await updateAdminPairingCourtroom({ id: "p", room: "Room 5" }, ok.implementation), { kind: "SUCCESS" });
  assert.equal(ok.calls[1].input, "/api/pairings");
  assert.equal(ok.calls[1].init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(ok.calls[1].init?.body)), { id: "p", room: "Room 5" });
  assert.equal(new Headers(ok.calls[1].init?.headers).get("x-numt-csrf"), "csrf");

  const conflict = recordingFetch([me(), Response.json({ error: "COURTROOM_IN_USE" }, { status: 409 })]);
  assert.deepEqual(await updateAdminPairingCourtroom({ id: "p", room: "Room 5" }, conflict.implementation), {
    kind: "INVALID",
    error: "COURTROOM_IN_USE",
  });

  const created = recordingFetch([me(), Response.json({ id: "new" })]);
  await createAdminPairing(
    { tournamentId: "t1", roundNumber: 2, prosecutionId: "a", defenseId: "b", room: "Room 7" },
    created.implementation
  );
  assert.deepEqual(JSON.parse(String(created.calls[1].init?.body)), {
    tournamentId: "t1",
    roundNumber: 2,
    prosecutionId: "a",
    defenseId: "b",
    room: "Room 7",
  });
});

test("Courtroom Schedule distinguishes a courtroom conflict from a stale pairing", async () => {
  const conflict = recordingFetch([me(), Response.json({ error: "COURTROOM_IN_USE" }, { status: 409 })]);
  assert.deepEqual(
    await updateAdminCourtroomSchedule({ id: "p", room: "Room 1", presidingJudgeName: "", scoringJudgeNames: "" }, conflict.implementation),
    { kind: "COURTROOM_IN_USE" }
  );
  const stale = recordingFetch([me(), Response.json({ error: "MUTATION_CONFLICT" }, { status: 409 })]);
  assert.deepEqual(
    await updateAdminCourtroomSchedule({ id: "p", room: "Room 1", presidingJudgeName: "", scoringJudgeNames: "" }, stale.implementation),
    { kind: "CONFLICT" }
  );
});

// ---------------------------------------------------------------------------
// PNG export
// ---------------------------------------------------------------------------

test("the Pairings PNG keeps its five columns and uses each saved courtroom", () =>
  fixture(async ({ patch, database }) => {
    assert.deepEqual(PAIRINGS_IMAGE_COLUMNS.map(({ label }) => label), ["Courtroom", "P", "D", "Presiding", "Scoring"]);
    assert.equal((await patch({ id: "p-r1-b", room: "  Room   102 " })).status, 200);
    const rows = await database.pairing.findMany({
      where: { tournamentId: "t1", roundNumber: 1 },
      orderBy: { id: "asc" },
    });
    const teams = new Map((await database.team.findMany()).map((team) => [team.id, team]));
    const pairings = rows.map(
      (row) =>
        ({
          id: row.id,
          roundNumber: row.roundNumber,
          prosecutionId: row.prosecutionId,
          defenseId: row.defenseId,
          room: row.room,
          presidingJudgeName: row.presidingJudgeName,
          scoringJudgeNames: row.scoringJudgeNames,
          prosecutionTeam: { id: row.prosecutionId, teamNumber: teams.get(row.prosecutionId)!.teamNumber, name: teams.get(row.prosecutionId)!.name },
          defenseTeam: { id: row.defenseId, teamNumber: teams.get(row.defenseId)!.teamNumber, name: teams.get(row.defenseId)!.name },
        }) satisfies AdminPairing
    );
    const image = pairingsRoundImageRows(pairings, [], 1);
    assert.deepEqual(image.map((row) => row[0]), [["Room 101"], ["Room 102"]]);
    assert.ok(image.every((row) => row.length === 5));

    assert.equal((await patch({ id: "p-r1-b", room: "" })).status, 200);
    const cleared = pairings.map((pairing) => (pairing.id === "p-r1-b" ? { ...pairing, room: null } : pairing));
    assert.deepEqual(pairingsRoundImageRows(cleared, [], 1).map((row) => row[0]), [["Room 101"], ["TBD"]]);
  }));

// ---------------------------------------------------------------------------
// Pairings page layout contract
// ---------------------------------------------------------------------------

test("each pairing is one row: Courtroom, P Team, D Team, Presiding, Scoring, Actions", () => {
  const page = readFileSync("app/pairings/page.tsx", "utf8");
  const headings = [...page.matchAll(/<span(?: className="text-right")?>(Courtroom|P Team|D Team|Presiding Judge|Scoring Judge|Actions)<\/span>/gu)].map(
    (match) => match[1]
  );
  assert.deepEqual(headings, ["Courtroom", "P Team", "D Team", "Presiding Judge", "Scoring Judge", "Actions"]);
  assert.match(page, /lg:grid-cols-\[minmax\(7rem,0\.7fr\)_minmax\(0,1fr\)_minmax\(0,1fr\)_minmax\(10\.5rem,1\.1fr\)_minmax\(10\.5rem,1\.1fr\)_3\.5rem\]/u);
  // The separate "Judge assignments" section is gone; the judges sit in the row's subgrid.
  assert.doesNotMatch(page, />\s*Judge assignments\s*</u);
  assert.match(page, /lg:col-span-2 lg:grid lg:grid-cols-subgrid/u);
  assert.match(page, /<CourtroomCell\s+pairing=\{pairing\}/u);
  assert.match(page, /updateAdminPairingCourtroom\(\{ id: pairing\.id, room: room \?\? "" \}\)/u);
  // The add form has a Courtroom field and sends it.
  assert.match(page, /Courtroom\s*<input/u);
  assert.match(page, /room: room \?\? "",\s*\}\);/u);
  // Judge assignment logic is reused unchanged through the shared component.
  assert.match(page, /<PairingJudgeAssignments/u);

  const assignments = readFileSync("components/pairing-judge-assignments.tsx", "utf8");
  assert.match(assignments, /lg:grid-cols-subgrid/u);
  assert.match(assignments, /judgeEligibleForPairingPosition\(judge, pairing, "PRESIDING"\)/u);
  assert.match(assignments, /assignAdminJudge\(\{/u);
  assert.match(assignments, /aria-label="Reactivate assignment"/u);
});
