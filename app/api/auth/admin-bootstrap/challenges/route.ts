import { handleAdminBootstrapChallengeRequest } from "@/lib/identity/admin-bootstrap-http.server";

export const runtime = "nodejs";
export const POST = handleAdminBootstrapChallengeRequest;
