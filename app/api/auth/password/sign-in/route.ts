import { handlePasswordSignIn } from "@/lib/identity/password-http.server";

export const runtime = "nodejs";
export const POST = handlePasswordSignIn;
