export async function POST(request: Request) {
  const { handleTeamRosterImport } = await import(
    "@/lib/authorization/team-roster-management.server"
  );
  return handleTeamRosterImport(request);
}
