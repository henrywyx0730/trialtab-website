import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { createAuthenticatedAuthorizationService } from "../lib/authorization/authorization-request";
import { createAuthorizationPolicyService } from "../lib/authorization/authorization-policy";
import {
  judgeAssignmentMutationMessage,
  judgeEligibleForPairingPosition,
} from "../lib/authorization/admin-judge-assignment-presentation";
import type { AdminJudge } from "../lib/authorization/admin-judges-client";
import type { AdminPairing } from "../lib/authorization/admin-pairings-client";
import {
  createPostgresqlDatabaseIdentityComment,
  POSTGRESQL_DATABASE_IDENTITY_QUERY,
} from "../lib/database/postgresql-database-identity";
import { createSessionCsrfToken, parseCsrfKeyring } from "../lib/identity/csrf";
import { parseSessionSecurityConfiguration } from "../lib/identity/session-cookie";
import { createSessionLifecycleService } from "../lib/identity/session-lifecycle";
import { createSessionRequestService } from "../lib/identity/session-request";
import {
  describeJudgeAvailability,
  judgeAvailabilityFromWire,
  judgeAvailabilityToWire,
  judgeAvailableFor,
  parseJudgeAvailability,
  serializeJudgeAvailability,
  type JudgeAvailability,
  type JudgeAvailabilityPosition,
} from "../lib/judges/judge-availability";
import {
  createJudgeAvailabilityApplyService,
  JudgeAvailabilityApplyError,
  parseJudgeAvailabilitySource,
} from "../lib/judges/judge-availability-apply";
import {
  parseJudgeAvailabilityCliArguments,
  runJudgeAvailabilityCli,
} from "../lib/judges/judge-availability-cli";
import {
  JUDGE_AVAILABILITY_PRIVILEGE_QUERY,
  resolveJudgeAvailabilityDatabaseConfiguration,
  verifyJudgeAvailabilityDatabase,
} from "../scripts/judge-availability-database";
import {
  OWNER_PRIVILEGE_QUERY,
  OwnerApplyError,
  parseOwnerApplyArguments,
  runOwnerApply,
  runtimeRolePrivilegeQuery,
  validateOwnerConnectionString,
  type OwnerApplyDependencies,
} from "../scripts/judge-availability-owner";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

// The confirmed numt-2026-fall availability, in the operator source format.
const CONFIRMED_SOURCE = JSON.stringify({
  version: 1,
  judges: [
    { name: "Micky Yang", rounds: [2, 4], positions: ["PRESIDING"] },
    { name: "Annora Sun", rounds: [3, 4] },
    { name: "Coco Zhu", rounds: [1, 2, 3] },
    { name: "Thea Zhou", rounds: [2, 3, 4] },
    { name: "Leah Zhuang", rounds: [1, 3] },
  ],
});

type Expectation = Readonly<Record<JudgeAvailabilityPosition, readonly number[]>>;

// Expected eligible rounds per position, rounds 1–4.
const EXPECTED: Readonly<Record<string, Expectation>> = {
  "Micky Yang": { PRESIDING: [2, 4], SCORING: [] },
  "Annora Sun": { PRESIDING: [3, 4], SCORING: [3, 4] },
  "Coco Zhu": { PRESIDING: [1, 2, 3], SCORING: [1, 2, 3] },
  "Thea Zhou": { PRESIDING: [2, 3, 4], SCORING: [2, 3, 4] },
  "Leah Zhuang": { PRESIDING: [1, 3], SCORING: [1, 3] },
  "Unrestricted Judge": { PRESIDING: [1, 2, 3, 4], SCORING: [1, 2, 3, 4] },
};
const NAMES_IN_SOURCE_ORDER = [
  "Micky Yang",
  "Annora Sun",
  "Coco Zhu",
  "Thea Zhou",
  "Leah Zhuang",
];
const ROUNDS = [1, 2, 3, 4];
const POSITIONS: readonly JudgeAvailabilityPosition[] = ["PRESIDING", "SCORING"];

function confirmedAvailabilityByName(): Map<string, JudgeAvailability> {
  const entries = parseJudgeAvailabilitySource(CONFIRMED_SOURCE);
  const map = new Map<string, JudgeAvailability>(
    entries.map((entry, index) => [NAMES_IN_SOURCE_ORDER[index], entry.availability])
  );
  map.set("Unrestricted Judge", parseJudgeAvailability(null));
  return map;
}

function preliminary(roundNumber: number) {
  return { roundNumber, isChampionship: false };
}

// ---------------------------------------------------------------------------
// Pure rule
// ---------------------------------------------------------------------------

test("confirmed availability: every Judge x round 1-4 x position matches the confirmed schedule", () => {
  const availability = confirmedAvailabilityByName();
  for (const [name, expected] of Object.entries(EXPECTED)) {
    for (const position of POSITIONS) {
      for (const round of ROUNDS) {
        assert.equal(
          judgeAvailableFor(availability.get(name)!, preliminary(round), position),
          expected[position].includes(round),
          `${name} round ${round} ${position}`
        );
      }
    }
  }
});

test("Micky Yang is Presiding-only: never a Scoring candidate in any round, championship included", () => {
  const micky = confirmedAvailabilityByName().get("Micky Yang")!;
  for (const round of [1, 2, 3, 4, 5]) {
    assert.equal(judgeAvailableFor(micky, preliminary(round), "SCORING"), false);
  }
  assert.equal(judgeAvailableFor(micky, { roundNumber: 5, isChampionship: true }, "SCORING"), false);
  assert.equal(judgeAvailableFor(micky, { roundNumber: 5, isChampionship: true }, "PRESIDING"), false);
  assert.equal(describeJudgeAvailability(micky), "Rounds 2, 4; Presiding only");
});

