import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

import type { TrustedNetworkKeyResolver } from "./authentication-rate-limit";

const PROXY_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const IPV4_OCTET_PATTERN = /^(0|[1-9]\d{0,2})$/;

function isValidProxySecret(secret: string) {
  return (
    PROXY_SECRET_PATTERN.test(secret) &&
    Buffer.from(secret, "base64url").length === 32
  );
}

function secretsMatch(expected: string, presented: string) {
  if (!presented || presented.length > 256 || presented.includes(",")) {
    return false;
  }
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const presentedDigest = createHash("sha256")
    .update(presented, "utf8")
    .digest();
  return timingSafeEqual(expectedDigest, presentedDigest);
}

export function canonicalizeClientIpAddress(value: string) {
  if (
    !value ||
    value.length > 64 ||
    value.trim() !== value ||
    /[\u0000-\u0020,\[\]%]/.test(value)
  ) {
    return null;
  }

  const version = isIP(value);
  if (version === 4) {
    const octets = value.split(".");
    if (
      octets.length !== 4 ||
      octets.some(
        (octet) =>
          !IPV4_OCTET_PATTERN.test(octet) || Number.parseInt(octet, 10) > 255
      )
    ) {
      return null;
    }
    return octets.join(".");
  }

  if (version === 6) {
    try {
      const hostname = new URL(`http://[${value}]/`).hostname;
      if (!hostname.startsWith("[") || !hostname.endsWith("]")) return null;
      return hostname.slice(1, -1).toLowerCase();
    } catch {
      return null;
    }
  }

  return null;
}

export function createCloudflareTrustedNetworkKeyResolver(input: {
  proxySecret: string;
}): TrustedNetworkKeyResolver {
  if (!isValidProxySecret(input.proxySecret)) {
    throw new Error("Trusted proxy configuration is invalid.");
  }

  return (request) => {
    const presentedSecret = request.headers.get("x-trialtab-proxy-secret");
    if (
      !presentedSecret ||
      !secretsMatch(input.proxySecret, presentedSecret)
    ) {
      return null;
    }

    const connectingIp = request.headers.get("cf-connecting-ip");
    return connectingIp ? canonicalizeClientIpAddress(connectingIp) : null;
  };
}

export function createVercelTrustedNetworkKeyResolver(): TrustedNetworkKeyResolver {
  return (request) => {
    const forwardedFor = request.headers.get("x-vercel-forwarded-for");
    return forwardedFor ? canonicalizeClientIpAddress(forwardedFor) : null;
  };
}
