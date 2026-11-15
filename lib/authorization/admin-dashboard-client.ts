import { restoreAuthenticationContext } from "@/lib/identity/authentication-entry-client";
import type { BrowserFetch } from "@/lib/identity/authenticated-fetch";
import { rememberAdminDashboardResult } from "@/lib/identity/recent-access-results";

export type AdminTournament = Readonly<{
  id: string;
  name: string;
  rounds: number;
  format: string;
  rankingFormulaVersion: "legacy_v1" | "opponent_adjusted_v2";
  // True only when the server reports a live JUDGE grant in this tournament as well. It only
  // decides whether to offer a Judge Portal link; the Judge Portal authorizes on the server.
  judge: boolean;
}>;

export type AdminDashboardResult =
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{
      kind: "AUTHORIZED";
      tournaments: readonly AdminTournament[];
    }>
  | Readonly<{ kind: "EMPTY" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export function selectAuthorizedAdminTournament(
  tournaments: readonly AdminTournament[],
  requestedTournamentId: string | null,
  rememberedTournamentId: string | null
) {
  if (
    requestedTournamentId !== null &&
    !tournaments.some(({ id }) => id === requestedTournamentId)
  ) {
    return null;
  }
  return (
    tournaments.find(({ id }) => id === requestedTournamentId) ??
    tournaments.find(({ id }) => id === rememberedTournamentId) ??
    tournaments[0]
  );
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAdminTournament(value: unknown): AdminTournament | null {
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
    !value.roles.includes("ADMIN")
  ) {
    return null;
  }

  return {
    id: value.id,
    name: value.name,
    rounds: value.rounds as number,
    format: value.format,
    rankingFormulaVersion: value.rankingFormulaVersion,
    judge: value.roles.includes("JUDGE"),
  };
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

let inFlightAdminDashboard: Promise<AdminDashboardResult> | null = null;

// One live check at a time per tab: the interface provider and the page that just mounted share
// it instead of each sending their own. Every call still reaches the server; nothing is cached
// as authority (see recent-access-results).
export function loadAdminDashboard(
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminDashboardResult> {
  if (typeof window === "undefined" || fetchImplementation !== globalThis.fetch) {
    return requestAdminDashboard(fetchImplementation);
  }
  inFlightAdminDashboard ??= requestAdminDashboard(fetchImplementation)
    .then((result) => {
      rememberAdminDashboardResult(result);
      return result;
    })
    .finally(() => {
      inFlightAdminDashboard = null;
    });
  return inFlightAdminDashboard;
}

async function requestAdminDashboard(
  fetchImplementation: BrowserFetch
): Promise<AdminDashboardResult> {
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
    if (value.length === 0) return { kind: "EMPTY" };

    const adminTournaments: AdminTournament[] = [];
    for (const item of value) {
      if (
        !isObject(item) ||
        !Array.isArray(item.roles) ||
        item.roles.some(
          (role) =>
            role !== "ADMIN" && role !== "JUDGE" && role !== "PARTICIPANT"
        )
      ) {
        return { kind: "UNAVAILABLE" };
      }
      if (!item.roles.includes("ADMIN")) continue;

      const tournament = parseAdminTournament(item);
      if (!tournament) return { kind: "UNAVAILABLE" };
      adminTournaments.push(tournament);
    }

    if (adminTournaments.length === 0) return { kind: "FORBIDDEN" };
    return { kind: "AUTHORIZED", tournaments: adminTournaments };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
