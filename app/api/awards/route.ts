export async function GET(request: Request) {
  const { handleAwardsRead } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleAwardsRead(request);
}
