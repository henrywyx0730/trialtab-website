import { prisma } from "@/lib/prisma";
import { calculateStandings } from "@/lib/standings";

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

    const tournament = await prisma.tournament.findUnique({
      where: {
        id: tournamentId,
      },
      include: {
        teams: true,
        pairings: {
          where: {
            isChampionship: false,
          },
          include: {
            ballots: true,
          },
        },
      },
    });

    if (!tournament) {
      return Response.json(
        { error: "Tournament not found" },
        { status: 404 }
      );
    }

    const standings = calculateStandings(tournament.teams, tournament.pairings);

    const opponentNumbers = Object.fromEntries(
      tournament.teams.map((team) => [team.id, team.teamNumber])
    );

    return Response.json({
      tournament: {
        id: tournament.id,
        name: tournament.name,
        rounds: tournament.rounds,
        format: tournament.format,
      },
      standings: standings.map((standing, index) => ({
        rank: index + 1,
        ...standing,
        S: Number(standing.S.toFixed(6)),
        opponents: standing.opponents.map((id) => opponentNumbers[id] ?? "?"),
      })),
    });
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to calculate standings" },
      { status: 500 }
    );
  }
}
