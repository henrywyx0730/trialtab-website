import { prisma } from "@/lib/prisma";

function csvEscape(value: unknown) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

function calculateS(W: number, CS: number, PD: number) {
  return 6 * W + 4 * CS + (2 * PD) / (Math.abs(PD) + 20);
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
      where: { tournamentId },
      include: {
        ballots: true,
      },
    });

    const teamStats = new Map<
      string,
      {
        teamNumber: string;
        teamName: string;
        W: number;
        PD: number;
        opponents: Set<string>;
      }
    >();

    for (const team of teams) {
      teamStats.set(team.id, {
        teamNumber: team.teamNumber,
        teamName: team.name || "",
        W: 0,
        PD: 0,
        opponents: new Set(),
      });
    }

    for (const pairing of pairings) {
      const pStats = teamStats.get(pairing.prosecutionId);
      const dStats = teamStats.get(pairing.defenseId);

      if (!pStats || !dStats) continue;

      pStats.opponents.add(pairing.defenseId);
      dStats.opponents.add(pairing.prosecutionId);

      for (const ballot of pairing.ballots) {
        const pTotal = ballot.prosecutionTotal ?? 0;
        const dTotal = ballot.defenseTotal ?? 0;
        const pMargin = pTotal - dTotal;

        pStats.PD += pMargin;
        dStats.PD -= pMargin;

        if (pTotal > dTotal) {
          pStats.W += 1;
        } else if (dTotal > pTotal) {
          dStats.W += 1;
        }
      }
    }

    const standings = Array.from(teamStats.entries())
      .map(([teamId, stats]) => {
        const CS = Array.from(stats.opponents).reduce((sum, opponentId) => {
          return sum + (teamStats.get(opponentId)?.W ?? 0);
        }, 0);

        const S = calculateS(stats.W, CS, stats.PD);

        return {
          teamId,
          teamNumber: stats.teamNumber,
          teamName: stats.teamName,
          W: stats.W,
          CS,
          PD: stats.PD,
          S,
          opponents: Array.from(stats.opponents)
            .map((opponentId) => teamStats.get(opponentId)?.teamNumber || "")
            .filter(Boolean)
            .join("; "),
        };
      })
      .sort((a, b) => {
        return (
          b.S - a.S ||
          b.W - a.W ||
          b.CS - a.CS ||
          b.PD - a.PD ||
          a.teamNumber.localeCompare(b.teamNumber)
        );
      });

    const rows = [
      ["rank", "teamNumber", "teamName", "W", "CS", "PD", "S", "opponents"],
      ...standings.map((standing, index) => [
        index + 1,
        standing.teamNumber,
        standing.teamName,
        standing.W,
        standing.CS,
        standing.PD,
        standing.S.toFixed(6),
        standing.opponents,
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
