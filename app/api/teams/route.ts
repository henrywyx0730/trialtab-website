export async function GET(request: Request) {
  const { handleTeamList } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleTeamList(request);
}

export async function POST(request: Request) {
  const { handleTeamCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamCreation(request);
}

export async function PATCH(request: Request) {
  const { handleTeamUpdate } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamUpdate(request);
}
