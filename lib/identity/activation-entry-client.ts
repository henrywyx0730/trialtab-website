import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "./authenticated-fetch";

const SELECTOR_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const ACTIVATION_BODY_PATTERN = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{28}$/;

type JsonObject = Record<string, unknown>;

export type ActivationIdentityPreview = Readonly<{
  type: "JUDGE" | "PARTICIPANT";
  displayName: string;
  tournament: Readonly<{ id: string; name: string }>;
}>;

export type ActivationPreviewResult =
  | Readonly<{ kind: "AVAILABLE"; identity: ActivationIdentityPreview }>
  | Readonly<{ kind: "INVALID_OR_UNAVAILABLE" }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AccountEstablishmentCodeResult =
  | Readonly<{ kind: "ACCEPTED"; selector: string }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AccountEstablishmentResult =
  | Readonly<{ kind: "ESTABLISHED" }>
  | Readonly<{ kind: "INVALID_OR_EXPIRED" }>
  | Readonly<{ kind: "INVALID_OR_UNAVAILABLE" }>
  | Readonly<{ kind: "CONFLICT" }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AuthenticatedClaimResult =
  | Readonly<{ kind: "CLAIMED" }>
  | Readonly<{ kind: "AUTHENTICATION_REQUIRED" }>
  | Readonly<{ kind: "INVALID_OR_UNAVAILABLE" }>
  | Readonly<{ kind: "CONFLICT" }>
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

function isIdentityPreview(value: unknown): value is ActivationIdentityPreview {
  if (!isObject(value) || !isObject(value.tournament)) return false;
  return (
    (value.type === "JUDGE" || value.type === "PARTICIPANT") &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    typeof value.tournament.id === "string" &&
    value.tournament.id.length > 0 &&
    typeof value.tournament.name === "string" &&
    value.tournament.name.length > 0
  );
}

function responseError(body: JsonObject | null) {
  return body && typeof body.error === "string" ? body.error : "";
}

export function canonicalizeActivationIdForEntry(input: string) {
  if (typeof input !== "string" || !/^[A-Za-z0-9 -]+$/.test(input)) {
    return null;
  }
  const compact = input.replace(/[ -]/g, "").toUpperCase();
  if (!compact.startsWith("N1") || compact.length !== 30) return null;
  const body = compact.slice(2);
  if (!ACTIVATION_BODY_PATTERN.test(body)) return null;
  return `N1-${body.match(/.{4}/g)?.join("-")}`;
}

export async function previewActivationInvitation(
  activationId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<ActivationPreviewResult> {
  try {
    const response = await sameOriginJsonPost(
      "/api/activate/preview",
      { activationId },
      fetchImplementation
    );
    if (response.status === 429) return { kind: "RATE_LIMITED" };
    if (!response.ok) return { kind: "UNAVAILABLE" };
    const body = await readJsonObject(response);
    if (body?.available === false) return { kind: "INVALID_OR_UNAVAILABLE" };
    if (body?.available === true && isIdentityPreview(body.identity)) {
      return { kind: "AVAILABLE", identity: body.identity };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function requestAccountEstablishmentCode(
  input: Readonly<{ activationId: string; email: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AccountEstablishmentCodeResult> {
  try {
    const response = await sameOriginJsonPost(
      "/api/activate/account-establishment/challenges",
      input,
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

export async function completeAccountEstablishment(
  input: Readonly<{ activationId: string; selector: string; otp: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AccountEstablishmentResult> {
  try {
    const response = await sameOriginJsonPost(
      "/api/activate/account-establishment/complete",
      input,
      fetchImplementation
    );
    const body = await readJsonObject(response);
    const error = responseError(body);
    if (response.status === 429) return { kind: "RATE_LIMITED" };
    if (response.status === 409) return { kind: "CONFLICT" };
    if (response.status === 401) {
      return error === "INVALID_OR_EXPIRED_CHALLENGE"
        ? { kind: "INVALID_OR_EXPIRED" }
        : { kind: "INVALID_OR_UNAVAILABLE" };
    }
    if (
      response.ok &&
      body?.ok === true &&
      isObject(body.user) &&
      typeof body.user.id === "string" &&
      typeof body.csrfToken === "string"
    ) {
      return { kind: "ESTABLISHED" };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function claimActivationForAuthenticatedUser(
  activationId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AuthenticatedClaimResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/activate/claim",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activationId }),
      },
      fetchImplementation
    );
    const body = await readJsonObject(response);
    const error = responseError(body);
    if (response.status === 429) return { kind: "RATE_LIMITED" };
    if (response.status === 409) return { kind: "CONFLICT" };
    if (
      response.status === 403 ||
      error === "AUTHENTICATION_REQUIRED" ||
      (response.status === 401 && body?.authenticated === false)
    ) {
      return { kind: "AUTHENTICATION_REQUIRED" };
    }
    if (response.status === 401) return { kind: "INVALID_OR_UNAVAILABLE" };
    if (
      response.ok &&
      body?.ok === true &&
      isObject(body.claim) &&
      typeof body.claim.tournamentId === "string" &&
      (body.claim.identityType === "JUDGE" ||
        body.claim.identityType === "PARTICIPANT") &&
      typeof body.csrfToken === "string"
    ) {
      return { kind: "CLAIMED" };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
