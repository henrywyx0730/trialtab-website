// ADMIN-only batch export of a round's participant-facing Judge feedback.
// GET: review summary. POST: ZIP of score-free, team-specific PDFs.
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const { handleRoundFeedbackPreview } = await import(
    "@/lib/authorization/round-feedback-export.server"
  );
  return handleRoundFeedbackPreview(request);
}

export async function POST(request: Request) {
  const { handleRoundFeedbackExport } = await import(
    "@/lib/authorization/round-feedback-export.server"
  );
  return handleRoundFeedbackExport(request);
}
