import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const teamId = searchParams.get("teamId");

    if (!teamId) {
      return Response.json(
        { error: "Missing teamId" },
        { status: 400 }
      );
    }

    const members = await prisma.teamMember.findMany({
      where: {
        teamId,
      },
      orderBy: {
        createdAt: "asc",
      },
    });

    return Response.json(members);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to load team members" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (!body.teamId || !body.name) {
      return Response.json(
        { error: "Missing teamId or name" },
        { status: 400 }
      );
    }

    const member = await prisma.teamMember.create({
      data: {
        teamId: body.teamId,
        name: body.name,
        preferredRole: body.preferredRole || null,
        sidePreference: body.sidePreference || null,
        characterName: body.characterName || null,
        notes: body.notes || null,
      },
    });

    return Response.json(member);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to create team member" },
      { status: 500 }
    );
  }
}
