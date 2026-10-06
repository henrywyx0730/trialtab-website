import { prisma } from "@/lib/prisma";

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);

  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }

  return a.localeCompare(b);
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

    const teams = await prisma.team.findMany({
      where: {
        tournamentId,
      },
      include: {
        members: {
          orderBy: {
            name: "asc",
          },
        },
      },
    });

    return Response.json(
      teams.sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber))
    );
  } catch {
    return Response.json(
      { error: "Failed to load teams" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const { handleTeamCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamCreation(request);
}

export async function PATCH(request: Request) {
  const { handleTeamUpdate } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamUpdate(request);
}
