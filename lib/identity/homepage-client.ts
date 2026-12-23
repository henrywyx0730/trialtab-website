import { restoreAuthenticationContext } from "./authentication-entry-client";
import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "./authenticated-fetch";
import { rememberHomepageResult } from "./recent-access-results";

export type TournamentStatus = "UPCOMING" | "IN_PROGRESS" | "PAST";

export type HomepageTournament = Readonly<{
  id: string;
  name: string;
  rounds: number;
  format: string;
  status?: TournamentStatus;
  createdAt?: string | null;
  rankingFormulaVersion: "legacy_v1" | "opponent_adjusted_v2";
  roles: readonly ("ADMIN" | "JUDGE" | "PARTICIPANT")[];
}>;

export type HomepageTournamentDestination = Readonly<{
  href: string;
  label: "Manage tournament" | "Open Judge Portal" | "Open Team Portal";
}>;

export type HomepageLoadResult =
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{
      kind: "AUTHENTICATED";
      userId: string;
      tournaments: readonly HomepageTournament[];
      canCreateTournament?: boolean;
    }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTournament(value: unknown): HomepageTournament | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    !Number.isSafeInteger(value.rounds) ||
    (value.rounds as number) < 0 ||
    typeof value.format !== "string" ||
    value.format.length === 0 ||
    (value.rankingFormulaVersion !== "legacy_v1" &&
      value.rankingFormulaVersion !== "opponent_adjusted_v2") ||
    !Array.isArray(value.roles) ||
    value.roles.length === 0 ||
    value.roles.some(
      (role) => role !== "ADMIN" && role !== "JUDGE" && role !== "PARTICIPANT"
    ) ||
    new Set(value.roles).size !== value.roles.length
  ) {
    return null;
  }

  const status: TournamentStatus =
    value.status === "UPCOMING" ||
    value.status === "IN_PROGRESS" ||
    value.status === "PAST"
      ? value.status
      : "IN_PROGRESS";
  const createdAt =
    typeof value.createdAt === "string" && value.createdAt.length > 0
      ? value.createdAt
      : null;

  return {
    id: value.id,
    name: value.name,
    rounds: value.rounds as number,
    format: value.format,
    status,
    createdAt,
    rankingFormulaVersion: value.rankingFormulaVersion,
    roles: value.roles as HomepageTournament["roles"],
  };
}

export function homepageTournamentDestinations(
  tournament: HomepageTournament
): readonly HomepageTournamentDestination[] {
  const tournamentId = encodeURIComponent(tournament.id);
  const destinations: HomepageTournamentDestination[] = [];
  if (tournament.roles.includes("ADMIN")) {
    destinations.push({
      href: `/admin?tournamentId=${tournamentId}`,
      label: "Manage tournament",
    });
  }
  if (tournament.roles.includes("JUDGE")) {
    destinations.push({
      href: `/judge?tournamentId=${tournamentId}`,
      label: "Open Judge Portal",
    });
  }
  if (tournament.roles.includes("PARTICIPANT")) {
    destinations.push({
      href: `/team?tournamentId=${tournamentId}`,
      label: "Open Team Portal",
    });
  }
  return destinations;
}