test("unrestricted: NULL, blank, and free-text preferences stay unrestricted", () => {
  for (const value of [null, undefined, "", "   ", "Prefers morning rounds", "[1,2]", "{\"note\":\"x\"}"]) {
    const availability = parseJudgeAvailability(value);
    assert.equal(availability.kind, "UNRESTRICTED", String(value));
    for (const round of [1, 2, 3, 4]) {
      for (const position of POSITIONS) {
        assert.equal(judgeAvailableFor(availability, preliminary(round), position), true);
      }
    }
    assert.equal(judgeAvailableFor(availability, { roundNumber: 5, isChampionship: true }, "SCORING"), true);
  }
});

test("corrupt availability documents fail closed", () => {
  for (const value of [
    '{"trialtabJudgeAvailability":2,"rounds":[1],"positions":["SCORING"],"championship":false}',
    '{"trialtabJudgeAvailability":1,"rounds":[],"positions":["SCORING"],"championship":false}',
    '{"trialtabJudgeAvailability":1,"rounds":[1,1],"positions":["SCORING"],"championship":false}',
    '{"trialtabJudgeAvailability":1,"rounds":[0],"positions":["SCORING"],"championship":false}',
    '{"trialtabJudgeAvailability":1,"rounds":[1],"positions":["CHIEF"],"championship":false}',
    '{"trialtabJudgeAvailability":1,"rounds":[1],"positions":["SCORING"]}',
    '{"trialtabJudgeAvailability":1,"rounds":[1],"positions":["SCORING"],"championship":false,"extra":1}',
  ]) {
    const availability = parseJudgeAvailability(value);
    assert.equal(availability.kind, "INVALID", value);
    assert.equal(judgeAvailableFor(availability, preliminary(1), "SCORING"), false);
    assert.equal(judgeAvailableFor(availability, preliminary(1), "PRESIDING"), false);
  }
  assert.equal(judgeAvailabilityFromWire({ kind: "SOMETHING" }).kind, "INVALID");
  assert.equal(judgeAvailabilityFromWire(null).kind, "INVALID");
});

test("restricted Judges are excluded from the championship unless explicitly allowed", () => {
  const coco = confirmedAvailabilityByName().get("Coco Zhu")!;
  assert.equal(judgeAvailableFor(coco, { roundNumber: 3, isChampionship: true }, "SCORING"), false);
  const finalist = parseJudgeAvailabilitySource(
    JSON.stringify({ version: 1, judges: [{ name: "X", rounds: [4], championship: true }] })
  )[0].availability;
  assert.equal(judgeAvailableFor(finalist, { roundNumber: 5, isChampionship: true }, "SCORING"), true);
});

test("serialization is canonical and round-trips through storage and the wire", () => {
  const entry = parseJudgeAvailabilitySource(
    JSON.stringify({ version: 1, judges: [{ name: "X", rounds: [4, 2], positions: ["SCORING", "PRESIDING"] }] })
  )[0].availability;
  assert.equal(entry.kind, "RESTRICTED");
  if (entry.kind !== "RESTRICTED") return;
  const stored = serializeJudgeAvailability(entry);
  assert.equal(
    stored,
    '{"trialtabJudgeAvailability":1,"rounds":[2,4],"positions":["PRESIDING","SCORING"],"championship":false}'
  );
  assert.deepEqual(parseJudgeAvailability(stored), entry);
  assert.deepEqual(judgeAvailabilityFromWire(judgeAvailabilityToWire(entry)), entry);
});

test("source file validation rejects malformed or duplicate entries", () => {
  const bad = [
    "not json",
    JSON.stringify({ version: 2, judges: [{ name: "X", rounds: [1] }] }),
    JSON.stringify({ version: 1, judges: [] }),
    JSON.stringify({ version: 1, judges: [{ name: "", rounds: [1] }] }),
    JSON.stringify({ version: 1, judges: [{ name: "X", rounds: [] }] }),
    JSON.stringify({ version: 1, judges: [{ name: "X", rounds: [1], positions: [] }] }),
    JSON.stringify({ version: 1, judges: [{ name: "X", rounds: [1], role: "ADMIN" }] }),
    JSON.stringify({ version: 1, judges: [{ name: "X", unrestricted: true, rounds: [1] }] }),
    JSON.stringify({ version: 1, judges: [{ name: "X", rounds: [1] }, { name: " x ", rounds: [2] }] }),
  ];
  for (const text of bad) {
    assert.throws(
      () => parseJudgeAvailabilitySource(text),
      (error: unknown) => error instanceof JudgeAvailabilityApplyError && error.code === "SOURCE_INVALID",
      text
    );
  }
});

// ---------------------------------------------------------------------------
// Pairings selector (presentation)
// ---------------------------------------------------------------------------

function adminJudge(id: string, availability: JudgeAvailability | undefined): AdminJudge {
  return {
    id,
    name: id,
    legacyContactEmail: null,
    identityContactEmail: null,
    verifiedAccountEmail: null,
    identityStatus: "CLAIMED",
    invitationStatus: "CLAIMED",
    accessStatus: "ACTIVE",
    ...(availability ? { availability } : {}),
    assignments: [],
  };
}

