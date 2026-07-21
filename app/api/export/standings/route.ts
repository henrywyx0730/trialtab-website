import { prisma } from "@/lib/prisma";
import {
  StandingsDataIntegrityError,
  UNSUPPORTED_RANKING_FORMULA_MESSAGE,
  UnsupportedRankingFormulaError,
} from "@/lib/standings";
import { calculateTournamentStandings } from "@/lib/standings/service";

function csvEscape(value: unknown) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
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

    const tournament = await prisma.tournament.findUnique({
      where: { id: tournamentId },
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
    const teamNumbers = Object.fromEntries(
      tournament.teams.map((team) => [team.id, team.teamNumber])
    );
    const metricHeaders = calculation.metadata.usesCS
      ? ["PD", "CS", "S"]
      : ["OAP", "PD", "S"];
    const rows = [
      [
        "rank",
        "teamNumber",
        "teamName",
        "rankingFormulaVersion",
        "rankingWins",
        "rawWins",
        "allLossPenaltyCount",
        "rawLosses",
        ...metricHeaders,
        "opponents",
      ],
      ...calculation.standings.map((standing, index) => {
        const metrics = calculation.metadata.usesCS
          ? [
              standing.PD,
              "CS" in standing ? standing.CS : "",
              standing.S.toFixed(6),
            ]
          : ["OAP" in standing ? standing.OAP : "", standing.PD, standing.S];

        return [
          index + 1,
          standing.teamNumber,
          standing.teamName || "",
          calculation.version,
          standing.rankingWins,
          standing.rawWins,
          standing.allLossPenaltyCount,
          standing.rawLosses,
          ...metrics,
          standing.opponents
            .map((opponentId) => teamNumbers[opponentId] || "")
            .filter(Boolean)
            .join("; "),
        ];
      }),
    ];
    const csv = rows
      .map((row) => row.map(csvEscape).join(","))
      .join("\n");

    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="numt-standings.csv"',
      },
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
      { error: "Failed to export standings" },
      { status: 500 }
    );
  }
}
