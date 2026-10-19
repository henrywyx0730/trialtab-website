import { handleLivenessRequest } from "@/lib/deployment/health";

export const runtime = "nodejs";

export function GET() {
  return handleLivenessRequest();
}
