import { prisma } from "@/lib/prisma";

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);

  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }

  return a.localeCompare(b);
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
  const { handleChampionshipSave } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleChampionshipSave(request);
}

export async function PUT(request: Request) {
  const { handleChampionshipBallotSave } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleChampionshipBallotSave(request);
}

export async function DELETE(request: Request) {
  const { handleChampionshipBallotDeletion } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleChampionshipBallotDeletion(request);
}
