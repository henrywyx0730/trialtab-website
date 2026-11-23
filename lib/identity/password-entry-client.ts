import { authenticatedMutationFetch, type BrowserFetch } from "./authenticated-fetch";

export type PasswordSignInResult =
  | Readonly<{ kind: "SIGNED_IN" }>
  | Readonly<{ kind: "INVALID_CREDENTIALS" }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type PasswordStatusResult =
  | Readonly<{
      kind: "READY";
      hasPassword: boolean;
      recentAuthentication: boolean;
      email: string | null;
    }>
  | Readonly<{ kind: "AUTHENTICATION_REQUIRED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type PasswordProblem = "TOO_SHORT" | "TOO_LONG" | "TOO_COMMON" | "MATCHES_EMAIL";

export type PasswordChangeResult =
  | Readonly<{ kind: "SAVED" }>
  | Readonly<{ kind: "REJECTED"; reason: PasswordProblem }>
  | Readonly<{ kind: "INVALID_CURRENT_PASSWORD" }>
  | Readonly<{ kind: "REAUTHENTICATION_REQUIRED" }>
  | Readonly<{ kind: "AUTHENTICATION_REQUIRED" }>
  | Readonly<{ kind: "RATE_LIMITED" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

const PROBLEMS: readonly PasswordProblem[] = ["TOO_SHORT", "TOO_LONG", "TOO_COMMON", "MATCHES_EMAIL"];

async function readJsonObject(response: Response) {
  try {
    const value: unknown = await response.json();
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function signInWithPassword(
  input: Readonly<{ email: string; password: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<PasswordSignInResult> {
  try {
    const response = await fetchImplementation("/api/auth/password/sign-in", {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: input.email, password: input.password }),
    });
    if (response.status === 401) return { kind: "INVALID_CREDENTIALS" };
    if (response.status === 429) return { kind: "RATE_LIMITED" };
    if (!response.ok) return { kind: "UNAVAILABLE" };
    const body = await readJsonObject(response);
    if (!body || body.ok !== true || typeof body.csrfToken !== "string") {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "SIGNED_IN" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function loadPasswordStatus(
  fetchImplementation: BrowserFetch = fetch
): Promise<PasswordStatusResult> {
  try {
    const response = await fetchImplementation("/api/auth/password", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (response.status === 401) return { kind: "AUTHENTICATION_REQUIRED" };
    if (!response.ok) return { kind: "UNAVAILABLE" };
    const body = await readJsonObject(response);
    if (
      !body ||
      typeof body.hasPassword !== "boolean" ||
      typeof body.recentAuthentication !== "boolean" ||
      (body.email !== null && typeof body.email !== "string")
    ) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "READY",
      hasPassword: body.hasPassword,
      recentAuthentication: body.recentAuthentication,
      email: body.email as string | null,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function saveAccountPassword(
  input: Readonly<{ newPassword: string; currentPassword?: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<PasswordChangeResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/auth/password",
      {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          input.currentPassword
            ? { newPassword: input.newPassword, currentPassword: input.currentPassword }
            : { newPassword: input.newPassword }
        ),
      },
      fetchImplementation
    );
    const body = await readJsonObject(response);
    if (response.ok && body?.ok === true) return { kind: "SAVED" };
    if (response.status === 429) return { kind: "RATE_LIMITED" };
    if (response.status === 400 && body?.error === "PASSWORD_REJECTED") {
      const reason = PROBLEMS.find((problem) => problem === body.reason);
      return reason ? { kind: "REJECTED", reason } : { kind: "UNAVAILABLE" };
    }
    if (response.status === 401) {
      if (body?.error === "INVALID_CURRENT_PASSWORD") return { kind: "INVALID_CURRENT_PASSWORD" };
      if (body?.error === "REAUTHENTICATION_REQUIRED") return { kind: "REAUTHENTICATION_REQUIRED" };
      return { kind: "AUTHENTICATION_REQUIRED" };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export function passwordProblemMessage(problem: PasswordProblem) {
  switch (problem) {
    case "TOO_SHORT":
      return "Use at least 8 characters.";
    case "TOO_LONG":
      return "Use 128 characters or fewer.";
    case "TOO_COMMON":
      return "That password is too easy to guess. Try a longer phrase.";
    case "MATCHES_EMAIL":
      return "Don't use your email address as your password.";
  }
}
