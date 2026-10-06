import { prisma } from "@/lib/prisma";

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
  const { handleBallotCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleBallotCreation(request);
}

export async function PATCH(request: Request) {
  const { handleBallotUpdate } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleBallotUpdate(request);
}

export async function DELETE(request: Request) {
  const { handleBallotDeletion } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleBallotDeletion(request);
}
