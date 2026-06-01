import { prisma } from "@/lib/prisma";

type RosterAssignmentInput = {
  memberId: string;
  side: "P" | "D";
  role: string;
  witnessSlot: number | null;
};

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const pairingId = searchParams.get("pairingId");
    const teamId = searchParams.get("teamId");
    const side = searchParams.get("side");

    if (!pairingId || !teamId || !side) {
      return Response.json(
        { error: "Missing pairingId, teamId, or side" },
        { status: 400 }
      );
    }

    const assignments = await prisma.roundRoleAssignment.findMany({
      where: {
        pairingId,
        teamId,
        side,
      },
      include: {
        member: true,
      },
      orderBy: [
        { witnessSlot: "asc" },
        { role: "asc" },
      ],
    });

    return Response.json(assignments);
  } catch (error) {
    console.error(error);

    return Response.json(
      { error: "Failed to load roster" },
      { status: 500 }
    );
  }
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
