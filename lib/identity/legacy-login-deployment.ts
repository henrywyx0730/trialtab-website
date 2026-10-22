import { authenticationJsonResponse } from "./authentication-http-security";
import {
  hasVercelDeploymentMarkers,
  isVerifiedVercelDeployment,
} from "../deployment/vercel-runtime.mjs";

export function legacyLoginDeploymentResponse(
  environment: Record<string, string | undefined> = process.env
) {
  const vercelDeployment = hasVercelDeploymentMarkers(environment);
  return environment.NODE_ENV === "production" ||
    environment.TRIALTAB_DEPLOYMENT_RUNTIME === "1" ||
    (vercelDeployment && isVerifiedVercelDeployment(environment))
    ? authenticationJsonResponse({ error: "NOT_FOUND" }, 404)
    : null;
}
