import { prisma } from "@/lib/prisma";

export async function DELETE() {
  try {
    const simulationTournaments = await prisma.tournament.findMany({
      where: {
        name: {
          startsWith: "SIMULATION",
        },
      },
      include: {
        pairings: {
          include: {
            ballots: true,
          },
        },
        teams: true,
        judges: true,
      },
    });

    const tournamentIds = simulationTournaments.map((tournament) => tournament.id);
    const pairingIds = simulationTournaments.flatMap((tournament) =>
      tournament.pairings.map((pairing) => pairing.id)
    );
    const ballotIds = simulationTournaments.flatMap((tournament) =>
      tournament.pairings.flatMap((pairing) =>
        pairing.ballots.map((ballot) => ballot.id)
      )
    );
    const teamIds = simulationTournaments.flatMap((tournament) =>
      tournament.teams.map((team) => team.id)
    );
    const judgeIds = simulationTournaments.flatMap((tournament) =>
      tournament.judges.map((judge) => judge.id)
    );

    await prisma.$transaction([
      prisma.score.deleteMany({
        where: {
          ballotId: {
            in: ballotIds,
          },
        },
      }),
      prisma.awardNomination.deleteMany({
        where: {
          ballotId: {
            in: ballotIds,
          },
        },
      }),
      prisma.ballot.deleteMany({
        where: {
          id: {
            in: ballotIds,
          },
        },
      }),
      prisma.judgeAssignment.deleteMany({
        where: {
          pairingId: {
            in: pairingIds,
          },
        },
      }),
      prisma.roundRoleAssignment.deleteMany({
        where: {
          pairingId: {
            in: pairingIds,
          },
        },
      }),
      prisma.pairing.deleteMany({
        where: {
          id: {
            in: pairingIds,
          },
        },
      }),
      prisma.judgeConflict.deleteMany({
        where: {
          judgeId: {
            in: judgeIds,
          },
        },
      }),
      prisma.judge.deleteMany({
        where: {
          id: {
            in: judgeIds,
          },
        },
      }),
      prisma.teamMember.deleteMany({
        where: {
          teamId: {
            in: teamIds,
          },
        },
      }),
      prisma.userAccount.deleteMany({
        where: {
          tournamentId: {
            in: tournamentIds,
          },
        },
      }),
      prisma.team.deleteMany({
        where: {
          id: {
            in: teamIds,
          },
        },
      }),
      prisma.tournament.deleteMany({
        where: {
          id: {
            in: tournamentIds,
          },
        },
      }),
    ]);

    return Response.json({
      ok: true,
      deletedTournaments: tournamentIds.length,
      deletedPairings: pairingIds.length,
      deletedBallots: ballotIds.length,
      deletedTeams: teamIds.length,
    });
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to reset simulation data" },
      { status: 500 }
    );
  }
}
