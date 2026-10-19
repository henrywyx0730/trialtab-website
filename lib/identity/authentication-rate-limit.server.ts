import "server-only";

import { createAuthenticationRateLimitBoundary } from "./authentication-rate-limit";
import { createConfiguredProductionAuthenticationRateLimitBoundary } from "./upstash-authentication-rate-limit";

export function loadAuthenticationRateLimitBoundary(
  environment: NodeJS.ProcessEnv = process.env
) {
  const runtime =
    environment.NODE_ENV === "development"
      ? "development"
      : environment.NODE_ENV === "test"
        ? "test"
        : "production";
  if (
    runtime === "development" &&
    environment.NUMT_AUTH_DEVELOPMENT_RATE_LIMIT_BYPASS === "true"
  ) {
    return createAuthenticationRateLimitBoundary({
      environment: runtime,
      developmentBypass:
        environment.NUMT_AUTH_DEVELOPMENT_RATE_LIMIT_BYPASS,
    });
  }
  return createConfiguredProductionAuthenticationRateLimitBoundary(environment);
}
