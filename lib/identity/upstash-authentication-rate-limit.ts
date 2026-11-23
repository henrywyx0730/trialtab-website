import { resolveApplicationModeConfiguration } from "@/lib/application-mode";

import {
  createAuthenticationRateLimitBoundary,
  type AuthenticationRateLimiter,
  type AuthenticationRateLimitScope,
  type TrustedNetworkKeyResolver,
} from "./authentication-rate-limit";
import {
  createCloudflareTrustedNetworkKeyResolver,
  createVercelTrustedNetworkKeyResolver,
} from "./trusted-proxy-network";
import {
  hasVercelDeploymentMarkers,
  isVerifiedVercelDeployment,
} from "../deployment/vercel-runtime.mjs";

type RateLimitPolicy = Readonly<{ limit: number; windowMs: number }>;

const TEN_MINUTES_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 1_500;
const HASHED_KEY_PATTERN = /^([a-z_]+):([A-Za-z0-9_-]{43})$/;
const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9:_-]{2,95}$/;

export const AUTHENTICATION_RATE_LIMIT_POLICIES = {
  CHALLENGE_NETWORK: { limit: 30, windowMs: TEN_MINUTES_MS },
  CHALLENGE_EMAIL: { limit: 5, windowMs: TEN_MINUTES_MS },
  VERIFY_NETWORK: { limit: 60, windowMs: TEN_MINUTES_MS },
  VERIFY_SELECTOR: { limit: 10, windowMs: TEN_MINUTES_MS },
  VERIFY_USER: { limit: 20, windowMs: TEN_MINUTES_MS },
  BOOTSTRAP_CHALLENGE_NETWORK: { limit: 10, windowMs: TEN_MINUTES_MS },
  BOOTSTRAP_GRANT: { limit: 5, windowMs: TEN_MINUTES_MS },
  BOOTSTRAP_COMPLETE_NETWORK: { limit: 10, windowMs: TEN_MINUTES_MS },
  BOOTSTRAP_COMPLETE_GRANT: { limit: 5, windowMs: TEN_MINUTES_MS },
  BOOTSTRAP_COMPLETE_SELECTOR: { limit: 10, windowMs: TEN_MINUTES_MS },
  ACTIVATION_PREVIEW_NETWORK: { limit: 60, windowMs: TEN_MINUTES_MS },
  ACTIVATION_PREVIEW_CREDENTIAL: { limit: 20, windowMs: TEN_MINUTES_MS },
  ACTIVATION_ESTABLISHMENT_NETWORK: { limit: 30, windowMs: TEN_MINUTES_MS },
  ACTIVATION_ESTABLISHMENT_CREDENTIAL: { limit: 5, windowMs: TEN_MINUTES_MS },
  ACTIVATION_ESTABLISHMENT_EMAIL: { limit: 5, windowMs: TEN_MINUTES_MS },
  ACTIVATION_COMPLETE_NETWORK: { limit: 30, windowMs: TEN_MINUTES_MS },
  ACTIVATION_COMPLETE_CREDENTIAL: { limit: 10, windowMs: TEN_MINUTES_MS },
  ACTIVATION_COMPLETE_SELECTOR: { limit: 10, windowMs: TEN_MINUTES_MS },
  ACTIVATION_CLAIM_NETWORK: { limit: 30, windowMs: TEN_MINUTES_MS },
  ACTIVATION_CLAIM_CREDENTIAL: { limit: 10, windowMs: TEN_MINUTES_MS },
  ACTIVATION_CLAIM_USER: { limit: 10, windowMs: TEN_MINUTES_MS },
  ACTIVATION_ACCEPT_NETWORK: { limit: 30, windowMs: TEN_MINUTES_MS },
  ACTIVATION_ACCEPT_CREDENTIAL: { limit: 10, windowMs: TEN_MINUTES_MS },
  // Password guessing is bounded per network, per email and per account; the email-code path
  // has its own limits, so a locked-out password never blocks email-code sign-in.
  PASSWORD_SIGN_IN_NETWORK: { limit: 30, windowMs: TEN_MINUTES_MS },
  PASSWORD_SIGN_IN_EMAIL: { limit: 8, windowMs: TEN_MINUTES_MS },
  PASSWORD_SIGN_IN_USER: { limit: 10, windowMs: TEN_MINUTES_MS },
  PASSWORD_CHANGE_NETWORK: { limit: 20, windowMs: TEN_MINUTES_MS },
  PASSWORD_CHANGE_USER: { limit: 8, windowMs: TEN_MINUTES_MS },
} as const satisfies Record<AuthenticationRateLimitScope, RateLimitPolicy>;

const ATOMIC_RATE_LIMIT_SCRIPT = `
local denied = 0
for index, key in ipairs(KEYS) do
  local limit = tonumber(ARGV[((index - 1) * 2) + 1])
  local window_ms = tonumber(ARGV[((index - 1) * 2) + 2])
  local count = redis.call("INCR", key)
  if count == 1 then
    redis.call("PEXPIRE", key, window_ms)
  end
  if count > limit then
    denied = 1
  end
end
if denied == 1 then
  return 0
end
return 1
`.trim();

export type AuthenticationRateLimitFetch = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

