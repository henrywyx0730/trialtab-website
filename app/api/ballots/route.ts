import { prisma } from "@/lib/prisma";

type IncomingScore = {
  side: "P" | "D";
  category: string;
  slot: number | null;
  value: number;
  comment?: string | null;
};

function calculateTotal(scores: IncomingScore[], side: "P" | "D") {
  return scores
    .filter((score) => score.side === side)
    .reduce((sum, score) => sum + Number(score.value || 0), 0);
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const pairingId = searchParams.get("pairingId");

    const ballots = await prisma.ballot.findMany({
      where: pairingId ? { pairingId } : undefined,
      include: {
        pairing: true,
        scores: true,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    return Response.json(ballots);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to load ballots" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (!body.pairingId || !body.judgeName || !Array.isArray(body.scores)) {
      return Response.json(
        { error: "Missing pairingId, judgeName, or scores" },
        { status: 400 }
      );
    }

    const pairing = await prisma.pairing.findUnique({
      where: {
        id: body.pairingId,
      },
    });

    if (!pairing) {
      return Response.json(
        { error: "Pairing not found" },
        { status: 404 }
      );
    }

    const scores: IncomingScore[] = body.scores.map((score: IncomingScore) => ({
      side: score.side,
      category: score.category,
      slot: score.slot ?? null,
      value: Number(score.value || 0),
      comment: score.comment || null,
    }));

    const prosecutionTotal = calculateTotal(scores, "P");
    const defenseTotal = calculateTotal(scores, "D");
    const margin = Math.abs(prosecutionTotal - defenseTotal);

    const winnerTeamId =
      prosecutionTotal > defenseTotal
        ? pairing.prosecutionId
        : defenseTotal > prosecutionTotal
          ? pairing.defenseId
          : null;

    const ballot = await prisma.ballot.create({
      data: {
        pairingId: body.pairingId,
        judgeName: body.judgeName,
        prosecutionTotal,
        defenseTotal,
        winnerTeamId,
        margin,
        generalComments: null,
        submitted: true,
        scores: {
          createMany: {
            data: scores.map((score) => ({
              side: score.side,
              category: score.category,
              slot: score.slot,
              value: score.value,
              comment: score.comment || null,
            })),
          },
        },
      },
      include: {
        scores: true,
      },
    });

    return Response.json(ballot);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to save ballot" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const ballotId = searchParams.get("id");

    if (!ballotId) {
      return Response.json(
        { error: "Missing ballot id" },
        { status: 400 }
      );
    }

    await prisma.score.deleteMany({
      where: {
        ballotId,
      },
    });

    await prisma.awardNomination.deleteMany({
      where: {
        ballotId,
      },
    });

    await prisma.ballot.delete({
      where: {
        id: ballotId,
      },
    });

    return Response.json({ ok: true });
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to delete ballot" },
      { status: 500 }
    );
  }
}
