import { handleReadinessRequest } from "@/lib/deployment/health.server";

export const runtime = "nodejs";

export const GET = handleReadinessRequest;
