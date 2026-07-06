import { prisma } from "@/lib/prisma";
import { calculateStandings } from "@/lib/standings";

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

    const teams = await prisma.team.findMany({
      where: { tournamentId },
      orderBy: {
        teamNumber: "asc",
      },
    });

    const pairings = await prisma.pairing.findMany({
      where: { tournamentId, isChampionship: false },
      include: {
        ballots: true,
      },
    });

    const standings = calculateStandings(teams, pairings);

    const teamNumbers = Object.fromEntries(
      teams.map((team) => [team.id, team.teamNumber])
    );

    const rows = [
      [
        "rank",
        "teamNumber",
        "teamName",
        "rankingWins",
        "rawWins",
        "allLossPenaltyCount",
        "rawLosses",
        "PD",
        "CS",
        "S",
        "opponents",
      ],
      ...standings.map((standing, index) => [
        index + 1,
        standing.teamNumber,
        standing.teamName || "",
        standing.rankingWins,
        standing.rawWins,
        standing.allLossPenaltyCount,
        standing.rawLosses,
        standing.PD,
        standing.CS,
        standing.S.toFixed(6),
        standing.opponents
          .map((opponentId) => teamNumbers[opponentId] || "")
          .filter(Boolean)
          .join("; "),
      ]),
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
    console.error(error);

    return Response.json(
      { error: "Failed to export standings" },
      { status: 500 }
    );
  }
}
