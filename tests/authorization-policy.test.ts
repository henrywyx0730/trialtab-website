import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import {
  AuthorizationError,
  type AuthorizationResource,
} from "../lib/authorization/authorization";
import {
  createAuthorizationPolicyService,
  type AuthorizationDatabase,
} from "../lib/authorization/authorization-policy";
import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

async function makeFixture() {
  const temporary = createDisposableTestDatabase("numt-authorization-policy-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  await database.tournament.createMany({
    data: [
      { id: "tournament-a", name: "Tournament A", rounds: 4, format: "4v4" },
      { id: "tournament-b", name: "Tournament B", rounds: 4, format: "4v4" },
    ],
  });
  await database.user.createMany({
    data: [
      { id: "admin-a" },
      { id: "admin-b" },
      { id: "judge-a" },
      { id: "participant-a" },
      { id: "no-membership" },
    ],
  });
  await database.tournamentMembership.createMany({
    data: [
      {
        id: "membership-admin-a",
        userId: "admin-a",
        tournamentId: "tournament-a",
        role: "ADMIN",
      },
      {
        id: "membership-admin-b",
        userId: "admin-b",
        tournamentId: "tournament-b",
        role: "ADMIN",
      },
      {
        id: "membership-judge-a",
        userId: "judge-a",
        tournamentId: "tournament-a",
        role: "JUDGE",
      },
      {
        id: "membership-participant-a",
        userId: "participant-a",
        tournamentId: "tournament-a",
        role: "PARTICIPANT",
      },
    ],
  });
  await backfillFixtureRoleGrants(database);
  await database.team.createMany({
    data: [
      {
        id: "team-a",
        tournamentId: "tournament-a",
        teamNumber: "101",
        name: "Team A",
      },
      {
        id: "team-b",
        tournamentId: "tournament-b",
        teamNumber: "201",
        name: "Team B",
      },
    ],
  });
  await database.teamMember.createMany({
    data: [
      { id: "member-a", teamId: "team-a", name: "Member A" },
      { id: "member-b", teamId: "team-b", name: "Member B" },
    ],
  });
  await database.tournamentIdentity.create({
    data: {
      id: "participant-identity-a",
      tournamentId: "tournament-a",
      type: "PARTICIPANT",
      claimedByUserId: "participant-a",
      teamMemberId: "member-a",
      claimedAt: new Date("2030-01-02T03:04:05.000Z"),
    },
  });
  await database.pairing.createMany({
    data: [
      {
        id: "pairing-a",
        tournamentId: "tournament-a",
        roundNumber: 1,
        prosecutionId: "team-a",
        defenseId: "team-a",
        presidingJudgeName: "Judge A",
      },
      {
        id: "pairing-a-unassigned",
        tournamentId: "tournament-a",
        roundNumber: 2,
        prosecutionId: "team-a",
        defenseId: "team-a",
        presidingJudgeName: "Judge A",
      },
      {
        id: "pairing-b",
        tournamentId: "tournament-b",
        roundNumber: 1,
        prosecutionId: "team-b",
        defenseId: "team-b",
      },
    ],
  });
  await database.ballot.createMany({
    data: [
      { id: "ballot-a", pairingId: "pairing-a", judgeName: "Display A" },
      { id: "ballot-b", pairingId: "pairing-b", judgeName: "Display B" },
    ],
  });
  await database.judge.createMany({
    data: [
      {
        id: "judge-record-a",
        tournamentId: "tournament-a",
        name: "Judge A",
        accessCode: "legacy-a",
      },
      {
        id: "judge-record-b",
        tournamentId: "tournament-b",
        name: "Judge B",
        accessCode: "legacy-b",
      },
    ],
  });
  await database.tournamentIdentity.create({
    data: {
      id: "judge-identity-a",
      tournamentId: "tournament-a",
      type: "JUDGE",
      claimedByUserId: "judge-a",
      judgeId: "judge-record-a",
      claimedAt: new Date("2030-01-02T03:04:05.000Z"),
    },
  });
  await database.judgeAssignment.createMany({
    data: [
      {
        id: "judge-assignment-a",
        pairingId: "pairing-a",
        judgeId: "judge-record-a",
      },
      {
        id: "judge-assignment-b",
        pairingId: "pairing-b",
        judgeId: "judge-record-b",
      },
    ],
  });

  return {
    database,
    policy: createAuthorizationPolicyService({ database }),
    temporary,
    async cleanup() {
      await database.$disconnect();
      temporary.cleanup();
    },
  };
}

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const fixture = await makeFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function rejectsWithCode(
  operation: Promise<unknown>,
  code: AuthorizationError["code"]
) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof AuthorizationError);
    assert.equal(error.code, code);
    return true;
  });
}

