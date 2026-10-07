export async function GET(request: Request) {
  const { handlePairingList } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handlePairingList(request);
}

export async function POST(request: Request) {
  const { handlePairingCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handlePairingCreation(request);
}

export async function PATCH(request: Request) {
  const { handlePairingUpdate } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handlePairingUpdate(request);
}

export async function DELETE(request: Request) {
  const { handlePairingDeletion } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handlePairingDeletion(request);
}
