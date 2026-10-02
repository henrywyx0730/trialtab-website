import { handleAuthenticationContextRequest } from "@/lib/identity/authentication-http.server";

export const runtime = "nodejs";
export const GET = handleAuthenticationContextRequest;
