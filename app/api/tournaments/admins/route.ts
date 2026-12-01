export const runtime = "nodejs";

export async function GET(request: Request) {
  const { handleTournamentAdminsList } = await import(
    "@/lib/authorization/tournament-admins.server"
  );
  return handleTournamentAdminsList(request);
}

export async function POST(request: Request) {
  const { handleTournamentAdminAdd } = await import(
    "@/lib/authorization/tournament-admins.server"
  );
  return handleTournamentAdminAdd(request);
}

export async function DELETE(request: Request) {
  const { handleTournamentAdminRemove } = await import(
    "@/lib/authorization/tournament-admins.server"
  );
  return handleTournamentAdminRemove(request);
}
