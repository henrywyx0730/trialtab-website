import { prisma } from "@/lib/prisma";

type RosterAssignmentInput = {
  memberId: string;
  side: "P" | "D";
  role: string;
  witnessSlot: number | null;
};

export async function GET(request: Request) {
  const { handleRosterRead } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleRosterRead(request);
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (!body.pairingId || !body.teamId || !body.side || !Array.isArray(body.assignments)) {
      return Response.json(
        { error: "Missing pairingId, teamId, side, or assignments" },
        { status: 400 }
      );
    }

    await prisma.roundRoleAssignment.deleteMany({
      where: {
        pairingId: body.pairingId,
        teamId: body.teamId,
        side: body.side,
      },
    });

    const cleanAssignments = body.assignments
      .filter((assignment: RosterAssignmentInput) => assignment.memberId)
      .map((assignment: RosterAssignmentInput) => ({
        pairingId: body.pairingId,
        teamId: body.teamId,
        memberId: assignment.memberId,
        side: assignment.side,
        role: assignment.role,
        witnessSlot: assignment.witnessSlot,
      }));

    if (cleanAssignments.length > 0) {
      await prisma.roundRoleAssignment.createMany({
        data: cleanAssignments,
      });
    }

    const saved = await prisma.roundRoleAssignment.findMany({
      where: {
        pairingId: body.pairingId,
        teamId: body.teamId,
        side: body.side,
      },
      include: {
        member: true,
      },
    });

    return Response.json(saved);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to save roster" },
      { status: 500 }
    );
  }
}
