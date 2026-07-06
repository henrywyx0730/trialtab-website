import { prisma } from "@/lib/prisma";

function readCourtroomAllLossPenalty(body: Record<string, unknown>) {
  if ("allLossPenalty" in body) {
    return Boolean(body.allLossPenalty);
  }

  return Boolean(
    body.prosecutionAllLossPenalty || body.defenseAllLossPenalty
  );
}

function hasCourtroomAllLossPenalty(body: Record<string, unknown>) {
  return (
    "allLossPenalty" in body ||
    "prosecutionAllLossPenalty" in body ||
    "defenseAllLossPenalty" in body
  );
}

function readOptionalString(value: unknown) {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed || null;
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
      where: {
        tournamentId,
        isChampionship: false,
      },
      orderBy: [
        { roundNumber: "asc" },
        { room: "asc" },
      ],
    });

    const teams = await prisma.team.findMany({
      where: {
        tournamentId,
      },
    });

    const teamMap = new Map(
      teams.map((team) => [team.id, team])
    );

    const enrichedPairings = pairings.map((pairing) => ({
      ...pairing,
      prosecutionTeam: teamMap.get(pairing.prosecutionId) || null,
      defenseTeam: teamMap.get(pairing.defenseId) || null,
    }));

    return Response.json(enrichedPairings);
  } catch (error) {
    return Response.json(
      { error: "Failed to load pairings" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (!body.tournamentId || !body.roundNumber || !body.prosecutionId || !body.defenseId) {
      return Response.json(
        { error: "Missing tournamentId, roundNumber, prosecutionId, or defenseId" },
        { status: 400 }
      );
    }

    if (body.prosecutionId === body.defenseId) {
      return Response.json(
        { error: "Prosecution and Defense cannot be the same team" },
        { status: 400 }
      );
    }

    const allLossPenalty = readCourtroomAllLossPenalty(body);

    const pairing = await prisma.pairing.create({
      data: {
        tournamentId: body.tournamentId,
        roundNumber: Number(body.roundNumber),
        prosecutionId: body.prosecutionId,
        defenseId: body.defenseId,
        room: body.room || null,
        prosecutionAllLossPenalty: allLossPenalty,
        defenseAllLossPenalty: allLossPenalty,
        isChampionship: Boolean(body.isChampionship),
        presidingJudgeName: readOptionalString(body.presidingJudgeName),
        scoringJudgeNames: readOptionalString(body.scoringJudgeNames),
      },
    });

    return Response.json(pairing);
  } catch (error) {
    return Response.json(
      { error: "Failed to create pairing" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json();

    if (!body.id) {
      return Response.json(
        { error: "Missing pairing id" },
        { status: 400 }
      );
    }

    const allLossPenalty = readCourtroomAllLossPenalty(body);
    const data: Record<string, boolean | string | null> = {};

    if (hasCourtroomAllLossPenalty(body)) {
      data.prosecutionAllLossPenalty = allLossPenalty;
      data.defenseAllLossPenalty = allLossPenalty;
    }

    if ("room" in body) {
      data.room = readOptionalString(body.room);
    }

    if ("presidingJudgeName" in body) {
      data.presidingJudgeName = readOptionalString(body.presidingJudgeName);
    }

    if ("scoringJudgeNames" in body) {
      data.scoringJudgeNames = readOptionalString(body.scoringJudgeNames);
    }

    const pairing = await prisma.pairing.update({
      where: {
        id: body.id,
      },
      data,
    });

    return Response.json(pairing);
  } catch (error) {
    return Response.json(
      { error: "Failed to update pairing" },
      { status: 500 }
    );
  }
}
