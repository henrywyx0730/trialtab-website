export async function GET(request: Request) {
  const { handleTeamRosterRead } = await import(
    "@/lib/authorization/team-roster-management.server"
  );
  return handleTeamRosterRead(request);
}
