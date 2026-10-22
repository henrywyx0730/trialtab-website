import { legacyLoginDeploymentResponse } from "@/lib/identity/legacy-login-deployment";

export async function POST(request: Request) {
  const deploymentResponse = legacyLoginDeploymentResponse();
  if (deploymentResponse) return deploymentResponse;

  try {
    const { prisma } = await import("@/lib/prisma.server");
    const body = await request.json();
    const accessCode = String(body.accessCode || "").trim();

    if (!accessCode) {
      return Response.json(
        { error: "Missing access code" },
        { status: 400 }
      );
    }

    const account = await prisma.userAccount.findFirst({
      where: {
        accessCode,
      },
    });

    if (!account) {
      return Response.json(
        { error: "Invalid access code" },
        { status: 401 }
      );
    }

    let redirectTo = "/login";

    if (account.role === "ADMIN") {
      redirectTo = "/admin";
    }

    if (account.role === "JUDGE") {
      redirectTo = "/judge";
    }

    if (account.role === "TEAM") {
      redirectTo = "/team";
    }

    return Response.json({
      id: account.id,
      role: account.role,
      name: account.name,
      email: account.email,
      tournamentId: account.tournamentId,
      teamId: account.teamId,
      judgeId: account.judgeId,
      redirectTo,
    });
  } catch {
    return Response.json(
      { error: "Failed to log in" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
