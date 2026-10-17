export async function GET(request: Request) {
  const { handleBallotRead } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleBallotRead(request);
}

export async function POST(request: Request) {
  const { handleBallotCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleBallotCreation(request);
}

export async function PATCH(request: Request) {
  const { handleBallotUpdate } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleBallotUpdate(request);
}

export async function PUT(request: Request) {
  const { handleBallotReopen } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleBallotReopen(request);
}

export async function DELETE(request: Request) {
  const { handleBallotDeletion } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleBallotDeletion(request);
}
