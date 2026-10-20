import { authenticationJsonResponse } from "./authentication-http-security";

export function legacyLoginDeploymentResponse(
  environment: Record<string, string | undefined> = process.env
) {
  return environment.NODE_ENV === "production" ||
    environment.TRIALTAB_DEPLOYMENT_RUNTIME === "1"
    ? authenticationJsonResponse({ error: "NOT_FOUND" }, 404)
    : null;
}
