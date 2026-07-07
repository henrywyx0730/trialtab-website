import { prisma } from "@/lib/prisma";

type IncomingScore = {
  side: "P" | "D";
  category: string;
  slot: number | null;
  value: number;
  comment?: string | null;
};

type IncomingAward = {
  category: "attorney" | "witness";
  side: "P" | "D";
  rank: number;
  studentName: string;
};

function calculateTotal(scores: IncomingScore[], side: "P" | "D") {
  return scores
    .filter((score) => score.side === side)
    .reduce((sum, score) => sum + Number(score.value ?? 0), 0);
}

function rankPoints(rank: number) {
  if (rank === 1) return 4;
  if (rank === 2) return 3;
  if (rank === 3) return 2;
  if (rank === 4) return 1;
  return 0;
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const ballotId = searchParams.get("id");
    const pairingId = searchParams.get("pairingId");

    if (ballotId) {
      const ballot = await prisma.ballot.findUnique({
        where: {
          id: ballotId,
        },
        include: {
          pairing: true,
          scores: true,
          awardNominations: true,
        },
      });

      if (!ballot) {
        return Response.json(
          { error: "Ballot not found" },
          { status: 404 }
        );
      }

      return Response.json(ballot);
    }

    const ballots = await prisma.ballot.findMany({
      where: pairingId ? { pairingId } : undefined,
      include: {
        pairing: true,
        scores: true,
        awardNominations: true,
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
      value: Number(score.value ?? 0),
      comment: score.comment || null,
    }));

    const prosecutionTotal = calculateTotal(scores, "P");
    const defenseTotal = calculateTotal(scores, "D");
    const margin = Math.abs(prosecutionTotal - defenseTotal);

    const winnerSide =
      prosecutionTotal > defenseTotal
        ? "P"
        : defenseTotal > prosecutionTotal
          ? "D"
          : null;

    const winnerTeamId =
      winnerSide === "P"
        ? pairing.prosecutionId
        : winnerSide === "D"
          ? pairing.defenseId
          : null;

    const awards: IncomingAward[] = Array.isArray(body.awardNominations)
      ? body.awardNominations
          .map((award: IncomingAward) => ({
            category: award.category,
            side: award.side,
            rank: Number(award.rank),
            studentName: String(award.studentName || "").trim(),
          }))
          .filter(
            (award: IncomingAward) =>
              award.studentName &&
              ["attorney", "witness"].includes(award.category) &&
              ["P", "D"].includes(award.side) &&
              award.rank >= 1 &&
              award.rank <= 4
          )
      : [];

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
        awardNominations:
          awards.length > 0
            ? {
                createMany: {
                  data: awards.map((award) => {
                    const bonus = winnerSide && award.side === winnerSide ? 1 : 0;

                    return {
                      teamId:
                        award.side === "P"
                          ? pairing.prosecutionId
                          : pairing.defenseId,
                      studentName: award.studentName,
                      category: award.category,
                      side: award.side,
                      rank: award.rank,
                      points: rankPoints(award.rank) + bonus,
                    };
                  }),
                },
              }
            : undefined,
      },
      include: {
        scores: true,
        awardNominations: true,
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

export async function PATCH(request: Request) {
  try {
    const body = await request.json();

    if (!body.ballotId || !body.judgeName || !Array.isArray(body.scores)) {
      return Response.json(
        { error: "Missing ballotId, judgeName, or scores" },
        { status: 400 }
      );
    }

    const existingBallot = await prisma.ballot.findUnique({
      where: {
        id: body.ballotId,
      },
      include: {
        pairing: true,
      },
    });

    if (!existingBallot) {
      return Response.json(
        { error: "Ballot not found" },
        { status: 404 }
      );
    }

    const pairing = existingBallot.pairing;

    const scores: IncomingScore[] = body.scores.map((score: IncomingScore) => ({
      side: score.side,
      category: score.category,
      slot: score.slot ?? null,
      value: Number(score.value ?? 0),
      comment: score.comment || null,
    }));

    const prosecutionTotal = calculateTotal(scores, "P");
    const defenseTotal = calculateTotal(scores, "D");
    const margin = Math.abs(prosecutionTotal - defenseTotal);

    const winnerSide =
      prosecutionTotal > defenseTotal
        ? "P"
        : defenseTotal > prosecutionTotal
          ? "D"
          : null;

    const winnerTeamId =
      winnerSide === "P"
        ? pairing.prosecutionId
        : winnerSide === "D"
          ? pairing.defenseId
          : null;

    const awards: IncomingAward[] = Array.isArray(body.awardNominations)
      ? body.awardNominations
          .map((award: IncomingAward) => ({
            category: award.category,
            side: award.side,
            rank: Number(award.rank),
            studentName: String(award.studentName || "").trim(),
          }))
          .filter(
            (award: IncomingAward) =>
              award.studentName &&
              ["attorney", "witness"].includes(award.category) &&
              ["P", "D"].includes(award.side) &&
              award.rank >= 1 &&
              award.rank <= 4
          )
      : [];

    const ballot = await prisma.$transaction(async (tx) => {
      await tx.score.deleteMany({
        where: {
          ballotId: body.ballotId,
        },
      });

      await tx.awardNomination.deleteMany({
        where: {
          ballotId: body.ballotId,
        },
      });

      return tx.ballot.update({
        where: {
          id: body.ballotId,
        },
        data: {
          judgeName: body.judgeName,
          prosecutionTotal,
          defenseTotal,
          winnerTeamId,
          margin,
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
          awardNominations:
            awards.length > 0
              ? {
                  createMany: {
                    data: awards.map((award) => {
                      const bonus =
                        winnerSide && award.side === winnerSide ? 1 : 0;

                      return {
                        teamId:
                          award.side === "P"
                            ? pairing.prosecutionId
                            : pairing.defenseId,
                        studentName: award.studentName,
                        category: award.category,
                        side: award.side,
                        rank: award.rank,
                        points: rankPoints(award.rank) + bonus,
                      };
                    }),
                  },
                }
              : undefined,
        },
        include: {
          scores: true,
          awardNominations: true,
        },
      });
    });

    return Response.json(ballot);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to update ballot" },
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
