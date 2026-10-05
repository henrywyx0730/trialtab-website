import { handleAccountEstablishmentChallengeRequest } from "@/lib/identity/activation-http.server";

export const runtime = "nodejs";
export const POST = handleAccountEstablishmentChallengeRequest;
