import "server-only";

import { createAuthenticationRateLimitBoundary } from "./authentication-rate-limit";

export function loadAuthenticationRateLimitBoundary(
  environment: NodeJS.ProcessEnv = process.env
) {
  return createAuthenticationRateLimitBoundary({
    environment:
      environment.NODE_ENV === "development"
        ? "development"
        : environment.NODE_ENV === "test"
          ? "test"
          : "production",
    developmentBypass:
      environment.NUMT_AUTH_DEVELOPMENT_RATE_LIMIT_BYPASS,
  });
}