function adminPairing(roundNumber: number): AdminPairing {
  const team = { id: "t", teamNumber: "1", name: null };
  return {
    id: `pairing-r${roundNumber}`,
    roundNumber,
    prosecutionId: "t1",
    defenseId: "t2",
    room: "A",
    presidingJudgeName: null,
    scoringJudgeNames: null,
    prosecutionTeam: team,
    defenseTeam: team,
  };
}

test("Pairings selector lists each Judge only for available rounds and positions", () => {
  const availability = confirmedAvailabilityByName();
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const judge = adminJudge(name, availability.get(name));
    for (const round of ROUNDS) {
      for (const position of POSITIONS) {
        assert.equal(
          judgeEligibleForPairingPosition(judge, adminPairing(round), position),
          expected[position].includes(round),
          `${name} round ${round} ${position}`
        );
      }
    }
  }
  // A listing without availability data (older payload) is unrestricted.
  const legacy = adminJudge("legacy", undefined);
  assert.equal(judgeEligibleForPairingPosition(legacy, adminPairing(1), "SCORING"), true);
  // Existing eligibility rules still apply on top of availability.
  const revoked = { ...adminJudge("Annora Sun", availability.get("Annora Sun")), accessStatus: "REVOKED" as const };
  assert.equal(judgeEligibleForPairingPosition(revoked, adminPairing(3), "SCORING"), false);
});

test("JUDGE_UNAVAILABLE has a plain operator message", () => {
  assert.match(
    judgeAssignmentMutationMessage({ kind: "INVALID", error: "JUDGE_UNAVAILABLE" }, "ASSIGN"),
    /not available for this round or position/
  );
});

// ---------------------------------------------------------------------------
// Server enforcement through /api/judge-assignments handlers
// ---------------------------------------------------------------------------

const origin = "https://numt.example";
const now = new Date("2030-01-02T03:04:05.000Z");
const configuration = parseSessionSecurityConfiguration({ applicationOrigin: origin, environment: "test" });
const csrfKeyring = parseCsrfKeyring({
  activeKeyVersion: "test",
  encodedKeys: `test:${Buffer.alloc(32, 91).toString("base64")}`,
});

const JUDGES = Object.keys(EXPECTED).map((name, index) => ({
  id: `judge-${index}`,
  userId: `judge-user-${index}`,
  name,
}));

async function makeFixture(options: Readonly<{ storeAvailability: boolean }>) {
  const temporary = createDisposableTestDatabase("numt-judge-availability-");
  deployCommittedMigrations(process.cwd(), temporary);
  const { PrismaClient } = await import("../app/generated/prisma/client");
  const database = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }) });

  await database.tournament.create({
    data: { id: "numt-2026-fall", name: "NUMT Fall", rounds: 4, format: "4v4" },
  });
  await database.user.createMany({
    data: [{ id: "admin" }, ...JUDGES.map(({ userId }) => ({ id: userId }))],
  });
  await database.tournamentMembership.createMany({
    data: [
      { id: "membership-admin", userId: "admin", tournamentId: "numt-2026-fall", role: "ADMIN" },
      ...JUDGES.map(({ userId }) => ({
        id: `membership-${userId}`,
        userId,
        tournamentId: "numt-2026-fall",
        role: "JUDGE" as const,
      })),
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      { id: "team-1", tournamentId: "numt-2026-fall", teamNumber: "101" },
      { id: "team-2", tournamentId: "numt-2026-fall", teamNumber: "102" },
    ],
  });
  await database.pairing.createMany({
    data: ROUNDS.map((round) => ({
      id: `pairing-r${round}`,
      tournamentId: "numt-2026-fall",
      roundNumber: round,
      prosecutionId: "team-1",
      defenseId: "team-2",
      room: `Room ${round}`,
    })),
  });
  const availability = confirmedAvailabilityByName();
  await database.judge.createMany({
    data: JUDGES.map(({ id, name }) => {
      const value = availability.get(name)!;
      return {
        id,
        tournamentId: "numt-2026-fall",
        name,
        accessCode: `legacy-${id}`,
        preferences:
          options.storeAvailability && value.kind === "RESTRICTED"
            ? serializeJudgeAvailability(value)
            : null,
      };
    }),
  });
  await database.tournamentIdentity.createMany({
    data: JUDGES.map(({ id, userId }) => ({
      id: `identity-${id}`,
      tournamentId: "numt-2026-fall",
      type: "JUDGE" as const,
      judgeId: id,
      claimedByUserId: userId,
      claimedAt: now,
    })),
  });

  const sessions = createSessionLifecycleService({ database });
  const adminSession = await sessions.createForUser({ userId: "admin", now });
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
  const { createJudgeAssignmentManagementHandlers } = await import(
    "../lib/authorization/judge-assignment-management"
  );
  const handlers = createJudgeAssignmentManagementHandlers({
    database,
    authenticateRead: authorization.authenticateRead,
    authenticateMutation: authorization.authenticateMutation,
    now: () => now,
  });

  function mutation(method: "POST" | "PATCH", body: unknown) {
    const headers = new Headers({
      cookie: `${configuration.cookieName}=${adminSession.token}`,
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "x-numt-csrf": createSessionCsrfToken(adminSession.session.id, csrfKeyring),
    });
    return new Request(`${origin}/api/judge-assignments`, { method, headers, body: JSON.stringify(body) });
  }

  return { database, handlers, mutation, temporary };
}

async function withFixture(
  options: Readonly<{ storeAvailability: boolean }>,
  run: (context: Awaited<ReturnType<typeof makeFixture>>) => Promise<void>
) {
  const context = await makeFixture(options);
  try {
    await run(context);
  } finally {
    await context.database.$disconnect();
    context.temporary.cleanup();
  }
}

