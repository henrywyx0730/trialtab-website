import { prisma } from "@/lib/prisma";
import {
  StandingsDataIntegrityError,
  UNSUPPORTED_RANKING_FORMULA_MESSAGE,
  UnsupportedRankingFormulaError,
} from "@/lib/standings";
import { calculateTournamentStandings } from "@/lib/standings/service";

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

    const calculation = calculateTournamentStandings(tournament);

    const opponentNumbers = Object.fromEntries(
      tournament.teams.map((team) => [team.id, team.teamNumber])
    );

    return Response.json({
      tournament: {
        id: tournament.id,
        name: tournament.name,
        rounds: tournament.rounds,
        format: tournament.format,
        rankingFormulaVersion: tournament.rankingFormulaVersion,
      },
      formula: calculation.metadata,
      standings: calculation.standings.map((standing, index) => ({
        rank: index + 1,
        ...standing,
        S:
          calculation.version === "legacy_v1"
            ? Number(standing.S.toFixed(6))
            : standing.S,
        opponents: standing.opponents.map((id) => opponentNumbers[id] ?? "?"),
      })),
    });
  } catch (error) {
    if (error instanceof StandingsDataIntegrityError) {
      return Response.json(
        {
          error: error.message,
          code: "MALFORMED_SUBMITTED_BALLOT",
          ballotId: error.ballotId,
        },
        { status: 422 }
      );
    }

    console.error(error);

    if (error instanceof UnsupportedRankingFormulaError) {
      return Response.json(
        { error: UNSUPPORTED_RANKING_FORMULA_MESSAGE },
        { status: 500 }
      );
    }

    return Response.json(
      { error: "Failed to calculate standings" },
      { status: 500 }
    );
  }
}
