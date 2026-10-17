export const runtime = "nodejs";

export async function GET(request: Request) {
  const { handleJudgeBallotRead } = await import(
    "@/lib/authorization/judge-ballot-operations.server"
  );
  return handleJudgeBallotRead(request);
}

export async function POST(request: Request) {
  const { handleJudgeBallotCreation } = await import(
    "@/lib/authorization/judge-ballot-operations.server"
  );
  return handleJudgeBallotCreation(request);
}

export async function PATCH(request: Request) {
  const { handleJudgeBallotUpdate } = await import(
    "@/lib/authorization/judge-ballot-operations.server"
  );
  return handleJudgeBallotUpdate(request);
}
