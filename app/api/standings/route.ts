import { prisma } from "@/lib/prisma";

type Standing = {
  teamId: string;
  teamNumber: string;
  teamName: string | null;
  W: number;
  CS: number;
  PD: number;
  S: number;
  opponents: string[];
};

function pdComponent(PD: number) {
  // Stable version: keeps the PD term between -1 and 1.
  // If NUMT final rulebook uses a different exact formula, only change this function.
  return PD / (Math.abs(PD) + 20);
}

function compositeScore(W: number, CS: number, PD: number) {
  const a = 6;
  const b = 4;
  const c = 2;

  return a * W + b * CS + c * pdComponent(PD);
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

    const standingsMap = new Map<string, Standing>();

    for (const team of tournament.teams) {
      standingsMap.set(team.id, {
        teamId: team.id,
        teamNumber: team.teamNumber,
        teamName: team.name,
        W: 0,
        CS: 0,
        PD: 0,
        S: 0,
        opponents: [],
      });
    }

    for (const pairing of tournament.pairings) {
      const pStanding = standingsMap.get(pairing.prosecutionId);
      const dStanding = standingsMap.get(pairing.defenseId);

      if (!pStanding || !dStanding) continue;

      if (!pStanding.opponents.includes(pairing.defenseId)) {
        pStanding.opponents.push(pairing.defenseId);
      }

      if (!dStanding.opponents.includes(pairing.prosecutionId)) {
        dStanding.opponents.push(pairing.prosecutionId);
      }

      for (const ballot of pairing.ballots) {
        const pTotal = ballot.prosecutionTotal ?? 0;
        const dTotal = ballot.defenseTotal ?? 0;
        const margin = Math.abs(pTotal - dTotal);

        if (pTotal > dTotal) {
          pStanding.W += 1;
          pStanding.PD += margin;
          dStanding.PD -= margin;
        } else if (dTotal > pTotal) {
          dStanding.W += 1;
          dStanding.PD += margin;
          pStanding.PD -= margin;
        }
      }
    }

    for (const standing of standingsMap.values()) {
      standing.CS = standing.opponents.reduce((sum, opponentId) => {
        return sum + (standingsMap.get(opponentId)?.W ?? 0);
      }, 0);

      standing.S = compositeScore(standing.W, standing.CS, standing.PD);
    }

    const standings = Array.from(standingsMap.values()).sort((a, b) => {
      if (b.S !== a.S) return b.S - a.S;
      if (b.W !== a.W) return b.W - a.W;
      if (b.CS !== a.CS) return b.CS - a.CS;
      if (b.PD !== a.PD) return b.PD - a.PD;
      return a.teamNumber.localeCompare(b.teamNumber);
    });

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
        S: Number(standing.S.toFixed(3)),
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