test("server enforces availability for all five Judges and an unrestricted Judge across rounds 1-4 and both positions", () =>
  withFixture({ storeAvailability: true }, async ({ database, handlers, mutation }) => {
    for (const judge of JUDGES) {
      for (const round of ROUNDS) {
        for (const position of POSITIONS) {
          const response = await handlers.createAssignment(
            mutation("POST", { judgeId: judge.id, pairingId: `pairing-r${round}`, position })
          );
          const expected = EXPECTED[judge.name][position].includes(round);
          const label = `${judge.name} round ${round} ${position}`;
          if (expected) {
            assert.equal(response.status, 201, label);
            const created = (await response.json()) as { id: string };
            await database.judgeAssignment.delete({ where: { id: created.id } });
          } else {
            assert.equal(response.status, 409, label);
            assert.deepEqual(await response.json(), { error: "JUDGE_UNAVAILABLE" }, label);
          }
        }
      }
    }
    assert.equal(await database.judgeAssignment.count(), 0);
  }));

test("without stored availability every Judge is unrestricted (no hardcoded names)", () =>
  withFixture({ storeAvailability: false }, async ({ database, handlers, mutation }) => {
    const micky = JUDGES.find(({ name }) => name === "Micky Yang")!;
    const response = await handlers.createAssignment(
      mutation("POST", { judgeId: micky.id, pairingId: "pairing-r1", position: "SCORING" })
    );
    assert.equal(response.status, 201);
    assert.equal(await database.judgeAssignment.count(), 1);
  }));

test("existing duplicate and same-round protections still apply to available Judges", () =>
  withFixture({ storeAvailability: true }, async ({ handlers, mutation }) => {
    const thea = JUDGES.find(({ name }) => name === "Thea Zhou")!;
    const annora = JUDGES.find(({ name }) => name === "Annora Sun")!;
    const first = await handlers.createAssignment(
      mutation("POST", { judgeId: thea.id, pairingId: "pairing-r3", position: "SCORING" })
    );
    assert.equal(first.status, 201);
    // Same Judge, same Pairing, other position.
    const samePairing = await handlers.createAssignment(
      mutation("POST", { judgeId: thea.id, pairingId: "pairing-r3", position: "PRESIDING" })
    );
    assert.deepEqual(await samePairing.json(), { error: "ASSIGNMENT_CONFLICT" });
    // Occupied position on the Pairing.
    const occupied = await handlers.createAssignment(
      mutation("POST", { judgeId: annora.id, pairingId: "pairing-r3", position: "SCORING" })
    );
    assert.deepEqual(await occupied.json(), { error: "ASSIGNMENT_CONFLICT" });
    // Invalid position is still a 400.
    const invalid = await handlers.createAssignment(
      mutation("POST", { judgeId: annora.id, pairingId: "pairing-r3", position: "CHIEF" })
    );
    assert.equal(invalid.status, 400);
  }));

test("reactivation re-checks availability and position", () =>
  withFixture({ storeAvailability: true }, async ({ database, handlers, mutation }) => {
    const micky = JUDGES.find(({ name }) => name === "Micky Yang")!;
    await database.judgeAssignment.createMany({
      data: [
        { id: "revoked-scoring", judgeId: micky.id, pairingId: "pairing-r2", position: "SCORING", status: "membership_revoked" },
        { id: "revoked-presiding", judgeId: micky.id, pairingId: "pairing-r4", position: "PRESIDING", status: "membership_revoked" },
      ],
    });
    const scoring = await handlers.reactivateAssignment(mutation("PATCH", { assignmentId: "revoked-scoring" }));
    assert.equal(scoring.status, 409);
    assert.deepEqual(await scoring.json(), { error: "JUDGE_UNAVAILABLE" });
    assert.equal(
      (await database.judgeAssignment.findUniqueOrThrow({ where: { id: "revoked-scoring" } })).status,
      "membership_revoked"
    );
    const presiding = await handlers.reactivateAssignment(mutation("PATCH", { assignmentId: "revoked-presiding" }));
    assert.equal(presiding.status, 200);
  }));

// ---------------------------------------------------------------------------
// Operator apply tool (idempotent, compare-and-set, Judge.preferences only)
// ---------------------------------------------------------------------------

