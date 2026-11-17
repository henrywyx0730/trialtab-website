import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";
import type {
  ImportNameFormat,
  ImportPlanRow,
  ImportRowStatus,
  ImportSourceRow,
  TeamMemberRole,
  TeamMemberSide,
} from "@/lib/teams/team-roster";

export type RosterMember = Readonly<{
  id: string;
  name: string;
  preferredRole: string | null;
  sidePreference: string | null;
  characterName: string | null;
  notes: string | null;
  inUse: boolean;
}>;

export type RosterTeam = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
  members: readonly RosterMember[];
}>;

export type RosterFailure =
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type MemberInput = Readonly<{
  name: string;
  preferredRole: TeamMemberRole | null;
  sidePreference: TeamMemberSide | null;
  characterName: string | null;
  notes: string | null;
}>;

export type ImportPreview = Readonly<{
  rows: readonly ImportPlanRow[];
  counts: Readonly<Record<ImportRowStatus, number>>;
  digest: string;
}>;

export type ImportSummary = Readonly<{
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  conflicts: number;
}>;

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const nullableString = (value: unknown) => value === null || typeof value === "string";

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function failure(response: Response): Promise<RosterFailure> {
  if (response.status === 401) return { kind: "ANONYMOUS" };
  if (response.status === 403 || response.status === 404) return { kind: "FORBIDDEN" };
  if (response.status === 400 || response.status === 409 || response.status === 413) {
    const body = await readJson(response);
    return { kind: "INVALID", error: isObject(body) && typeof body.error === "string" ? body.error : "INVALID_REQUEST" };
  }
  return { kind: "UNAVAILABLE" };
}

function parseMember(value: unknown): RosterMember | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    !nullableString(value.preferredRole) ||
    !nullableString(value.sidePreference) ||
    !nullableString(value.characterName) ||
    !nullableString(value.notes) ||
    typeof value.inUse !== "boolean"
  ) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    preferredRole: value.preferredRole as string | null,
    sidePreference: value.sidePreference as string | null,
    characterName: value.characterName as string | null,
    notes: value.notes as string | null,
    inUse: value.inUse,
  };
}

export async function loadTeamRoster(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<Readonly<{ kind: "SUCCESS"; teams: readonly RosterTeam[] }> | RosterFailure> {
  try {
    const response = await fetchImplementation(`/api/team-roster?tournamentId=${encodeURIComponent(tournamentId)}`, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return failure(response);
    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const teams: RosterTeam[] = [];
    for (const item of value) {
      if (!isObject(item) || typeof item.id !== "string" || typeof item.teamNumber !== "string" || !nullableString(item.name) || !Array.isArray(item.members)) {
        return { kind: "UNAVAILABLE" };
      }
      const members = item.members.map(parseMember);
      if (members.some((member) => member === null)) return { kind: "UNAVAILABLE" };
      teams.push({ id: item.id, teamNumber: item.teamNumber, name: item.name as string | null, members: members as RosterMember[] });
    }
    return { kind: "SUCCESS", teams };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

async function mutate(path: string, init: RequestInit, fetchImplementation: BrowserFetch) {
  try {
    const response = await authenticatedMutationFetch(path, init, fetchImplementation);
    return response.ok ? ({ kind: "SUCCESS" } as const) : await failure(response);
  } catch {
    return { kind: "UNAVAILABLE" } as const;
  }
}

export function createTeamMember(input: MemberInput & Readonly<{ teamId: string }>, fetchImplementation: BrowserFetch = fetch) {
  return mutate(
    "/api/team-members",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
    fetchImplementation
  );
}

export function updateTeamMember(input: MemberInput & Readonly<{ id: string }>, fetchImplementation: BrowserFetch = fetch) {
  return mutate(
    "/api/team-members",
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
    fetchImplementation
  );
}

export function deleteTeamMember(id: string, fetchImplementation: BrowserFetch = fetch) {
  return mutate(
    `/api/team-members?id=${encodeURIComponent(id)}`,
    { method: "DELETE", headers: { "Content-Type": "application/json" } },
    fetchImplementation
  );
}

export async function previewRosterImport(
  input: Readonly<{ tournamentId: string; format: ImportNameFormat; rows: readonly ImportSourceRow[] }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<Readonly<{ kind: "SUCCESS"; preview: ImportPreview }> | RosterFailure> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/team-roster/import",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, mode: "PREVIEW" }) },
      fetchImplementation
    );
    if (!response.ok) return failure(response);
    const value = await readJson(response);
    if (!isObject(value) || !Array.isArray(value.rows) || !isObject(value.counts) || typeof value.digest !== "string") {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "SUCCESS", preview: value as unknown as ImportPreview };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function applyRosterImport(
  input: Readonly<{
    tournamentId: string;
    format: ImportNameFormat;
    rows: readonly ImportSourceRow[];
    digest: string;
    confirmUpdates: readonly number[];
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<Readonly<{ kind: "SUCCESS"; summary: ImportSummary }> | RosterFailure> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/team-roster/import",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, mode: "APPLY" }) },
      fetchImplementation
    );
    if (!response.ok) return failure(response);
    const value = await readJson(response);
    if (!isObject(value) || value.ok !== true) return { kind: "UNAVAILABLE" };
    return {
      kind: "SUCCESS",
      summary: {
        created: Number(value.created),
        updated: Number(value.updated),
        unchanged: Number(value.unchanged),
        skipped: Number(value.skipped),
        conflicts: Number(value.conflicts),
      },
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
