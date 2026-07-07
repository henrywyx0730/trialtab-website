import { prisma } from "@/lib/prisma";

type IncomingScore = {
  side: "P" | "D";
  category: string;
  slot: number | null;
  value: number;
};

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);

  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }

  return a.localeCompare(b);
}

function calculateTotal(scores: IncomingScore[], side: "P" | "D") {
  return scores
    .filter((score) => score.side === side)
    .reduce((sum, score) => sum + Number(score.value ?? 0), 0);
}

function normalizeScores(scores: IncomingScore[]) {
  return scores.map((score) => ({
    side: score.side,
    category: score.category,
    slot: score.slot ?? null,
    value: Number(score.value ?? 0),
  }));
}

async function loadChampionship(tournamentId: string) {
  const [teams, pairing] = await Promise.all([
    prisma.team.findMany({
      where: { tournamentId },
    }),
    prisma.pairing.findFirst({
      where: {
        tournamentId,
        isChampionship: true,
      },
      include: {
        ballots: {
          include: {
            scores: true,
          },
          orderBy: {
            createdAt: "asc",
          },
        },
      },
    }),
  ]);

  return {
    teams: teams.sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber)),
    pairing,
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const tournamentId = searchParams.get("tournamentId");

    if (!tournamentId) {
      return Response.json(
        { error: "Missing tournamentId" },
        { status: 400 }
      );
    }

    return Response.json(await loadChampionship(tournamentId));
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to load championship round" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (!body.tournamentId || !body.prosecutionId || !body.defenseId) {
      return Response.json(
        { error: "Missing tournamentId, prosecutionId, or defenseId" },
        { status: 400 }
      );
    }

    if (body.prosecutionId === body.defenseId) {
      return Response.json(
        { error: "Prosecution and Defense cannot be the same team" },
        { status: 400 }
      );
    }

    const existingPairing = await prisma.pairing.findFirst({
      where: {
        tournamentId: body.tournamentId,
        isChampionship: true,
      },
      include: {
        ballots: {
          select: { id: true },
        },
      },
    });

    if (existingPairing) {
      const teamsChanged =
        existingPairing.prosecutionId !== body.prosecutionId ||
        existingPairing.defenseId !== body.defenseId;

      if (teamsChanged && existingPairing.ballots.length > 0) {
        return Response.json(
          { error: "Delete championship ballots before changing finalists." },
          { status: 400 }
        );
      }

      await prisma.pairing.update({
        where: { id: existingPairing.id },
        data: {
          prosecutionId: body.prosecutionId,
          defenseId: body.defenseId,
          room: body.room || "Championship",
          isChampionship: true,
          prosecutionAllLossPenalty: false,
          defenseAllLossPenalty: false,
        },
      });
    } else {
      await prisma.pairing.create({
        data: {
          tournamentId: body.tournamentId,
          roundNumber: 5,
          prosecutionId: body.prosecutionId,
          defenseId: body.defenseId,
          room: body.room || "Championship",
          isChampionship: true,
          prosecutionAllLossPenalty: false,
          defenseAllLossPenalty: false,
        },
      });
    }

    return Response.json(await loadChampionship(body.tournamentId));
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to save championship pairing" },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    const body = await request.json();

    if (!body.pairingId || !body.judgeName || !Array.isArray(body.scores)) {
      return Response.json(
        { error: "Missing pairingId, judgeName, or scores" },
        { status: 400 }
      );
    }

    const pairing = await prisma.pairing.findUnique({
      where: { id: body.pairingId },
    });

    if (!pairing || !pairing.isChampionship) {
      return Response.json(
        { error: "Championship pairing not found" },
        { status: 404 }
      );
    }

    const scores = normalizeScores(body.scores);
    const prosecutionTotal = calculateTotal(scores, "P");
    const defenseTotal = calculateTotal(scores, "D");
    const margin = Math.abs(prosecutionTotal - defenseTotal);
    const winnerTeamId =
      prosecutionTotal > defenseTotal
        ? pairing.prosecutionId
        : defenseTotal > prosecutionTotal
          ? pairing.defenseId
          : null;

    if (body.ballotId) {
      const existingBallot = await prisma.ballot.findUnique({
        where: { id: body.ballotId },
        include: {
          pairing: true,
        },
      });

      if (
        !existingBallot ||
        existingBallot.pairingId !== pairing.id ||
        !existingBallot.pairing.isChampionship
      ) {
        return Response.json(
          { error: "Championship ballot not found" },
          { status: 404 }
        );
      }

      await prisma.$transaction([
        prisma.score.deleteMany({
          where: { ballotId: existingBallot.id },
        }),
        prisma.awardNomination.deleteMany({
          where: { ballotId: existingBallot.id },
        }),
        prisma.ballot.update({
          where: { id: existingBallot.id },
          data: {
            judgeName: body.judgeName,
            prosecutionTotal,
            defenseTotal,
            winnerTeamId,
            margin,
            submitted: true,
            scores: {
              createMany: {
                data: scores.map((score) => ({
                  side: score.side,
                  category: score.category,
                  slot: score.slot,
                  value: score.value,
                  comment: null,
                })),
              },
            },
          },
        }),
      ]);
    } else {
      await prisma.ballot.create({
        data: {
          pairingId: pairing.id,
          judgeName: body.judgeName,
          prosecutionTotal,
          defenseTotal,
          winnerTeamId,
          margin,
          submitted: true,
          scores: {
            createMany: {
              data: scores.map((score) => ({
                side: score.side,
                category: score.category,
                slot: score.slot,
                value: score.value,
                comment: null,
              })),
            },
          },
        },
      });
    }

    return Response.json(await loadChampionship(pairing.tournamentId));
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to save championship ballot" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const ballotId = searchParams.get("ballotId");

    if (!ballotId) {
      return Response.json(
        { error: "Missing ballotId" },
        { status: 400 }
      );
    }

    const ballot = await prisma.ballot.findUnique({
      where: { id: ballotId },
      include: {
        pairing: true,
      },
    });

    if (!ballot || !ballot.pairing.isChampionship) {
      return Response.json(
        { error: "Championship ballot not found" },
        { status: 404 }
      );
    }

    await prisma.$transaction([
      prisma.score.deleteMany({
        where: { ballotId },
      }),
      prisma.awardNomination.deleteMany({
        where: { ballotId },
      }),
      prisma.ballot.delete({
        where: { id: ballotId },
      }),
    ]);

    return Response.json(await loadChampionship(ballot.pairing.tournamentId));
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to delete championship ballot" },
      { status: 500 }
    );
  }
}
