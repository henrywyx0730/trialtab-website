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
  } catch (error) {
    return Response.json(
      { error: "Failed to load teams" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (!body.tournamentId || !body.teamNumber) {
      return Response.json(
        { error: "Missing tournamentId or teamNumber" },
        { status: 400 }
      );
    }

    const team = await prisma.team.create({
      data: {
        tournamentId: body.tournamentId,
        teamNumber: String(body.teamNumber),
        name: body.name || null,
      },
    });

    return Response.json(team);
  } catch (error) {
    return Response.json(
      { error: "Failed to create team" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json();

    if (!body.id) {
      return Response.json(
        { error: "Missing team id" },
        { status: 400 }
      );
    }

    const name = String(body.name ?? "").trim();

    const team = await prisma.team.update({
      where: {
        id: body.id,
      },
      data: {
        name: name || null,
      },
      include: {
        members: {
          orderBy: {
            name: "asc",
          },
        },
      },
    });

    return Response.json(team);
  } catch (error) {
    return Response.json(
      { error: "Failed to update team" },
      { status: 500 }
    );
  }
}
