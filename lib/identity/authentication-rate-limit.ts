import { createHash } from "node:crypto";

export type AuthenticationRateLimitScope =
  | "CHALLENGE_NETWORK"
  | "CHALLENGE_EMAIL"
  | "VERIFY_NETWORK"
  | "VERIFY_SELECTOR"
  | "VERIFY_USER"
  | "BOOTSTRAP_CHALLENGE_NETWORK"
  | "BOOTSTRAP_GRANT"
  | "BOOTSTRAP_COMPLETE_NETWORK"
  | "BOOTSTRAP_COMPLETE_GRANT"
  | "BOOTSTRAP_COMPLETE_SELECTOR"
  | "ACTIVATION_PREVIEW_NETWORK"
  | "ACTIVATION_PREVIEW_CREDENTIAL"
  | "ACTIVATION_ESTABLISHMENT_NETWORK"
  | "ACTIVATION_ESTABLISHMENT_CREDENTIAL"
  | "ACTIVATION_ESTABLISHMENT_EMAIL"
  | "ACTIVATION_COMPLETE_NETWORK"
  | "ACTIVATION_COMPLETE_CREDENTIAL"
  | "ACTIVATION_COMPLETE_SELECTOR"
  | "ACTIVATION_CLAIM_NETWORK"
  | "ACTIVATION_CLAIM_CREDENTIAL"
  | "ACTIVATION_CLAIM_USER"
  | "ACTIVATION_ACCEPT_NETWORK"
  | "ACTIVATION_ACCEPT_CREDENTIAL"
  | "PASSWORD_SIGN_IN_NETWORK"
  | "PASSWORD_SIGN_IN_EMAIL"
  | "PASSWORD_SIGN_IN_USER"
  | "PASSWORD_CHANGE_NETWORK"
  | "PASSWORD_CHANGE_USER";

export type AuthenticationRateLimitResult =
  | { kind: "ALLOWED" }
  | { kind: "DENIED" }
  | { kind: "UNAVAILABLE" };

export interface AuthenticationRateLimiter {
  check(input: {
    keys: readonly string[];
    now: Date;
  }): Promise<AuthenticationRateLimitResult>;
}

export type TrustedNetworkKeyResolver = (request: Request) => string | null;

export function authenticationRateLimitKey(
  scope: AuthenticationRateLimitScope,
  value: string
) {
  if (!value || value.length > 1024) {
    throw new Error("Authentication rate-limit input is invalid.");
  }
  const digest = createHash("sha256")
    .update("numt.auth.rate-limit.v1\0", "ascii")
    .update(scope, "ascii")
    .update("\0", "ascii")
    .update(value, "utf8")
    .digest("base64url");
  return `${scope.toLowerCase()}:${digest}`;
}

export function createAuthenticationRateLimitBoundary(input: {
  environment: "production" | "development" | "test";
  developmentBypass: string | undefined;
}): {
  limiter: AuthenticationRateLimiter;
  trustedNetworkKey: TrustedNetworkKeyResolver;
} {
  const developmentBypass =
    input.environment === "development" &&
    input.developmentBypass === "true";

  if (developmentBypass) {
    return {
      limiter: {
        async check() {
          return { kind: "ALLOWED" };
        },
      },
      trustedNetworkKey() {
        return "development-local";
      },
    };
  }

  return {
    limiter: {
      async check() {
        return { kind: "UNAVAILABLE" };
      },
    },
    trustedNetworkKey() {
      return null;
    },
  };
}
