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
        isChampionship: false,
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
  } catch {
    return Response.json(
      { error: "Failed to load pairings" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const { handlePairingCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handlePairingCreation(request);
}

export async function PATCH(request: Request) {
  const { handlePairingUpdate } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handlePairingUpdate(request);
}

export async function DELETE(request: Request) {
  const { handlePairingDeletion } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handlePairingDeletion(request);
}
