export async function GET(request: Request) {
  const { handleTournamentList } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleTournamentList(request);
}

export async function POST(request: Request) {
  const { handleTournamentCreation } = await import(
    "@/lib/authorization/critical-admin-mutations.server"
  );
  return handleTournamentCreation(request);
}
