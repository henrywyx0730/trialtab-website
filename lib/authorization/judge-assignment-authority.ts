export const authoritativeJudgeAssignmentStatuses = [
  "assigned",
  "submitted",
] as const;

export function isAuthoritativeJudgeAssignmentStatus(status: string) {
  return authoritativeJudgeAssignmentStatuses.some(
    (authoritative) => authoritative === status
  );
}
