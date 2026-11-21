// ADMIN-only, comments-only source for participant-facing Judge feedback.
// Never returns score values, totals, results, or award nominations.
export async function GET(request: Request) {
  const { handleBallotFeedbackRead } = await import(
    "@/lib/authorization/protected-tournament-reads.server"
  );
  return handleBallotFeedbackRead(request);
}
