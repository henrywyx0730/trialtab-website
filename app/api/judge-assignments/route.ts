export async function GET(request: Request) {
  const { handleJudgeAssignmentList } = await import(
    "@/lib/authorization/judge-assignment-management.server"
  );
  return handleJudgeAssignmentList(request);
}

export async function POST(request: Request) {
  const { handleJudgeAssignmentCreation } = await import(
    "@/lib/authorization/judge-assignment-management.server"
  );
  return handleJudgeAssignmentCreation(request);
}

export async function DELETE(request: Request) {
  const { handleJudgeAssignmentDeletion } = await import(
    "@/lib/authorization/judge-assignment-management.server"
  );
  return handleJudgeAssignmentDeletion(request);
}

export async function PATCH(request: Request) {
  const { handleJudgeAssignmentReactivation } = await import(
    "@/lib/authorization/judge-assignment-management.server"
  );
  return handleJudgeAssignmentReactivation(request);
}
