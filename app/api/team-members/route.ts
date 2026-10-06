import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const teamId = searchParams.get("teamId");

    const members = await prisma.teamMember.findMany({
      where: teamId ? { teamId } : undefined,
      orderBy: {
        name: "asc",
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
  const { handleTeamMemberCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamMemberCreation(request);
}
