import { prisma } from "@/lib/prisma";
import { getRankingFormulaMetadata } from "@/lib/standings/metadata";

export async function GET() {
  try {
    const tournaments = await prisma.tournament.findMany({
      orderBy: {
        createdAt: "desc",
      },
    });

    return Response.json(
      tournaments.map((tournament) => ({
        ...tournament,
        formula: getRankingFormulaMetadata(tournament.rankingFormulaVersion),
      }))
    );
  } catch {
    return Response.json(
      { error: "Failed to load tournaments" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    const tournament = await prisma.tournament.create({
      data: {
        name: body.name,
        rounds: Number(body.rounds),
        format: "4v4",
        rankingFormulaVersion: "opponent_adjusted_v2",
      },
    });

    return Response.json({
      ...tournament,
      formula: getRankingFormulaMetadata(tournament.rankingFormulaVersion),
    });
  } catch {
    return Response.json(
      { error: "Failed to create tournament" },
      { status: 500 }
    );
  }
}