test("apply tool: plan, apply, and re-run are idempotent and touch only Judge.preferences", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    const service = createJudgeAvailabilityApplyService({ database, backend: "sqlite" });
    const entries = parseJudgeAvailabilitySource(CONFIRMED_SOURCE);
    const before = await database.judge.findMany({ orderBy: { id: "asc" } });
    const identitiesBefore = await database.tournamentIdentity.findMany({ orderBy: { id: "asc" } });

    const plan = await service.plan("numt-2026-fall", entries);
    assert.equal(plan.conflicts, 0);
    assert.equal(plan.writes, 5);
    assert.deepEqual(plan.entries.map(({ status }) => status), ["SET", "SET", "SET", "SET", "SET"]);
    // Plan is a dry run.
    assert.deepEqual(await database.judge.findMany({ orderBy: { id: "asc" } }), before);

    const applied = await service.apply("numt-2026-fall", entries, plan.digest, {
      allowAssignmentsOutsideAvailability: false,
    });
    assert.equal(applied.writes, 5);

    const after = await database.judge.findMany({ orderBy: { id: "asc" } });
    for (const judge of after) {
      const original = before.find(({ id }) => id === judge.id)!;
      assert.deepEqual({ ...judge, preferences: original.preferences }, original, "only preferences changed");
      const expected = EXPECTED[judge.name];
      const availability = parseJudgeAvailability(judge.preferences);
      for (const round of ROUNDS) {
        for (const position of POSITIONS) {
          assert.equal(
            judgeAvailableFor(availability, preliminary(round), position),
            expected[position].includes(round),
            `${judge.name} round ${round} ${position}`
          );
        }
      }
    }
    assert.equal(after.find(({ name }) => name === "Unrestricted Judge")!.preferences, null);
    assert.deepEqual(await database.tournamentIdentity.findMany({ orderBy: { id: "asc" } }), identitiesBefore);

    // Re-run: nothing to change.
    const again = await service.plan("numt-2026-fall", entries);
    assert.equal(again.writes, 0);
    assert.deepEqual(again.entries.map(({ status }) => status), Array(5).fill("UNCHANGED"));
    const reapplied = await service.apply("numt-2026-fall", entries, again.digest, {
      allowAssignmentsOutsideAvailability: false,
    });
    assert.equal(reapplied.writes, 0);
    assert.deepEqual(await database.judge.findMany({ orderBy: { id: "asc" } }), after);

    // A stale digest is refused.
    await assert.rejects(
      service.apply("numt-2026-fall", entries, plan.digest, { allowAssignmentsOutsideAvailability: false }),
      (error: unknown) => error instanceof JudgeAvailabilityApplyError && error.code === "PLAN_CHANGED"
    );

    // Clearing a restriction later needs no code change.
    const clear = parseJudgeAvailabilitySource(
      JSON.stringify({ version: 1, judges: [{ name: "Leah Zhuang", unrestricted: true }] })
    );
    const clearPlan = await service.plan("numt-2026-fall", clear);
    assert.equal(clearPlan.entries[0].status, "CLEAR");
    await service.apply("numt-2026-fall", clear, clearPlan.digest, { allowAssignmentsOutsideAvailability: false });
    assert.equal(
      (await database.judge.findFirstOrThrow({ where: { name: "Leah Zhuang" } })).preferences,
      null
    );
  }));

test("apply tool refuses unknown, ambiguous, out-of-range, and free-text-occupied targets", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    const service = createJudgeAvailabilityApplyService({ database, backend: "sqlite" });
    await database.judge.update({ where: { id: "judge-5" }, data: { preferences: "Prefers mornings" } });
    await database.judge.create({
      data: { id: "judge-dup", tournamentId: "numt-2026-fall", name: "coco  ZHU", accessCode: "x" },
    });
    const entries = parseJudgeAvailabilitySource(
      JSON.stringify({
        version: 1,
        judges: [
          { name: "Nobody Here", rounds: [1] },
          { name: "Coco Zhu", rounds: [1] },
          { name: "Thea Zhou", rounds: [5] },
          { name: "Unrestricted Judge", rounds: [1] },
        ],
      })
    );
    const plan = await service.plan("numt-2026-fall", entries);
    assert.deepEqual(plan.entries.map(({ status }) => status), [
      "JUDGE_NOT_FOUND",
      "JUDGE_AMBIGUOUS",
      "ROUND_OUT_OF_RANGE",
      "PREFERENCES_OCCUPIED",
    ]);
    await assert.rejects(
      service.apply("numt-2026-fall", entries, plan.digest, { allowAssignmentsOutsideAvailability: false }),
      (error: unknown) => error instanceof JudgeAvailabilityApplyError && error.code === "PLAN_CONFLICTS"
    );
    assert.equal(
      (await database.judge.findUniqueOrThrow({ where: { id: "judge-5" } })).preferences,
      "Prefers mornings"
    );
    await assert.rejects(
      service.plan("missing-tournament", entries),
      (error: unknown) => error instanceof JudgeAvailabilityApplyError && error.code === "TOURNAMENT_NOT_FOUND"
    );
  }));

test("apply tool reports existing assignments outside availability and never modifies them", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    const service = createJudgeAvailabilityApplyService({ database, backend: "sqlite" });
    await database.judgeAssignment.create({
      data: { id: "existing", judgeId: "judge-0", pairingId: "pairing-r2", position: "SCORING" },
    });
    const entries = parseJudgeAvailabilitySource(CONFIRMED_SOURCE);
    const plan = await service.plan("numt-2026-fall", entries);
    assert.equal(plan.assignmentsOutsideAvailability, 1);
    assert.deepEqual(plan.entries[0].assignmentsOutsideAvailability.map(({ assignmentId }) => assignmentId), ["existing"]);
    await assert.rejects(
      service.apply("numt-2026-fall", entries, plan.digest, { allowAssignmentsOutsideAvailability: false }),
      (error: unknown) =>
        error instanceof JudgeAvailabilityApplyError &&
        error.code === "EXISTING_ASSIGNMENTS_OUTSIDE_AVAILABILITY"
    );
    assert.equal((await database.judge.findUniqueOrThrow({ where: { id: "judge-0" } })).preferences, null);
    await service.apply("numt-2026-fall", entries, plan.digest, { allowAssignmentsOutsideAvailability: true });
    const existing = await database.judgeAssignment.findUniqueOrThrow({ where: { id: "existing" } });
    assert.equal(existing.status, "assigned");
    assert.equal(existing.position, "SCORING");
  }));

