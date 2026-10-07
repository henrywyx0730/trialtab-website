export async function GET(request: Request) {
  const { handleStandingsExport } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleStandingsExport(request);
}
