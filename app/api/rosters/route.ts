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

// One role at a time: assigned Judges (from their Ballot) and tournament ADMINs.
export async function PATCH(request: Request) {
  const { handleRosterRoleSave } = await import(
    "@/lib/authorization/roster-mutations.server"
  );
  return handleRosterRoleSave(request);
}
