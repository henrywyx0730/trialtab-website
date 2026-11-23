import {
  handlePasswordChange,
  handlePasswordStatus,
} from "@/lib/identity/password-http.server";

export const runtime = "nodejs";
export const GET = handlePasswordStatus;
export const POST = handlePasswordChange;
