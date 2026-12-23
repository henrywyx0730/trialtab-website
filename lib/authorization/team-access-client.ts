import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

export type TeamAccessAccount = Readonly<{
  userId: string;
  email: string;
  displayName: string | null;
  teamMemberId: string | null;
  claimedAt: string | null;
}>;

export type TeamAccessPayload = Readonly<{
  tournamentId: string;
  teamId: string;
  teamNumber: string;
  accounts: readonly TeamAccessAccount[];
}>;

export type TeamAccessResult =
  | Readonly<{ kind: "SUCCESS"; data: TeamAccessPayload }>
  | Readonly<{ kind: "ANONYMOUS" | "FORBIDDEN" | "UNAVAILABLE" }>
  | Readonly<{ kind: "INVALID"; error: string; detail?: string }>;

function parseResponse(
  status: number,
  body: unknown
): TeamAccessResult {
  if (status === 401) return { kind: "ANONYMOUS" };
  if (status === 403) return { kind: "FORBIDDEN" };
  if (status === 400 || status === 404 || status === 409) {
    const obj =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {};
    return {
      kind: "INVALID",
      error: typeof obj.error === "string" ? obj.error : "REQUEST_FAILED",
      detail: typeof obj.detail === "string" ? obj.detail : undefined,
    };
  }
  if (status < 200 || status >= 300) return { kind: "UNAVAILABLE" };
  if (
    typeof body !== "object" ||
    body === null ||
    !Array.isArray((body as Record<string, unknown>).accounts)
  ) {
    return { kind: "UNAVAILABLE" };
  }
  return { kind: "SUCCESS", data: body as TeamAccessPayload };
}

export async function loadTeamAccess(
  tournamentId: string,
  teamId: string,
  fetchImpl: BrowserFetch = fetch
): Promise<TeamAccessResult> {
  try {
    const query = new URLSearchParams({ tournamentId, teamId });
    const response = await fetchImpl(`/api/teams/access?${query.toString()}`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
    });
    const body = await response.json().catch(() => null);
    return parseResponse(response.status, body);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function addTeamAccessAccount(
  input: Readonly<{
    tournamentId: string;
    teamId: string;
    email: string;
    displayName?: string;
  }>,
  fetchImpl: BrowserFetch = fetch
): Promise<TeamAccessResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/teams/access",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImpl
    );
    const body = await response.json().catch(() => null);
    return parseResponse(response.status, body);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function removeTeamAccessAccount(
  input: Readonly<{
    tournamentId: string;
    teamId: string;
    userId: string;
  }>,
  fetchImpl: BrowserFetch = fetch
): Promise<TeamAccessResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/teams/access",
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImpl
    );
    const body = await response.json().catch(() => null);
    return parseResponse(response.status, body);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
