import type { BrowserFetch } from "./authenticated-fetch";

const SELECTOR_PATTERN = /^[A-Za-z0-9_-]{22}$/;

type JsonObject = Record<string, unknown>;

export type AdminBootstrapCodeRequestResult =
  | Readonly<{ kind: "ACCEPTED"; selector: string }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AdminBootstrapCompletionResult =
  | Readonly<{ kind: "COMPLETED" }>
  | Readonly<{ kind: "INVALID_OR_EXPIRED" }>
  | Readonly<{ kind: "RATE_LIMITED" }>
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

export async function requestAdminBootstrapCode(
  grant: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminBootstrapCodeRequestResult> {
  try {
    const response = await sameOriginJsonPost(
      "/api/auth/admin-bootstrap/challenges",
      { grant },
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

export async function completeAdminBootstrap(
  input: Readonly<{ grant: string; selector: string; otp: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminBootstrapCompletionResult> {
  try {
    const response = await sameOriginJsonPost(
      "/api/auth/admin-bootstrap/complete",
      input,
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
      Object.keys(body.user).length !== 1 ||
      typeof body.csrfToken !== "string" ||
      Object.keys(body).length !== 3
    ) {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "COMPLETED" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
