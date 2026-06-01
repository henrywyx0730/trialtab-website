import { prisma } from "@/lib/prisma";

export async function GET() {
  try {
    const tournaments = await prisma.tournament.findMany({
      orderBy: {
        createdAt: "desc",
      },
    });

    return Response.json(tournaments);
  } catch (error) {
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
        format: body.format,
      },
    });

    return Response.json(tournament);
  } catch (error) {
    return Response.json(
      { error: "Failed to create tournament" },
      { status: 500 }
    );
  }
}
