import { prisma } from "@/lib/prisma";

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

    const pairings = await prisma.pairing.findMany({
      where: { tournamentId, isChampionship: false },
      include: {
        ballots: true,
      },
      orderBy: [
        { roundNumber: "asc" },
        { room: "asc" },
      ],
    });

    const rows: unknown[][] = [
      [
        "round",
        "room",
        "judgeName",
        "prosecutionTeamId",
        "defenseTeamId",
        "prosecutionTotal",
        "defenseTotal",
        "winnerTeamId",
        "margin",
        "ballotId",
      ],
    ];

    for (const pairing of pairings) {
      for (const ballot of pairing.ballots) {
        rows.push([
          pairing.roundNumber,
          pairing.room || "",
          ballot.judgeName,
          pairing.prosecutionId,
          pairing.defenseId,
          ballot.prosecutionTotal ?? "",
          ballot.defenseTotal ?? "",
          ballot.winnerTeamId || "",
          ballot.margin ?? "",
          ballot.id,
        ]);
      }
    }

    const csv = rows
      .map((row) => row.map(csvEscape).join(","))
      .join("\n");

    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="numt-ballots.csv"',
      },
    });
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to export ballots" },
      { status: 500 }
    );
  }
}