test("CLI output identifies entries by position only and defaults to a dry run", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    const lines: string[] = [];
    const completed = await runJudgeAvailabilityCli({
      args: parseJudgeAvailabilityCliArguments([
        "--environment", "official", "--tournament-id", "numt-2026-fall", "--source", "x.json",
      ]),
      service: createJudgeAvailabilityApplyService({ database, backend: "sqlite" }),
      sourceText: CONFIRMED_SOURCE,
      writeOutput: (line) => lines.push(line),
    });
    assert.equal(completed, true);
    const output = lines.join("\n");
    assert.match(output, /Mode: plan \(dry run, no writes\)/);
    assert.match(output, /entry 1: SET -> Rounds 2, 4; Presiding only/);
    assert.match(output, /Result: PLAN_READY/);
    for (const name of NAMES_IN_SOURCE_ORDER) assert.doesNotMatch(output, new RegExp(name));
    assert.equal(await database.judge.count({ where: { preferences: { not: null } } }), 0);
  }));

test("CLI arguments and target guard are strict", () => {
  const base = ["--environment", "official", "--tournament-id", "numt-2026-fall", "--source", "a.json"];
  assert.equal(parseJudgeAvailabilityCliArguments(base).mode, "plan");
  assert.throws(() => parseJudgeAvailabilityCliArguments(["apply", ...base]));
  assert.throws(() => parseJudgeAvailabilityCliArguments(["apply", ...base, "--confirm-plan", "abc"]));
  assert.throws(() => parseJudgeAvailabilityCliArguments([...base, "--confirm-plan", "a".repeat(64)]));
  assert.throws(() => parseJudgeAvailabilityCliArguments([...base, "--allow-existing-assignments-outside-availability"]));
  assert.throws(() => parseJudgeAvailabilityCliArguments(["--environment", "staging", "--tournament-id", "x", "--source", "a"]));
  assert.equal(
    parseJudgeAvailabilityCliArguments(["apply", ...base, "--confirm-plan", "a".repeat(64)]).confirmPlan,
    "a".repeat(64)
  );
  // An import confirmation alone never authorizes an availability write.
  assert.throws(() =>
    resolveJudgeAvailabilityDatabaseConfiguration(
      { TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM: "anything" },
      { environment: "official", tournamentId: "numt-2026-fall" }
    )
  );
});

// ---------------------------------------------------------------------------
// Read-only plan vs. write privilege split (runtime role)
// ---------------------------------------------------------------------------

const OFFICIAL_HOST = "ep-fixture-official-a1b2c3d4.c-14.us-east-1.aws.neon.tech";
const OFFICIAL_BRANCH = "br-fixture-official-a1b2c3d4";
const RUNTIME_ROLE = "trialtab_official_runtime_01";
const OWNER_URL = `postgresql://neondb_owner:owner-secret-value@${OFFICIAL_HOST}/neondb?sslmode=require`;

function officialEnvironment(overrides: Record<string, string | undefined> = {}) {
  const pooled = OFFICIAL_HOST.replace(/^([^.]+)\./u, "$1-pooler.");
  return {
    DATABASE_URL: "",
    TRIALTAB_APPLICATION_MODE: "official",
    TRIALTAB_DATA_PARTITION: "official",
    NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE: "official",
    NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN: "https://trialtab.org",
    NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN: "https://beta.trialtab.org",
    NUMT_PUBLIC_APP_ORIGIN: "https://trialtab.org",
    TRIALTAB_DATABASE_BACKEND: "postgresql",
    TRIALTAB_POSTGRES_DATABASE_URL: `postgresql://${RUNTIME_ROLE}:not-a-real-secret@${pooled}/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_DIRECT_URL: `postgresql://${RUNTIME_ROLE}:not-a-real-secret@${OFFICIAL_HOST}/neondb?sslmode=require`,
    TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT: "production",
    TRIALTAB_POSTGRES_EXPECTED_DATABASE: "neondb",
    TRIALTAB_POSTGRES_EXPECTED_HOST: OFFICIAL_HOST,
    TRIALTAB_POSTGRES_EXPECTED_ROLE: RUNTIME_ROLE,
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID: OFFICIAL_BRANCH,
    TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION: "official",
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM: `production:neondb@${OFFICIAL_HOST}`,
    TRIALTAB_JUDGE_AVAILABILITY_TARGET_CONFIRM: `production:official:${OFFICIAL_BRANCH}:neondb@${OFFICIAL_HOST}:numt-2026-fall`,
    ...overrides,
  };
}

function identityRow(role: string, branchId = OFFICIAL_BRANCH) {
  return {
    database_name: "neondb",
    role_name: role,
    identity_marker: createPostgresqlDatabaseIdentityComment({
      databaseName: "neondb",
      branchId,
      dataPartition: "official",
    }),
  };
}

test("plan needs only SELECT; a runtime-role apply additionally needs UPDATE on Judge.preferences", async () => {
  const configuration = resolveJudgeAvailabilityDatabaseConfiguration(officialEnvironment(), {
    environment: "official",
    tournamentId: "numt-2026-fall",
  });
  // Official today: SELECT everywhere, no UPDATE on Judge.preferences.
  const selectOnly = {
    async $queryRawUnsafe<T>(query: string): Promise<T> {
      if (query === POSTGRESQL_DATABASE_IDENTITY_QUERY) return [identityRow(RUNTIME_ROLE)] as T;
      assert.equal(query, JUDGE_AVAILABILITY_PRIVILEGE_QUERY);
      return [{
        Tournament_SELECT: true,
        Judge_SELECT: true,
        TournamentIdentity_SELECT: true,
        JudgeAssignment_SELECT: true,
        Pairing_SELECT: true,
        Judge_preferences_UPDATE: false,
      }] as T;
    },
  };
  await verifyJudgeAvailabilityDatabase(selectOnly, configuration, "read");
  await assert.rejects(verifyJudgeAvailabilityDatabase(selectOnly, configuration, "write"));
});

