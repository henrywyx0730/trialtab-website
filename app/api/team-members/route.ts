export async function GET(request: Request) {
  const { handleTeamMemberList } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleTeamMemberList(request);
}

export async function POST(request: Request) {
  const { handleTeamMemberCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamMemberCreation(request);
}

export async function PATCH(request: Request) {
  const { handleTeamMemberUpdate } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamMemberUpdate(request);
}

export async function DELETE(request: Request) {
  const { handleTeamMemberDeletion } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTeamMemberDeletion(request);
}