// Official: "/" is the authorized home router. An ADMIN opens the Modern dashboard (carrying the
// URL's tournament only if this account administers it; otherwise the dashboard chooses an
// authorized one itself). A Judge with exactly one Judge tournament and no ADMIN role opens that
// Judge Portal. Everyone else sees the home list. Every destination authorizes again.
export function officialHomeDestination(
  tournaments: readonly HomepageTournament[],
  requestedTournamentId: string | null
) {
  const admins = tournaments.filter(({ roles }) => roles.includes("ADMIN"));
  if (admins.length > 0) {
    const requested = admins.find(({ id }) => id === requestedTournamentId);
    return requested ? `/admin?tournamentId=${encodeURIComponent(requested.id)}` : "/admin";
  }
  const judges = tournaments.filter(({ roles }) => roles.includes("JUDGE"));
  if (judges.length === 1) return `/judge?tournamentId=${encodeURIComponent(judges[0]!.id)}`;
  return null;
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

export async function loadHomepage(
  fetchImplementation: BrowserFetch = fetch
): Promise<HomepageLoadResult> {
  const result = await requestHomepage(fetchImplementation);
  if (typeof window !== "undefined" && fetchImplementation === globalThis.fetch) {
    rememberHomepageResult(result);
  }
  return result;
}

async function requestHomepage(
  fetchImplementation: BrowserFetch
): Promise<HomepageLoadResult> {
  const authentication = await restoreAuthenticationContext(fetchImplementation);
  if (authentication.kind === "ANONYMOUS") return { kind: "ANONYMOUS" };
  if (authentication.kind !== "AUTHENTICATED") {
    return { kind: "UNAVAILABLE" };
  }

  try {
    const response = await fetchImplementation("/api/tournaments", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (response.status === 401) return { kind: "ANONYMOUS" };
    if (response.status === 403) return { kind: "FORBIDDEN" };
    if (!response.ok) return { kind: "UNAVAILABLE" };

    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };

    const tournaments: HomepageTournament[] = [];
    for (const item of value) {
      const tournament = parseTournament(item);
      if (!tournament) return { kind: "UNAVAILABLE" };
      tournaments.push(tournament);
    }

    const canCreateTournament =
      response.headers.get("x-trialtab-can-create-tournament") === "1";

    return {
      kind: "AUTHENTICATED",
      userId: authentication.context.user.id,
      tournaments,
      canCreateTournament,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export type TournamentMutationResult =
  | Readonly<{ kind: "SUCCESS" }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export async function createPlatformTournament(
  input: Readonly<{
    name: string;
    rounds: number;
    format: "4v4" | "6v6";
    status: TournamentStatus;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<TournamentMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/tournaments",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (response.ok) return { kind: "SUCCESS" };
    if (response.status === 401) return { kind: "ANONYMOUS" };
    if (response.status === 403) return { kind: "FORBIDDEN" };
    if (response.status === 400 || response.status === 409) {
      const body = await readJson(response);
      return {
        kind: "INVALID",
        error:
          isObject(body) && typeof body.error === "string"
            ? body.error
            : "INVALID_REQUEST",
      };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function updateTournamentStatus(
  input: Readonly<{
    tournamentId: string;
    status: TournamentStatus;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<TournamentMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/tournaments",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (response.ok) return { kind: "SUCCESS" };
    if (response.status === 401) return { kind: "ANONYMOUS" };
    if (response.status === 403) return { kind: "FORBIDDEN" };
    if (response.status === 400 || response.status === 404) {
      return { kind: "INVALID", error: "INVALID_REQUEST" };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export type TournamentAdminEntry = Readonly<{
  userId: string;
  displayEmail: string;
  normalizedEmail: string;
  createdAt: string;
  isSelf: boolean;
}>;

export type TournamentAdminsResult =
  | Readonly<{ kind: "SUCCESS"; admins: readonly TournamentAdminEntry[] }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; detail: string | null }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

async function parseTournamentAdminsResponse(
  response: Response
): Promise<TournamentAdminsResult> {
  if (response.status === 401) return { kind: "ANONYMOUS" };
  if (response.status === 403) return { kind: "FORBIDDEN" };
  const body = await readJson(response);
  if (response.ok && isObject(body) && Array.isArray(body.admins)) {
    return {
      kind: "SUCCESS",
      admins: body.admins as readonly TournamentAdminEntry[],
    };
  }
  if (response.status === 400 || response.status === 404 || response.status === 409) {
    return {
      kind: "INVALID",
      detail:
        isObject(body) && typeof body.detail === "string"
          ? body.detail
          : isObject(body) && typeof body.error === "string"
            ? body.error
            : null,
    };
  }
  return { kind: "UNAVAILABLE" };
}

export async function loadTournamentAdmins(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<TournamentAdminsResult> {
  try {
    const response = await fetchImplementation(
      `/api/tournaments/admins?tournamentId=${encodeURIComponent(tournamentId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    return parseTournamentAdminsResponse(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function addTournamentAdmin(
  input: Readonly<{ tournamentId: string; email: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<TournamentAdminsResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/tournaments/admins",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    return parseTournamentAdminsResponse(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function removeTournamentAdmin(
  input: Readonly<{ tournamentId: string; userId: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<TournamentAdminsResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/tournaments/admins",
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    return parseTournamentAdminsResponse(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
