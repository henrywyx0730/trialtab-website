export async function GET(request: Request) {
  const { handleTeamAccessList } = await import(
    "@/lib/authorization/team-access.server"
  );
  return handleTeamAccessList(request);
}

export async function POST(request: Request) {
  const { handleTeamAccessAdd } = await import(
    "@/lib/authorization/team-access.server"
  );
  return handleTeamAccessAdd(request);
}

export async function DELETE(request: Request) {
  const { handleTeamAccessRemove } = await import(
    "@/lib/authorization/team-access.server"
  );
  return handleTeamAccessRemove(request);
}
