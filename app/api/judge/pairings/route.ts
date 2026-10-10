export const runtime = "nodejs";

export async function GET(request: Request) {
  const { handleJudgePairingRead } = await import(
    "@/lib/authorization/judge-pairing-reads.server"
  );
  return handleJudgePairingRead(request);
}
