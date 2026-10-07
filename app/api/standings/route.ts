export async function GET(request: Request) {
  const { handleStandingsRead } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleStandingsRead(request);
}
