import { handleAuthenticatedActivationClaim } from "@/lib/identity/activation-http.server";

export const runtime = "nodejs";
export const POST = handleAuthenticatedActivationClaim;
