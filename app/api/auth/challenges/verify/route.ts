import { handleAuthenticationChallengeVerification } from "@/lib/identity/authentication-http.server";

export const runtime = "nodejs";
export const POST = handleAuthenticationChallengeVerification;
