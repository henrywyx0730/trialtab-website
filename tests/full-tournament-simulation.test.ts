import assert from "node:assert/strict";
import test from "node:test";

import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

import { PrismaClient } from "../app/generated/prisma/client";
import { AuthorizationError } from "../lib/authorization/authorization";
import { createCriticalAdminMutationHandlers } from "../lib/authorization/critical-admin-mutations";
import { createJudgeAssignmentManagementHandlers } from "../lib/authorization/judge-assignment-management";
import { createProtectedTournamentReadHandlers } from "../lib/authorization/protected-tournament-reads";
import {
  BallotLifecycleError,
  createBallotLifecycleService,
  type BallotAwardInput,
  type BallotScoreInput,
} from "../lib/ballots/ballot-lifecycle";
import { createFirstTournamentProvisioningService } from "../lib/tournaments/first-tournament-provisioning";

import {
  createDisposableTestDatabase,
  deployCommittedMigrations,
} from "./database-test-utils";
import { backfillFixtureRoleGrants } from "./tournament-role-test-utils";

type Format = "4v4" | "6v6";
type Winner = "P" | "D" | "TIE";

function completeScores(
  format: Format,
  winner: Winner,
  commentPrefix: string
): BallotScoreInput[] {
  const witnessCount = format === "4v4" ? 2 : 3;
  const value = (side: "P" | "D") =>
    winner === "TIE" ? 8 : winner === side ? 9 : 7;
  const scores: BallotScoreInput[] = [
    { side: "P", category: "opening", slot: null, value: value("P") },
    { side: "D", category: "opening", slot: null, value: value("D") },
    { side: "P", category: "closing", slot: null, value: value("P") },
    { side: "D", category: "closing", slot: null, value: value("D") },
  ];
  for (let slot = 1; slot <= witnessCount; slot += 1) {
    scores.push(
      { side: "P", category: "direct_exam", slot, value: value("P") },
      { side: "P", category: "witness_direct", slot, value: value("P") },
      { side: "P", category: "witness_cross", slot, value: value("P") },
      { side: "D", category: "cross_exam", slot, value: value("D") },
      { side: "D", category: "direct_exam", slot, value: value("D") },
      { side: "D", category: "witness_direct", slot, value: value("D") },
      { side: "D", category: "witness_cross", slot, value: value("D") },
      { side: "P", category: "cross_exam", slot, value: value("P") }
    );
  }
  return scores.map((score) => ({
    ...score,
    comment: `${commentPrefix} ${score.side} ${score.category} ${score.slot ?? "none"}`,
  }));
}

function request(userId: string, body: Record<string, unknown>, path: string) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": userId },
    body: JSON.stringify(body),
  });
}

function actor(request_: Request) {
  const userId = request_.headers.get("x-test-user");
  if (!userId) throw new AuthorizationError("AUTHENTICATION_REQUIRED");
  return Promise.resolve({ userId, sessionId: `session-${userId}` });
}

async function body<T>(response: Response) {
  return (await response.json()) as T;
}