// ---------------------------------------------------------------------------
// One-time owner apply (owner connection from hidden TTY input only)
// ---------------------------------------------------------------------------

test("owner connection string must target exactly the guarded direct host and database, never the runtime role", () => {
  const configuration = { host: OFFICIAL_HOST, databaseName: "neondb", role: RUNTIME_ROLE };
  assert.deepEqual(validateOwnerConnectionString(OWNER_URL, configuration), { ownerRole: "neondb_owner" });
  assert.deepEqual(
    validateOwnerConnectionString(`${OWNER_URL}&channel_binding=require`, configuration),
    { ownerRole: "neondb_owner" }
  );
  const pooled = OFFICIAL_HOST.replace(/^([^.]+)\./u, "$1-pooler.");
  for (const bad of [
    "not a url",
    OWNER_URL.replace("sslmode=require", "sslmode=disable"),
    OWNER_URL.replace("?sslmode=require", ""),
    OWNER_URL.replace(OFFICIAL_HOST, pooled),
    OWNER_URL.replace(OFFICIAL_HOST, "ep-other-host.c-14.us-east-1.aws.neon.tech"),
    OWNER_URL.replace("/neondb?", "/otherdb?"),
    OWNER_URL.replace("neondb_owner", RUNTIME_ROLE),
    OWNER_URL.replace(":owner-secret-value", ""),
    `${OWNER_URL}&options=-c%20role%3Dother`,
    OWNER_URL.replace("postgresql:", "http:"),
  ]) {
    assert.throws(
      () => validateOwnerConnectionString(bad, configuration),
      (error: unknown) => error instanceof OwnerApplyError && error.code === "OWNER_CONNECTION_INVALID",
      bad
    );
  }
});

test("owner apply arguments are strict", () => {
  const base = [
    "--environment", "official", "--tournament-id", "numt-2026-fall", "--source", "a.json",
    "--confirm-plan", "a".repeat(64), "--expect-writes", "5",
  ];
  assert.equal(parseOwnerApplyArguments(base).expectWrites, 5);
  for (const bad of [
    base.slice(0, -2),
    base.slice(0, 6).concat(["--expect-writes", "5"]),
    [...base.slice(0, -1), "-1"],
    [...base.slice(0, 7), "abc", ...base.slice(8)],
    [...base, "--owner-url", "x"],
  ]) {
    assert.throws(() => parseOwnerApplyArguments(bad));
  }
});

type OwnerFake = Readonly<{
  identity?: ReturnType<typeof identityRow>;
  ownerCanUpdate?: boolean;
}>;

function ownerDatabase(database: PrismaClientLike, fake: OwnerFake, calls: string[]) {
  return {
    $transaction: database.$transaction.bind(database),
    async $queryRawUnsafe<T>(query: string): Promise<T> {
      calls.push(query);
      if (query === POSTGRESQL_DATABASE_IDENTITY_QUERY) return [fake.identity ?? identityRow("neondb_owner")] as T;
      if (query === OWNER_PRIVILEGE_QUERY) {
        return [{ preferences_update: fake.ownerCanUpdate ?? true, judge_select: true }] as T;
      }
      if (query === runtimeRolePrivilegeQuery(RUNTIME_ROLE)) {
        return [{ table_update: false, preferences_update: false, table_select: true }] as T;
      }
      throw new Error("unexpected query");
    },
    async $disconnect() {},
  } as unknown as Awaited<ReturnType<OwnerApplyDependencies["connect"]>>;
}

type PrismaClientLike = Awaited<ReturnType<typeof makeFixture>>["database"];

async function ownerRun(
  database: PrismaClientLike,
  options: Readonly<{
    digest: string;
    expectWrites: number;
    typed?: string;
    fake?: OwnerFake;
    ownerUrl?: string;
  }>
) {
  const lines: string[] = [];
  const calls: string[] = [];
  let connected = false;
  const run = runOwnerApply({
    argv: [
      "--environment", "official", "--tournament-id", "numt-2026-fall", "--source", "source.json",
      "--confirm-plan", options.digest, "--expect-writes", String(options.expectWrites),
    ],
    environment: officialEnvironment(),
    readSourceFile: async () => CONFIRMED_SOURCE,
    readOwnerConnectionString: async () => options.ownerUrl ?? OWNER_URL,
    confirm: async () => options.typed ?? `APPLY numt-2026-fall ${options.expectWrites}`,
    connect: async () => {
      connected = true;
      return ownerDatabase(database, options.fake ?? {}, calls);
    },
    log: (line) => lines.push(line),
  });
  return { run, lines, calls, connected: () => connected };
}

