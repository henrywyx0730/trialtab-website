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
  const { handleTournamentCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTournamentCreation(request);
}