function unavailableBoundary(): {
  limiter: AuthenticationRateLimiter;
  trustedNetworkKey: TrustedNetworkKeyResolver;
} {
  return createAuthenticationRateLimitBoundary({
    environment: "production",
    developmentBypass: undefined,
  });
}

function validateRestUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  ) {
    throw new Error("Redis rate-limit configuration is invalid.");
  }
  return url.origin;
}

function validateToken(value: string) {
  if (!value || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Redis rate-limit configuration is invalid.");
  }
  return value;
}

function validateNamespace(value: string) {
  if (!NAMESPACE_PATTERN.test(value)) {
    throw new Error("Redis rate-limit configuration is invalid.");
  }
  return value;
}

function policyForKey(key: string) {
  const match = HASHED_KEY_PATTERN.exec(key);
  if (!match) return null;
  const scope = Object.keys(AUTHENTICATION_RATE_LIMIT_POLICIES).find(
    (candidate) => candidate.toLowerCase() === match[1]
  ) as AuthenticationRateLimitScope | undefined;
  return scope ? AUTHENTICATION_RATE_LIMIT_POLICIES[scope] : null;
}

export function createUpstashAuthenticationRateLimiter(input: {
  restUrl: string;
  token: string;
  namespace: string;
  fetchImplementation?: AuthenticationRateLimitFetch;
  timeoutMs?: number;
}): AuthenticationRateLimiter {
  const restUrl = validateRestUrl(input.restUrl);
  const token = validateToken(input.token);
  const namespace = validateNamespace(input.namespace);
  const fetchImplementation = input.fetchImplementation ?? fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) {
    throw new Error("Redis rate-limit configuration is invalid.");
  }

  return {
    async check({ keys, now }) {
      if (!Number.isFinite(now.getTime())) return { kind: "UNAVAILABLE" };

      const uniqueKeys = [...new Set(keys)];
      if (!uniqueKeys.length || uniqueKeys.length > 8) {
        return { kind: "UNAVAILABLE" };
      }
      const policies = uniqueKeys.map(policyForKey);
      if (policies.some((policy) => !policy)) {
        return { kind: "UNAVAILABLE" };
      }

      const redisKeys = uniqueKeys.map((key) => `${namespace}:${key}`);
      const arguments_ = policies.flatMap((policy) => [
        String(policy!.limit),
        String(policy!.windowMs),
      ]);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImplementation(restUrl, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify([
            "EVAL",
            ATOMIC_RATE_LIMIT_SCRIPT,
            String(redisKeys.length),
            ...redisKeys,
            ...arguments_,
          ]),
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return { kind: "UNAVAILABLE" };

        const body: unknown = await response.json();
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).length !== 1 ||
          !("result" in body) ||
          (body.result !== 0 && body.result !== 1)
        ) {
          return { kind: "UNAVAILABLE" };
        }
        return body.result === 1 ? { kind: "ALLOWED" } : { kind: "DENIED" };
      } catch {
        return { kind: "UNAVAILABLE" };
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

export function createConfiguredProductionAuthenticationRateLimitBoundary(
  environment: Record<string, string | undefined>,
  fetchImplementation: AuthenticationRateLimitFetch = fetch
): {
  limiter: AuthenticationRateLimiter;
  trustedNetworkKey: TrustedNetworkKeyResolver;
} {
  try {
    const restUrl = environment.NUMT_AUTH_REDIS_REST_URL;
    const token = environment.NUMT_AUTH_REDIS_REST_TOKEN;
    const namespace = environment.NUMT_AUTH_RATE_LIMIT_NAMESPACE;
    const proxySecret = environment.NUMT_AUTH_TRUSTED_PROXY_SECRET;
    const provider =
      environment.NUMT_AUTH_TRUSTED_NETWORK_PROVIDER ??
      (proxySecret ? "cloudflare" : undefined);
    if (!restUrl || !token || !namespace || !provider) {
      return unavailableBoundary();
    }
    if (
      hasVercelDeploymentMarkers(environment) &&
      (provider !== "vercel" || !isVerifiedVercelDeployment(environment))
    ) {
      return unavailableBoundary();
    }
    // Official and Beta must never share rate-limit state, so a deployed
    // namespace must end with the deployment's own mode.
    if (
      hasVercelDeploymentMarkers(environment) &&
      !namespace.endsWith(`:${resolveApplicationModeConfiguration(environment).mode}`)
    ) {
      return unavailableBoundary();
    }
    let trustedNetworkKey: TrustedNetworkKeyResolver;
    if (provider === "vercel") {
      if (!isVerifiedVercelDeployment(environment)) return unavailableBoundary();
      trustedNetworkKey = createVercelTrustedNetworkKeyResolver();
    } else if (provider === "cloudflare" && proxySecret) {
      trustedNetworkKey = createCloudflareTrustedNetworkKeyResolver({
        proxySecret,
      });
    } else {
      return unavailableBoundary();
    }
    return {
      limiter: createUpstashAuthenticationRateLimiter({
        restUrl,
        token,
        namespace,
        fetchImplementation,
      }),
      trustedNetworkKey,
    };
  } catch {
    return unavailableBoundary();
  }
}