test("owner apply writes exactly the five confirmed Judges, is idempotent, and never logs the owner secret", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    const runtime = createJudgeAvailabilityApplyService({ database, backend: "sqlite" });
    const entries = parseJudgeAvailabilitySource(CONFIRMED_SOURCE);
    const plan = await runtime.plan("numt-2026-fall", entries);
    assert.equal(plan.writes, 5);

    const first = await ownerRun(database, { digest: plan.digest, expectWrites: 5 });
    const applied = await first.run;
    assert.equal(applied.writes, 5);
    const output = first.lines.join("\n");
    assert.match(output, /Result: APPLIED \(5 Judge records updated\)/);
    assert.match(output, /Runtime role Judge\.preferences UPDATE: no \(unchanged\)/);
    assert.doesNotMatch(output, /owner-secret-value|postgresql:\/\//);
    for (const name of NAMES_IN_SOURCE_ORDER) assert.doesNotMatch(output, new RegExp(name));
    // Runtime privileges were read before and after the apply.
    assert.equal(first.calls.filter((query) => query === runtimeRolePrivilegeQuery(RUNTIME_ROLE)).length, 2);

    const judges = await database.judge.findMany();
    for (const judge of judges) {
      const availability = parseJudgeAvailability(judge.preferences);
      for (const round of ROUNDS) {
        for (const position of POSITIONS) {
          assert.equal(
            judgeAvailableFor(availability, preliminary(round), position),
            EXPECTED[judge.name][position].includes(round),
            `${judge.name} round ${round} ${position}`
          );
        }
      }
    }

    // Idempotent re-run: the fresh plan has zero writes.
    const again = await runtime.plan("numt-2026-fall", entries);
    assert.equal(again.writes, 0);
    const second = await ownerRun(database, { digest: again.digest, expectWrites: 0 });
    assert.equal((await second.run).writes, 0);
    assert.match(second.lines.join("\n"), /Result: ALREADY_APPLIED/);
    // The original digest is now stale.
    const stale = await ownerRun(database, { digest: plan.digest, expectWrites: 5 });
    await assert.rejects(
      stale.run,
      (error: unknown) => error instanceof JudgeAvailabilityApplyError && error.code === "PLAN_CHANGED"
    );
  }));

test("owner apply stops before connecting on a wrong confirmation or a wrong owner target", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    const plan = await createJudgeAvailabilityApplyService({ database, backend: "sqlite" }).plan(
      "numt-2026-fall",
      parseJudgeAvailabilitySource(CONFIRMED_SOURCE)
    );
    const wrongPhrase = await ownerRun(database, { digest: plan.digest, expectWrites: 5, typed: "yes" });
    await assert.rejects(
      wrongPhrase.run,
      (error: unknown) => error instanceof OwnerApplyError && error.code === "CONFIRMATION_REJECTED"
    );
    assert.equal(wrongPhrase.connected(), false);
    const wrongHost = await ownerRun(database, {
      digest: plan.digest,
      expectWrites: 5,
      ownerUrl: OWNER_URL.replace(OFFICIAL_HOST, "ep-beta-host.c-14.us-east-1.aws.neon.tech"),
    });
    await assert.rejects(
      wrongHost.run,
      (error: unknown) => error instanceof OwnerApplyError && error.code === "OWNER_CONNECTION_INVALID"
    );
    assert.equal(wrongHost.connected(), false);
    assert.equal(await database.judge.count({ where: { preferences: { not: null } } }), 0);
  }));

test("owner apply writes nothing on identity mismatch, missing owner privilege, or unexpected write count", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    const plan = await createJudgeAvailabilityApplyService({ database, backend: "sqlite" }).plan(
      "numt-2026-fall",
      parseJudgeAvailabilitySource(CONFIRMED_SOURCE)
    );
    const cases: Array<[Parameters<typeof ownerRun>[1], string]> = [
      [{ digest: plan.digest, expectWrites: 5, fake: { identity: identityRow("neondb_owner", "br-other-branch-a1b2c3d4") } }, "OWNER_IDENTITY_MISMATCH"],
      [{ digest: plan.digest, expectWrites: 5, fake: { identity: identityRow("someone_else") } }, "OWNER_IDENTITY_MISMATCH"],
      [{ digest: plan.digest, expectWrites: 5, fake: { ownerCanUpdate: false } }, "OWNER_PRIVILEGE_MISSING"],
      [{ digest: plan.digest, expectWrites: 4 }, "UNEXPECTED_WRITE_COUNT"],
    ];
    for (const [options, code] of cases) {
      const attempt = await ownerRun(database, options);
      await assert.rejects(
        attempt.run,
        (error: unknown) =>
          (error instanceof OwnerApplyError || error instanceof JudgeAvailabilityApplyError) &&
          error.code === code,
        code
      );
      assert.equal(await database.judge.count({ where: { preferences: { not: null } } }), 0, code);
    }
  }));

test("apply rolls back if anything other than the planned Judges' preferences changes", () =>
  withFixture({ storeAvailability: false }, async ({ database }) => {
    // Simulate an unexpected side effect on another column during the write.
    await database.$executeRawUnsafe(
      `CREATE TRIGGER tamper_judge AFTER UPDATE OF preferences ON "Judge"
       BEGIN UPDATE "Judge" SET notes = 'tampered' WHERE id = NEW.id; END;`
    );
    const service = createJudgeAvailabilityApplyService({ database, backend: "sqlite" });
    const entries = parseJudgeAvailabilitySource(CONFIRMED_SOURCE);
    const plan = await service.plan("numt-2026-fall", entries);
    await assert.rejects(
      service.apply("numt-2026-fall", entries, plan.digest, { allowAssignmentsOutsideAvailability: false, expectWrites: 5 }),
      (error: unknown) => error instanceof JudgeAvailabilityApplyError && error.code === "WRITE_CONFLICT"
    );
    assert.equal(await database.judge.count({ where: { preferences: { not: null } } }), 0);
    assert.equal(await database.judge.count({ where: { notes: "tampered" } }), 0);
  }));