test("a complete isolated tournament simulation preserves scoring, lifecycle, and tournament boundaries", async () => {
  const temporary = createDisposableTestDatabase("trialtab-full-simulation-");
  deployCommittedMigrations(process.cwd(), temporary);
  const database = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: temporary.databaseUrl }),
  });

  try {
    const provisioner = createFirstTournamentProvisioningService({
      database,
      backend: "sqlite",
    });
    const tournamentA = await provisioner.create({
      name: "Synthetic 4v4 Championship",
      rounds: 3,
      format: "4v4",
      rankingFormulaVersion: "opponent_adjusted_v2",
    });
    const tournamentB = await database.tournament.create({
      data: {
        id: "synthetic-existing-6v6",
        name: "Synthetic 6v6 Invitational",
        rounds: 1,
        format: "6v6",
        rankingFormulaVersion: "opponent_adjusted_v2",
      },
    });
    await database.user.createMany({
      data: [{ id: "admin-a" }, { id: "admin-b" }],
    });
    await database.tournamentMembership.createMany({
      data: [
        {
          id: "membership-admin-a",
          userId: "admin-a",
          tournamentId: tournamentA.id,
          role: "ADMIN",
        },
        {
          id: "membership-admin-b",
          userId: "admin-b",
          tournamentId: tournamentB.id,
          role: "ADMIN",
        },
      ],
    });
    await backfillFixtureRoleGrants(database);

    const admin = createCriticalAdminMutationHandlers({
      database,
      authenticateMutation: actor,
    });
    const assignments = createJudgeAssignmentManagementHandlers({
      database,
      authenticateRead: actor,
      authenticateMutation: actor,
    });
    const reads = createProtectedTournamentReadHandlers({
      database,
      authenticateRead: actor,
    });
    const lifecycle = createBallotLifecycleService({ database });

    const teamIds: string[] = [];
    for (const teamNumber of ["101", "102", "103", "104"]) {
      const response = await admin.createTeam(
        request(
          "admin-a",
          { tournamentId: tournamentA.id, teamNumber, name: `Team ${teamNumber}` },
          "/api/teams"
        )
      );
      assert.equal(response.status, 200);
      const team = await body<{ id: string }>(response);
      teamIds.push(team.id);
      const member = await admin.createTeamMember(
        request(
          "admin-a",
          { teamId: team.id, name: `Student ${teamNumber}`, preferredRole: "Attorney" },
          "/api/team-members"
        )
      );
      assert.equal(member.status, 200);
    }

    const schedule = [
      [1, 0, 1, false],
      [1, 2, 3, false],
      [2, 0, 2, false],
      [2, 1, 3, true],
      [3, 0, 3, false],
      [3, 2, 1, false],
    ] as const;
    const pairingIds: string[] = [];
    for (const [roundNumber, prosecution, defense, allLossPenalty] of schedule) {
      const response = await admin.createPairing(
        request(
          "admin-a",
          {
            tournamentId: tournamentA.id,
            roundNumber,
            prosecutionId: teamIds[prosecution],
            defenseId: teamIds[defense],
            room: `Courtroom ${pairingIds.length + 1}`,
            allLossPenalty,
          },
          "/api/pairings"
        )
      );
      assert.equal(response.status, 200);
      pairingIds.push((await body<{ id: string }>(response)).id);
    }

    const judgeUsers = ["judge-1", "judge-2", "judge-3", "judge-4"];
    const judgeIds = ["judge-record-1", "judge-record-2", "judge-record-3", "judge-record-4"];
    await database.user.createMany({ data: judgeUsers.map((id) => ({ id })) });
    await database.tournamentMembership.createMany({
      data: judgeUsers.map((userId) => ({
        id: `membership-${userId}`,
        userId,
        tournamentId: tournamentA.id,
        role: "JUDGE" as const,
      })),
    });
    await backfillFixtureRoleGrants(database);
    await database.judge.createMany({
      data: judgeIds.map((id, index) => ({
        id,
        tournamentId: tournamentA.id,
        name: `Judge ${index + 1}`,
        accessCode: `legacy-${index + 1}`,
      })),
    });
    await database.tournamentIdentity.createMany({
      data: judgeIds.map((judgeId, index) => ({
        id: `identity-${judgeId}`,
        tournamentId: tournamentA.id,
        type: "JUDGE" as const,
        claimedByUserId: judgeUsers[index],
        judgeId,
        claimedAt: new Date("2026-11-15T12:00:00.000Z"),
      })),
    });

    const assignmentRows: Array<{
      id: string;
      pairingId: string;
      userId: string;
      judgeName: string;
      winner: Winner;
    }> = [];
    const pairingWinners: Winner[] = ["P", "P", "P", "P", "P", "P"];
    for (let pairingIndex = 0; pairingIndex < pairingIds.length; pairingIndex += 1) {
      const judgeOffset = pairingIndex % 2 === 0 ? 0 : 2;
      for (const [positionIndex, position] of ["PRESIDING", "SCORING"].entries()) {
        const judgeIndex = judgeOffset + positionIndex;
        const response = await assignments.createAssignment(
          request(
            "admin-a",
            { judgeId: judgeIds[judgeIndex], pairingId: pairingIds[pairingIndex], position },
            "/api/judge-assignments"
          )
        );
        assert.equal(response.status, 201);
        assignmentRows.push({
          id: (await body<{ id: string }>(response)).id,
          pairingId: pairingIds[pairingIndex],
          userId: judgeUsers[judgeIndex],
          judgeName: `Judge ${judgeIndex + 1}`,
          winner: pairingWinners[pairingIndex],
        });
      }
    }

    const drafts = [];
    for (const [index, assignment] of assignmentRows.entries()) {
      const awards: BallotAwardInput[] =
        index === 0
          ? [{ category: "attorney", side: "P", rank: 1, studentName: "Student 101" }]
          : [];
      drafts.push(
        await lifecycle.createJudgeDraft({
          userId: assignment.userId,
          pairingId: assignment.pairingId,
          judgeName: assignment.judgeName,
          scores: completeScores("4v4", assignment.winner, `draft-${index}`),
          awardNominations: awards,
        })
      );
    }

    const beforeSubmission = await reads.getStandings(
      new Request(`http://localhost/api/standings?tournamentId=${tournamentA.id}`, {
        headers: { "x-test-user": "admin-a" },
      })
    );
    assert.equal(beforeSubmission.status, 200);
    assert.ok(
      ((await beforeSubmission.json()) as { standings: Array<{ rawWins: number }> }).standings.every(
        ({ rawWins }) => rawWins === 0
      )
    );

    for (const [index, draft] of drafts.entries()) {
      const awards: BallotAwardInput[] =
        index === 0
          ? [{ category: "attorney", side: "P", rank: 1, studentName: "Student 101" }]
          : [];
      await lifecycle.submitJudgeBallot({
        userId: assignmentRows[index].userId,
        ballotId: draft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: assignmentRows[index].judgeName,
        scores: completeScores("4v4", assignmentRows[index].winner, `submitted-${index}`),
        awardNominations: awards,
      });
    }

    const repeatedSubmission = lifecycle.submitJudgeBallot({
      userId: assignmentRows[0].userId,
      ballotId: drafts[0].ballot.id,
      expectedRevisionNumber: 2,
      judgeName: assignmentRows[0].judgeName,
      scores: completeScores("4v4", "P", "duplicate"),
      awardNominations: [],
    });
    await assert.rejects(repeatedSubmission, (error) => {
      assert.ok(error instanceof BallotLifecycleError);
      assert.equal(error.code, "INVALID_TRANSITION");
      return true;
    });

    await lifecycle.reopenSubmittedBallotAsAdmin({
      userId: "admin-a",
      ballotId: drafts[0].ballot.id,
      expectedRevisionNumber: 2,
      reason: "Correct the first Judge's confirmed tie",
    });
    const whileReopened = await reads.getStandings(
      new Request(`http://localhost/api/standings?tournamentId=${tournamentA.id}`, {
        headers: { "x-test-user": "admin-a" },
      })
    );
    const reopenedRows = (await whileReopened.json()) as {
      standings: Array<{ teamNumber: string; rawWins: number }>;
    };
    assert.equal(reopenedRows.standings.find(({ teamNumber }) => teamNumber === "101")?.rawWins, 5);

    await lifecycle.submitJudgeBallot({
      userId: assignmentRows[0].userId,
      ballotId: drafts[0].ballot.id,
      expectedRevisionNumber: 3,
      judgeName: assignmentRows[0].judgeName,
      scores: completeScores("4v4", "TIE", "corrected-tie"),
      awardNominations: [
        { category: "attorney", side: "P", rank: 1, studentName: "Student 101" },
      ],
    });

    const finalResponse = await reads.getStandings(
      new Request(`http://localhost/api/standings?tournamentId=${tournamentA.id}`, {
        headers: { "x-test-user": "admin-a" },
      })
    );
    assert.equal(finalResponse.status, 200);
    const finalRows = (await finalResponse.json()) as {
      standings: Array<{
        rank: number;
        teamNumber: string;
        rawWins: number;
        rankingWins: number;
      }>;
    };
    assert.deepEqual(
      finalRows.standings.map(({ teamNumber }) => teamNumber),
      ["101", "103", "102", "104"]
    );
    assert.deepEqual(
      finalRows.standings.map(({ rawWins, rankingWins }) => [rawWins, rankingWins]),
      [
        [5.5, 5.5],
        [4, 4],
        [2.5, 1.5],
        [0, -1],
      ]
    );

    const corrected = await database.ballot.findUniqueOrThrow({
      where: { id: drafts[0].ballot.id },
      include: { scores: true, revisions: { orderBy: { revisionNumber: "asc" } } },
    });
    assert.equal(corrected.prosecutionTotal, 80);
    assert.equal(corrected.defenseTotal, 80);
    assert.equal(corrected.winnerTeamId, null);
    assert.equal(corrected.margin, 0);
    assert.equal(corrected.scores.length, 20);
    assert.ok(corrected.scores.every(({ comment }) => comment?.startsWith("corrected-tie")));
    assert.deepEqual(
      corrected.revisions.map(({ action }) => action),
      ["DRAFT_SAVED", "SUBMITTED", "REOPENED", "SUBMITTED"]
    );

    const awardsResponse = await reads.getAwards(
      new Request(`http://localhost/api/awards?tournamentId=${tournamentA.id}`, {
        headers: { "x-test-user": "admin-a" },
      })
    );
    assert.equal(awardsResponse.status, 200);
    assert.ok(
      ((await awardsResponse.json()) as Array<{ studentName: string }>).some(
        ({ studentName }) => studentName === "Student 101"
      )
    );

    // Finals are created only through the Championship workflow.
    const championship = await admin.saveChampionship(
      request(
        "admin-a",
        {
          tournamentId: tournamentA.id,
          prosecutionId: teamIds[0],
          defenseId: teamIds[2],
          room: "Final Courtroom",
        },
        "/api/championship"
      )
    );
    assert.equal(championship.status, 200);
    const championshipId = (
      await body<{ pairing: { id: string } }>(championship)
    ).pairing.id;
    await lifecycle.createAdminPaperBallot({
      userId: "admin-a",
      pairingId: championshipId,
      judgeName: "Finals Judge",
      scores: completeScores("4v4", "D", "finals"),
      awardNominations: [],
    });
    const afterFinals = await reads.getStandings(
      new Request(`http://localhost/api/standings?tournamentId=${tournamentA.id}`, {
        headers: { "x-test-user": "admin-a" },
      })
    );
    assert.deepEqual(
      ((await afterFinals.json()) as { standings: typeof finalRows.standings }).standings.map(
        ({ teamNumber, rawWins }) => [teamNumber, rawWins]
      ),
      finalRows.standings.map(({ teamNumber, rawWins }) => [teamNumber, rawWins])
    );

    const foreignTeam = await admin.createTeam(
      request(
        "admin-a",
        { tournamentId: tournamentB.id, teamNumber: "999", name: "Forbidden" },
        "/api/teams"
      )
    );
    assert.equal(foreignTeam.status, 403);
    const foreignStandings = await reads.getStandings(
      new Request(`http://localhost/api/standings?tournamentId=${tournamentB.id}`, {
        headers: { "x-test-user": "admin-a" },
      })
    );
    assert.equal(foreignStandings.status, 403);

    const sixTeams = await Promise.all(
      ["601", "602"].map(async (teamNumber) => {
        const response = await admin.createTeam(
          request(
            "admin-b",
            { tournamentId: tournamentB.id, teamNumber, name: `Team ${teamNumber}` },
            "/api/teams"
          )
        );
        assert.equal(response.status, 200);
        return body<{ id: string }>(response);
      })
    );
    const sixPairingResponse = await admin.createPairing(
      request(
        "admin-b",
        {
          tournamentId: tournamentB.id,
          roundNumber: 1,
          prosecutionId: sixTeams[0].id,
          defenseId: sixTeams[1].id,
        },
        "/api/pairings"
      )
    );
    const sixPairing = await body<{ id: string }>(sixPairingResponse);
    await database.user.create({ data: { id: "judge-6" } });
    await database.tournamentMembership.create({
      data: {
        id: "membership-judge-6",
        userId: "judge-6",
        tournamentId: tournamentB.id,
        role: "JUDGE",
      },
    });
    await backfillFixtureRoleGrants(database);
    await database.judge.create({
      data: {
        id: "judge-record-6",
        tournamentId: tournamentB.id,
        name: "Six Judge",
        accessCode: "legacy-six",
      },
    });
    await database.tournamentIdentity.create({
      data: {
        id: "identity-judge-6",
        tournamentId: tournamentB.id,
        type: "JUDGE",
        claimedByUserId: "judge-6",
        judgeId: "judge-record-6",
        claimedAt: new Date("2026-11-15T12:00:00.000Z"),
      },
    });
    const sixAssignment = await assignments.createAssignment(
      request(
        "admin-b",
        { judgeId: "judge-record-6", pairingId: sixPairing.id, position: "PRESIDING" },
        "/api/judge-assignments"
      )
    );
    assert.equal(sixAssignment.status, 201);
    const sixDraft = await lifecycle.createJudgeDraft({
      userId: "judge-6",
      pairingId: sixPairing.id,
      judgeName: "Six Judge",
      scores: completeScores("6v6", "P", "six-draft"),
      awardNominations: [],
    });
    await assert.rejects(
      lifecycle.submitJudgeBallot({
        userId: "judge-6",
        ballotId: sixDraft.ballot.id,
        expectedRevisionNumber: 1,
        judgeName: "Six Judge",
        scores: completeScores("6v6", "P", "invalid").slice(0, -1),
        awardNominations: [],
      }),
      (error) => error instanceof BallotLifecycleError && error.code === "INVALID_SCORING"
    );
    const sixSubmitted = await lifecycle.submitJudgeBallot({
      userId: "judge-6",
      ballotId: sixDraft.ballot.id,
      expectedRevisionNumber: 1,
      judgeName: "Six Judge",
      scores: completeScores("6v6", "P", "six-final"),
      awardNominations: [],
    });
    assert.equal(sixSubmitted.ballot.prosecutionTotal, 126);
    assert.equal(sixSubmitted.ballot.defenseTotal, 98);
    assert.equal(sixSubmitted.ballot.scores.length, 28);

    await assert.rejects(
      lifecycle.createJudgeDraft({
        userId: "judge-1",
        pairingId: sixPairing.id,
        judgeName: "Judge 1",
        scores: [],
        awardNominations: [],
      }),
      (error) => error instanceof BallotLifecycleError && error.code === "FORBIDDEN"
    );
    await database.tournamentMembership.delete({
      where: { id: "membership-judge-6" },
    });
    await assert.rejects(
      lifecycle.getJudgeBallotForPairing({ userId: "judge-6", pairingId: sixPairing.id }),
      (error) => error instanceof BallotLifecycleError && error.code === "FORBIDDEN"
    );

    assert.equal(await database.ballot.count({ where: { pairing: { tournamentId: tournamentA.id } } }), 13);
    assert.equal(await database.ballot.count({ where: { pairing: { tournamentId: tournamentB.id } } }), 1);
    assert.equal(await database.score.count({ where: { ballot: { pairing: { tournamentId: tournamentA.id } } } }), 260);
    assert.equal(await database.score.count({ where: { ballot: { pairing: { tournamentId: tournamentB.id } } } }), 28);
  } finally {
    await database.$disconnect();
    temporary.cleanup();
  }
});
