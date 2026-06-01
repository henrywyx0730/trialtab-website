import { prisma } from "@/lib/prisma";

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

    const pairings = await prisma.pairing.findMany({
      where: {
        tournamentId,
      },
      orderBy: [
        { roundNumber: "asc" },
        { room: "asc" },
      ],
    });

    const teams = await prisma.team.findMany({
      where: {
        tournamentId,
      },
    });

    const teamMap = new Map(
      teams.map((team) => [team.id, team])
    );

    const enrichedPairings = pairings.map((pairing) => ({
      ...pairing,
      prosecutionTeam: teamMap.get(pairing.prosecutionId) || null,
      defenseTeam: teamMap.get(pairing.defenseId) || null,
    }));

    return Response.json(enrichedPairings);
  } catch (error) {
    return Response.json(
      { error: "Failed to load pairings" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (!body.tournamentId || !body.roundNumber || !body.prosecutionId || !body.defenseId) {
      return Response.json(
        { error: "Missing tournamentId, roundNumber, prosecutionId, or defenseId" },
        { status: 400 }
      );
    }

    if (body.prosecutionId === body.defenseId) {
      return Response.json(
        { error: "Prosecution and Defense cannot be the same team" },
        { status: 400 }
      );
    }

    const pairing = await prisma.pairing.create({
      data: {
        tournamentId: body.tournamentId,
        roundNumber: Number(body.roundNumber),
        prosecutionId: body.prosecutionId,
        defenseId: body.defenseId,
        room: body.room || null,
      },
    });

    return Response.json(pairing);
  } catch (error) {
    return Response.json(
      { error: "Failed to create pairing" },
      { status: 500 }
    );
  }
}
