export async function GET(request: Request) {
  const { handleChampionshipRead } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleChampionshipRead(request);
}

export async function POST(request: Request) {
  const { handleChampionshipSave } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleChampionshipSave(request);
}

export async function PUT(request: Request) {
  const { handleChampionshipBallotSave } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleChampionshipBallotSave(request);
}

export async function DELETE(request: Request) {
  const { handleChampionshipBallotDeletion } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleChampionshipBallotDeletion(request);
}
