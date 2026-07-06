import { prisma } from "@/lib/prisma";

type AwardStanding = {
  category: string;
  studentName: string;
  side: string;
  teamNumber: string;
  teamName: string;
  points: number;
  nominations: number;
};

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
      select: { id: true },
    });

    const pairingIds = pairings.map((pairing) => pairing.id);

    const ballots = await prisma.ballot.findMany({
      where: {
        pairingId: {
          in: pairingIds,
        },
      },
      include: {
        awardNominations: true,
      },
    });

    const teams = await prisma.team.findMany({
      where: { tournamentId },
    });

    const teamMap = new Map(teams.map((team) => [team.id, team]));

    const standingsMap = new Map<string, AwardStanding>();

    for (const ballot of ballots) {
      for (const award of ballot.awardNominations) {
        const key = [
          award.category,
          award.studentName.trim().toLowerCase(),
          award.side,
          award.teamId || "",
        ].join("|");

        const team = award.teamId ? teamMap.get(award.teamId) : null;

        const current =
          standingsMap.get(key) ||
          ({
            category: award.category,
            studentName: award.studentName,
            side: award.side,
            teamNumber: team?.teamNumber || "",
            teamName: team?.name || "",
            points: 0,
            nominations: 0,
          } satisfies AwardStanding);

        current.points += award.points;
        current.nominations += 1;

        standingsMap.set(key, current);
      }
    }

    const standings = Array.from(standingsMap.values()).sort((a, b) => {
      return (
        a.category.localeCompare(b.category) ||
        b.points - a.points ||
        b.nominations - a.nominations ||
        a.studentName.localeCompare(b.studentName)
      );
    });

    return Response.json(standings);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to load awards" },
      { status: 500 }
    );
  }
}