test("ADMIN authorization is exact, tournament-scoped, and minimal", async () => {
  await withFixture(async ({ policy }) => {
    assert.deepEqual(
      await policy.requireTournamentAdmin({
        userId: "admin-a",
        tournamentId: "tournament-a",
      }),
      {
        userId: "admin-a",
        tournamentId: "tournament-a",
        membershipId: "membership-admin-a",
      }
    );

    await rejectsWithCode(
      policy.requireTournamentAdmin({
        userId: "judge-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      policy.requireTournamentAdmin({
        userId: "participant-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      policy.requireTournamentAdmin({
        userId: "admin-a",
        tournamentId: "tournament-b",
      }),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      policy.requireTournamentAdmin({
        userId: "no-membership",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );
  });
});

test("roles are exact and nonhierarchical", async () => {
  await withFixture(async ({ policy }) => {
    await rejectsWithCode(
      policy.requireTournamentRole({
        userId: "admin-a",
        tournamentId: "tournament-a",
        allowedRoles: ["JUDGE"],
      }),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      policy.requireTournamentRole({
        userId: "judge-a",
        tournamentId: "tournament-a",
        allowedRoles: ["PARTICIPANT"],
      }),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      policy.requireTournamentRole({
        userId: "participant-a",
        tournamentId: "tournament-a",
        allowedRoles: ["JUDGE"],
      }),
      "FORBIDDEN"
    );

    const judge = await policy.requireTournamentRole({
      userId: "judge-a",
      tournamentId: "tournament-a",
      allowedRoles: ["JUDGE"],
    });
    assert.deepEqual(judge.roles, ["JUDGE"]);
  });
});

test("participant authorization requires the live membership and claimed TeamMember identity chain", async () => {
  await withFixture(async ({ database, policy }) => {
    assert.deepEqual(
      await policy.requireTournamentParticipant({
        userId: "participant-a",
        tournamentId: "tournament-a",
      }),
      {
        userId: "participant-a",
        tournamentId: "tournament-a",
        membershipId: "membership-participant-a",
        identityId: "participant-identity-a",
        teamMemberId: "member-a",
        teamId: "team-a",
      }
    );

    for (const userId of ["admin-a", "judge-a", "no-membership"]) {
      await rejectsWithCode(
        policy.requireTournamentParticipant({
          userId,
          tournamentId: "tournament-a",
        }),
        "FORBIDDEN"
      );
    }

    await database.tournamentRoleGrant.delete({
      where: {
        membershipId_role: {
          membershipId: "membership-participant-a",
          role: "PARTICIPANT",
        },
      },
    });
    await rejectsWithCode(
      policy.requireTournamentParticipant({
        userId: "participant-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );
  });
});

test("participant identity changes and inconsistent tournament targets fail closed", async () => {
  await withFixture(async ({ database, policy }) => {
    await database.tournamentIdentity.update({
      where: { id: "participant-identity-a" },
      data: { claimedByUserId: null, claimedAt: null },
    });
    await rejectsWithCode(
      policy.requireTournamentParticipant({
        userId: "participant-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );

    await database.tournamentIdentity.update({
      where: { id: "participant-identity-a" },
      data: {
        claimedByUserId: "participant-a",
        claimedAt: new Date("2030-01-02T03:04:05.000Z"),
        teamMemberId: "member-b",
      },
    });
    await rejectsWithCode(
      policy.requireTournamentParticipant({
        userId: "participant-a",
        tournamentId: "tournament-a",
      }),
      "AUTHORIZATION_CONFLICT"
    );
  });
});

test("participant identity lookup ambiguity and storage failure are bounded", async () => {
  await withFixture(async ({ database, policy }) => {
    const original = database.tournamentIdentity.findMany;
    database.tournamentIdentity.findMany = (async () => {
      throw new Error("private identity storage failure");
    }) as typeof database.tournamentIdentity.findMany;
    await rejectsWithCode(
      policy.requireTournamentParticipant({
        userId: "participant-a",
        tournamentId: "tournament-a",
      }),
      "SERVICE_UNAVAILABLE"
    );
    database.tournamentIdentity.findMany = (async () => [
      {
        id: "identity-one",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        claimedByUserId: "participant-a",
        claimedAt: new Date("2030-01-02T03:04:05.000Z"),
        teamMemberId: "member-a",
        judgeId: null,
        teamMember: {
          id: "member-a",
          teamId: "team-a",
          team: { id: "team-a", tournamentId: "tournament-a" },
        },
      },
      {
        id: "identity-two",
        tournamentId: "tournament-a",
        type: "PARTICIPANT",
        claimedByUserId: "participant-a",
        claimedAt: new Date("2030-01-02T03:04:05.000Z"),
        teamMemberId: "member-a",
        judgeId: null,
        teamMember: {
          id: "member-a",
          teamId: "team-a",
          team: { id: "team-a", tournamentId: "tournament-a" },
        },
      },
    ]) as unknown as typeof database.tournamentIdentity.findMany;
    await rejectsWithCode(
      policy.requireTournamentParticipant({
        userId: "participant-a",
        tournamentId: "tournament-a",
      }),
      "AUTHORIZATION_CONFLICT"
    );
    database.tournamentIdentity.findMany = original;
  });
});

test("judge authorization requires the live JUDGE membership and claimed Judge identity", async () => {
  await withFixture(async ({ database, policy }) => {
    assert.deepEqual(
      await policy.requireTournamentJudge({
        userId: "judge-a",
        tournamentId: "tournament-a",
      }),
      {
        userId: "judge-a",
        tournamentId: "tournament-a",
        membershipId: "membership-judge-a",
        identityId: "judge-identity-a",
        judgeId: "judge-record-a",
      }
    );

    for (const userId of ["admin-a", "participant-a", "no-membership"]) {
      await rejectsWithCode(
        policy.requireTournamentJudge({
          userId,
          tournamentId: "tournament-a",
        }),
        "FORBIDDEN"
      );
    }

    await database.tournamentRoleGrant.delete({
      where: {
        membershipId_role: {
          membershipId: "membership-judge-a",
          role: "JUDGE",
        },
      },
    });
    await rejectsWithCode(
      policy.requireTournamentJudge({
        userId: "judge-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );

    await database.tournamentRoleGrant.create({
      data: { membershipId: "membership-judge-a", role: "JUDGE" },
    });
    await policy.requireTournamentJudge({
      userId: "judge-a",
      tournamentId: "tournament-a",
    });
    await database.tournamentMembership.delete({
      where: { id: "membership-judge-a" },
    });
    await rejectsWithCode(
      policy.requireTournamentJudge({
        userId: "judge-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );
  });
});

test("judge Pairing authority requires a live relational JudgeAssignment", async () => {
  await withFixture(async ({ database, policy }) => {
    assert.deepEqual(
      await policy.requireJudgeAssignmentForPairing({
        userId: "judge-a",
        pairingId: "pairing-a",
      }),
      {
        userId: "judge-a",
        tournamentId: "tournament-a",
        membershipId: "membership-judge-a",
        identityId: "judge-identity-a",
        judgeId: "judge-record-a",
        pairingId: "pairing-a",
        assignmentId: "judge-assignment-a",
      }
    );
    await rejectsWithCode(
      policy.requireJudgeAssignmentForPairing({
        userId: "judge-a",
        pairingId: "pairing-a-unassigned",
      }),
      "FORBIDDEN"
    );
    await rejectsWithCode(
      policy.requireJudgeAssignmentForPairing({
        userId: "judge-a",
        pairingId: "pairing-b",
      }),
      "FORBIDDEN"
    );

    await database.judgeAssignment.update({
      where: { id: "judge-assignment-a" },
      data: { status: "cancelled" },
    });
    await rejectsWithCode(
      policy.requireJudgeAssignmentForPairing({
        userId: "judge-a",
        pairingId: "pairing-a",
      }),
      "FORBIDDEN"
    );
    await database.judgeAssignment.update({
      where: { id: "judge-assignment-a" },
      data: { status: "submitted" },
    });
    await policy.requireJudgeAssignmentForPairing({
      userId: "judge-a",
      pairingId: "pairing-a",
    });

    await database.judgeAssignment.delete({
      where: { id: "judge-assignment-a" },
    });
    await rejectsWithCode(
      policy.requireJudgeAssignmentForPairing({
        userId: "judge-a",
        pairingId: "pairing-a",
      }),
      "FORBIDDEN"
    );
  });
});

test("judge identity and assignment inconsistencies fail closed without name fallback", async () => {
  await withFixture(async ({ database, policy }) => {
    await database.judgeAssignment.create({
      data: {
        id: "judge-assignment-cross-tournament",
        judgeId: "judge-record-a",
        pairingId: "pairing-b",
      },
    });
    await rejectsWithCode(
      policy.resolveResourceTournament({
        type: "JUDGE_ASSIGNMENT",
        id: "judge-assignment-cross-tournament",
      }),
      "AUTHORIZATION_CONFLICT"
    );

    await database.tournamentIdentity.update({
      where: { id: "judge-identity-a" },
      data: { claimedByUserId: null, claimedAt: null },
    });
    await rejectsWithCode(
      policy.requireJudgeAssignmentForPairing({
        userId: "judge-a",
        pairingId: "pairing-a",
      }),
      "FORBIDDEN"
    );

    await database.tournamentIdentity.update({
      where: { id: "judge-identity-a" },
      data: {
        claimedByUserId: "admin-a",
        claimedAt: new Date("2030-01-02T03:04:05.000Z"),
      },
    });
    await rejectsWithCode(
      policy.requireJudgeAssignmentForPairing({
        userId: "judge-a",
        pairingId: "pairing-a",
      }),
      "FORBIDDEN"
    );

    await database.tournamentIdentity.update({
      where: { id: "judge-identity-a" },
      data: {
        claimedByUserId: "judge-a",
        claimedAt: new Date("2030-01-02T03:04:05.000Z"),
        tournamentId: "tournament-b",
      },
    });
    await database.tournamentMembership.create({
      data: {
        id: "membership-judge-b-inconsistent",
        userId: "judge-a",
        tournamentId: "tournament-b",
        role: "JUDGE",
      },
    });
    await backfillFixtureRoleGrants(database);
    await rejectsWithCode(
      policy.requireTournamentJudge({
        userId: "judge-a",
        tournamentId: "tournament-b",
      }),
      "AUTHORIZATION_CONFLICT"
    );
  });
});

test("judge authorization maps corrupt identity and storage failures to bounded errors", async () => {
  const membership = {
    id: "membership-judge-a",
    userId: "judge-a",
    tournamentId: "tournament-a",
    roleGrants: [{ role: "JUDGE" as const }],
  };
  const throwingDelegate = {
    async findUnique() {
      return membership;
    },
    async findMany() {
      throw new Error("private identity failure");
    },
  };
  const unavailable = createAuthorizationPolicyService({
    database: {
      tournamentMembership: throwingDelegate,
      tournamentIdentity: throwingDelegate,
    } as unknown as AuthorizationDatabase,
  });
  await rejectsWithCode(
    unavailable.requireTournamentJudge({
      userId: "judge-a",
      tournamentId: "tournament-a",
    }),
    "SERVICE_UNAVAILABLE"
  );

  const corrupt = createAuthorizationPolicyService({
    database: {
      tournamentMembership: throwingDelegate,
      tournamentIdentity: {
        async findMany() {
          return [
            {
              id: "identity-corrupt",
              tournamentId: "tournament-a",
              type: "JUDGE",
              claimedByUserId: "judge-a",
              claimedAt: new Date("2030-01-02T03:04:05.000Z"),
              judgeId: "judge-record-a",
              teamMemberId: "member-a",
              judge: { id: "judge-record-a", tournamentId: "tournament-a" },
            },
          ];
        },
      },
    } as unknown as AuthorizationDatabase,
  });
  await rejectsWithCode(
    corrupt.requireTournamentJudge({
      userId: "judge-a",
      tournamentId: "tournament-a",
    }),
    "AUTHORIZATION_CONFLICT"
  );
});

test("role grant changes and membership deletion take effect without a new session", async () => {
  await withFixture(async ({ database, policy }) => {
    await policy.requireTournamentAdmin({
      userId: "admin-a",
      tournamentId: "tournament-a",
    });

    await database.tournamentRoleGrant.delete({
      where: {
        membershipId_role: {
          membershipId: "membership-admin-a",
          role: "ADMIN",
        },
      },
    });
    await rejectsWithCode(
      policy.requireTournamentAdmin({
        userId: "admin-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );

    await database.tournamentRoleGrant.create({
      data: { membershipId: "membership-admin-a", role: "ADMIN" },
    });
    await policy.requireTournamentAdmin({
      userId: "admin-a",
      tournamentId: "tournament-a",
    });
    await database.tournamentMembership.delete({
      where: { id: "membership-admin-a" },
    });
    await rejectsWithCode(
      policy.requireTournamentAdmin({
        userId: "admin-a",
        tournamentId: "tournament-a",
      }),
      "FORBIDDEN"
    );
  });
});

const resources: Array<{
  a: AuthorizationResource;
  b: AuthorizationResource;
}> = [
  {
    a: { type: "TEAM", id: "team-a" },
    b: { type: "TEAM", id: "team-b" },
  },
  {
    a: { type: "TEAM_MEMBER", id: "member-a" },
    b: { type: "TEAM_MEMBER", id: "member-b" },
  },
  {
    a: { type: "PAIRING", id: "pairing-a" },
    b: { type: "PAIRING", id: "pairing-b" },
  },
  {
    a: { type: "BALLOT", id: "ballot-a" },
    b: { type: "BALLOT", id: "ballot-b" },
  },
  {
    a: { type: "JUDGE", id: "judge-record-a" },
    b: { type: "JUDGE", id: "judge-record-b" },
  },
  {
    a: { type: "JUDGE_ASSIGNMENT", id: "judge-assignment-a" },
    b: { type: "JUDGE_ASSIGNMENT", id: "judge-assignment-b" },
  },
];

test("resource ADMIN policy derives stored tournament ownership and blocks IDOR", async () => {
  await withFixture(async ({ policy }) => {
    for (const resource of resources) {
      const allowed = await policy.requireResourceTournamentAdmin({
        userId: "admin-a",
        resource: resource.a,
      });
      assert.deepEqual(allowed, {
        userId: "admin-a",
        tournamentId: "tournament-a",
        membershipId: "membership-admin-a",
        resource: resource.a,
      });

      await rejectsWithCode(
        policy.requireResourceTournamentAdmin({
          userId: "admin-a",
          resource: resource.b,
        }),
        "RESOURCE_NOT_FOUND"
      );
      await rejectsWithCode(
        policy.requireResourceTournamentAdmin({
          userId: "admin-a",
          resource: { ...resource.a, id: `missing-${resource.a.type}` },
        }),
        "RESOURCE_NOT_FOUND"
      );
    }

    await rejectsWithCode(
      policy.requireResourceTournamentAdmin({
        userId: "admin-a",
        resource: { type: "TEAM", id: "team-b" },
        tournamentId: "tournament-a",
      } as never),
      "RESOURCE_NOT_FOUND"
    );
  });
});

test("same-tournament wrong roles deny without inheriting ADMIN capability", async () => {
  await withFixture(async ({ policy }) => {
    await rejectsWithCode(
      policy.requireResourceTournamentAdmin({
        userId: "judge-a",
        resource: { type: "TEAM", id: "team-a" },
      }),
      "FORBIDDEN"
    );
  });
});

test("authorization policies compose with a Prisma transaction client", async () => {
  await withFixture(async ({ database }) => {
    const result = await database.$transaction(async (transaction) => {
      const transactionalPolicy = createAuthorizationPolicyService({
        database: transaction,
      });
      return transactionalPolicy.requireResourceTournamentAdmin({
        userId: "admin-a",
        resource: { type: "BALLOT", id: "ballot-a" },
      });
    });
    assert.equal(result.tournamentId, "tournament-a");
  });
});

test("storage and inconsistent relation failures fail closed with bounded errors", async () => {
  const unavailable = new Error("database details must not escape");
  const throwingDelegate = {
    async findUnique() {
      throw unavailable;
    },
  };
  const failedDatabase = {
    tournamentMembership: throwingDelegate,
    team: throwingDelegate,
    teamMember: throwingDelegate,
    pairing: throwingDelegate,
    ballot: throwingDelegate,
    judge: throwingDelegate,
    judgeAssignment: throwingDelegate,
  } as unknown as AuthorizationDatabase;
  const failedPolicy = createAuthorizationPolicyService({
    database: failedDatabase,
  });

  await rejectsWithCode(
    failedPolicy.requireTournamentAdmin({
      userId: "admin-a",
      tournamentId: "tournament-a",
    }),
    "SERVICE_UNAVAILABLE"
  );
  for (const resource of resources.map((entry) => entry.a)) {
    await rejectsWithCode(
      failedPolicy.requireResourceTournamentAdmin({
        userId: "admin-a",
        resource,
      }),
      "SERVICE_UNAVAILABLE"
    );
  }

  const inconsistentDatabase = {
    ...failedDatabase,
    teamMember: {
      async findUnique() {
        return { id: "broken-member", team: null };
      },
    },
  } as unknown as AuthorizationDatabase;
  const inconsistentPolicy = createAuthorizationPolicyService({
    database: inconsistentDatabase,
  });
  await rejectsWithCode(
    inconsistentPolicy.resolveResourceTournament({
      type: "TEAM_MEMBER",
      id: "broken-member",
    }),
    "AUTHORIZATION_CONFLICT"
  );

  const brokenBallotPolicy = createAuthorizationPolicyService({
    database: {
      ...failedDatabase,
      ballot: {
        async findUnique() {
          return { id: "broken-ballot", pairing: null };
        },
      },
    } as unknown as AuthorizationDatabase,
  });
  await rejectsWithCode(
    brokenBallotPolicy.resolveResourceTournament({
      type: "BALLOT",
      id: "broken-ballot",
    }),
    "AUTHORIZATION_CONFLICT"
  );
});

test("authorization errors do not disclose resource or membership metadata", async () => {
  await withFixture(async ({ policy }) => {
    try {
      await policy.requireResourceTournamentAdmin({
        userId: "admin-a",
        resource: { type: "BALLOT", id: "ballot-b" },
      });
      assert.fail("expected authorization rejection");
    } catch (error) {
      assert.ok(error instanceof AuthorizationError);
      assert.doesNotMatch(error.message, /ballot-b|tournament-b|admin-b/i);
      assert.deepEqual(Object.keys(error).sort(), ["code", "name"]);
      assert.doesNotMatch(
        JSON.stringify(error),
        /ballot-b|tournament-b|membership-admin-b|admin-b/i
      );
    }
  });
});
