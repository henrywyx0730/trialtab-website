export const runtime = "nodejs";

export async function GET(request: Request) {
  const { handleJudgePreferencesRead } = await import(
    "@/lib/authorization/judge-preferences.server"
  );
  return handleJudgePreferencesRead(request);
}

export async function PUT(request: Request) {
  const { handleJudgePreferencesUpdate } = await import(
    "@/lib/authorization/judge-preferences.server"
  );
  return handleJudgePreferencesUpdate(request);
}
