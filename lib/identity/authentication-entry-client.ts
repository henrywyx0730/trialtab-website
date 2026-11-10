import {
  authenticatedMutationFetch,
  fetchAuthenticationContext,
  type BrowserFetch,
} from "./authenticated-fetch";
import { forgetRecentAccessResults } from "./recent-access-results";

const SELECTOR_PATTERN = /^[A-Za-z0-9_-]{22}$/;

type JsonObject = Record<string, unknown>;

export type AuthenticationContext = Readonly<{
  user: Readonly<{ id: string }>;
  csrfToken: string;
}>;

export type SignInCodeRequestResult =
  | Readonly<{ kind: "ACCEPTED"; selector: string }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type SignInVerificationResult =
  | Readonly<{ kind: "VERIFIED" }>
  | Readonly<{ kind: "INVALID_OR_EXPIRED" }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AuthenticationContextResult =
  | Readonly<{ kind: "AUTHENTICATED"; context: AuthenticationContext }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type LogoutResult =
  | Readonly<{ kind: "SIGNED_OUT" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonObject(response: Response) {
  try {
    const value: unknown = await response.json();
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function sameOriginJsonPost(
  path: string,
  body: JsonObject,
  fetchImplementation: BrowserFetch
) {
  return fetchImplementation(path, {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function requestSignInCode(
  email: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<SignInCodeRequestResult> {
  try {
    const response = await sameOriginJsonPost(
      "/api/auth/challenges",
      { email },
      fetchImplementation
    );
    if (response.status === 429) return { kind: "RATE_LIMITED" };
    if (response.status !== 202) return { kind: "UNAVAILABLE" };

    const body = await readJsonObject(response);
    if (
      !body ||
      body.ok !== true ||
      typeof body.selector !== "string" ||
      !SELECTOR_PATTERN.test(body.selector) ||
      Object.keys(body).length !== 2
    ) {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "ACCEPTED", selector: body.selector };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function verifySignInCode(
  input: Readonly<{ selector: string; otp: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<SignInVerificationResult> {
  try {
    const response = await sameOriginJsonPost(
      "/api/auth/challenges/verify",
      { selector: input.selector, otp: input.otp },
      fetchImplementation
    );
    if (response.status === 401) return { kind: "INVALID_OR_EXPIRED" };
    if (response.status === 429) return { kind: "RATE_LIMITED" };
    if (!response.ok) return { kind: "UNAVAILABLE" };

    const body = await readJsonObject(response);
    if (
      !body ||
      body.ok !== true ||
      !isObject(body.user) ||
      typeof body.user.id !== "string" ||
      typeof body.csrfToken !== "string"
    ) {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "VERIFIED" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function restoreAuthenticationContext(
  fetchImplementation: BrowserFetch = fetch
): Promise<AuthenticationContextResult> {
  try {
    const response = await fetchAuthenticationContext(fetchImplementation);
    if (response.status === 401) return { kind: "ANONYMOUS" };
    if (!response.ok) return { kind: "UNAVAILABLE" };

    const body = await readJsonObject(response);
    if (
      !body ||
      body.authenticated !== true ||
      !isObject(body.user) ||
      typeof body.user.id !== "string" ||
      typeof body.csrfToken !== "string"
    ) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "AUTHENTICATED",
      context: {
        user: { id: body.user.id },
        csrfToken: body.csrfToken,
      },
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function logoutAuthenticatedUser(
  fetchImplementation: BrowserFetch = fetch
): Promise<LogoutResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/auth/logout",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
      fetchImplementation
    );
    if (response.ok || response.status === 401) {
      forgetRecentAccessResults();
      return { kind: "SIGNED_OUT" };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
