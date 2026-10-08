export async function GET(request: Request) {
  const { handleRosterRead } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleRosterRead(request);
}

export async function POST(request: Request) {
  const { handleRosterSave } = await import(
    "@/lib/authorization/roster-mutations.server"
  );
  return handleRosterSave(request);
}
