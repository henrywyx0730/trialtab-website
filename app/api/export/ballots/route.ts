export async function GET(request: Request) {
  const { handleBallotExport } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleBallotExport(request);
}
