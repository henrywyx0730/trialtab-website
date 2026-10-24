import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

export type AdminTeamMember = Readonly<{
  id: string;
  name: string;
}>;

export type AdminTeam = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
  members: readonly AdminTeamMember[];
}>;

type AdminTeamFailure =
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AdminTeamsResult =
  | Readonly<{ kind: "SUCCESS"; teams: readonly AdminTeam[] }>
  | AdminTeamFailure;

export type AdminTeamMutationResult =
  | Readonly<{ kind: "SUCCESS"; team: AdminTeam }>
  | AdminTeamFailure;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMember(value: unknown): AdminTeamMember | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.name !== "string" ||
    value.name.length === 0
  ) {
    return null;
  }
  return { id: value.id, name: value.name };
}

function parseTeam(value: unknown): AdminTeam | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.teamNumber !== "string" ||
    value.teamNumber.length === 0 ||
    (value.name !== null && typeof value.name !== "string")
  ) {
    return null;
  }

  const membersValue = value.members ?? [];
  if (!Array.isArray(membersValue)) return null;
  const members = membersValue.map(parseMember);
  if (members.some((member) => member === null)) return null;

  return {
    id: value.id,
    teamNumber: value.teamNumber,
    name: value.name,
    members: members as AdminTeamMember[],
  };
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function mapFailure(response: Response): Promise<AdminTeamFailure> {
  if (response.status === 401) return { kind: "ANONYMOUS" };
  if (response.status === 403 || response.status === 404) {
    return { kind: "FORBIDDEN" };
  }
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
}

export async function loadAdminTeams(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminTeamsResult> {
  try {
    const response = await fetchImplementation(
      `/api/teams?tournamentId=${encodeURIComponent(tournamentId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return mapFailure(response);

    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const teams = value.map(parseTeam);
    if (teams.some((team) => team === null)) return { kind: "UNAVAILABLE" };
    return { kind: "SUCCESS", teams: teams as AdminTeam[] };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

async function mutateTeam(
  method: "POST" | "PATCH",
  body: JsonObject,
  fetchImplementation: BrowserFetch
): Promise<AdminTeamMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/teams",
      {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      fetchImplementation
    );
    if (!response.ok) return mapFailure(response);

    const team = parseTeam(await readJson(response));
    return team ? { kind: "SUCCESS", team } : { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export function createAdminTeam(
  input: Readonly<{ tournamentId: string; teamNumber: string; name: string }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateTeam("POST", input, fetchImplementation);
}

export function updateAdminTeamName(
  input: Readonly<{ id: string; name: string }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateTeam("PATCH", input, fetchImplementation);
}
