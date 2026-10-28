export const runtime = "nodejs";

export async function GET(request: Request) {
  const { handleAdminJudgeList } = await import(
    "@/lib/authorization/admin-judge-management.server"
  );
  return handleAdminJudgeList(request);
}

export async function POST(request: Request) {
  const { handleAdminJudgeInvitation } = await import(
    "@/lib/authorization/admin-judge-management.server"
  );
  return handleAdminJudgeInvitation(request);
}

export async function PATCH(request: Request) {
  const { handleAdminJudgeMutation } = await import(
    "@/lib/authorization/admin-judge-management.server"
  );
  return handleAdminJudgeMutation(request);
}
