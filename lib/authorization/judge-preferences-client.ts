import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";
import {
  judgeAvailabilityFromWire,
  type JudgeAvailability,
  type JudgeAvailabilityPosition,
} from "@/lib/judges/judge-availability";
import type {
  JudgeConflictDeclaration,
  JudgeConflictDeclarationStatus,
} from "@/lib/judges/judge-conflicts";

export type JudgePreferencesTeam = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
}>;

export type JudgeDeclaredConflict = Readonly<{
  teamId: string;
  note: string | null;
}>;

export type JudgeAssignedConstraints = Readonly<{
  rounds: readonly number[];
  championship: boolean;
  positions: readonly JudgeAvailabilityPosition[];
  teamIds: readonly string[];
}>;

export type JudgePreferencesData = Readonly<{
  tournament: Readonly<{
    id: string;
    name: string;
    rounds: number;
    format: string;
  }>;
  availability: JudgeAvailability;
  conflictDeclaration: JudgeConflictDeclaration;
  conflicts: readonly JudgeDeclaredConflict[];
  teams: readonly JudgePreferencesTeam[];
  assignedConstraints: JudgeAssignedConstraints;
}>;

export type JudgePreferencesResult =
  | Readonly<{ kind: "SUCCESS"; data: JudgePreferencesData }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string; detail: string | null }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type SaveJudgePreferencesInput = Readonly<{
  tournamentId: string;
  availability: Readonly<{
    allAvailable: boolean;
    rounds: readonly number[];
    positions: readonly JudgeAvailabilityPosition[];
    championship: boolean;
  }>;
  noConflicts: boolean;
  conflicts: readonly Readonly<{ teamId: string; note: string | null }>[];
}>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDeclarationStatus(
  value: unknown
): value is JudgeConflictDeclarationStatus {
  return (
    value === "NOT_SUBMITTED" ||
    value === "NO_CONFLICTS" ||
    value === "HAS_CONFLICTS" ||
    value === "INVALID"
  );
}

function parsePreferencesData(value: unknown): JudgePreferencesData | null {
  if (!isObject(value)) return null;
  if (
    !isObject(value.tournament) ||
    typeof value.tournament.id !== "string" ||
    typeof value.tournament.name !== "string" ||
    !Number.isSafeInteger(value.tournament.rounds) ||
    typeof value.tournament.format !== "string"
  ) {
    return null;
  }
  if (
    !isObject(value.conflictDeclaration) ||
    !isDeclarationStatus(value.conflictDeclaration.status) ||
    (value.conflictDeclaration.updatedAt !== null &&
      typeof value.conflictDeclaration.updatedAt !== "string")
  ) {
    return null;
  }
  if (!Array.isArray(value.conflicts) || !Array.isArray(value.teams)) {
    return null;
  }
  const conflicts: JudgeDeclaredConflict[] = [];
  for (const item of value.conflicts) {
    if (
      !isObject(item) ||
      typeof item.teamId !== "string" ||
      (item.note !== null && typeof item.note !== "string")
    ) {
      return null;
    }
    conflicts.push({ teamId: item.teamId, note: item.note });
  }
  const teams: JudgePreferencesTeam[] = [];
  for (const item of value.teams) {
    if (
      !isObject(item) ||
      typeof item.id !== "string" ||
      typeof item.teamNumber !== "string" ||
      (item.name !== null && typeof item.name !== "string")
    ) {
      return null;
    }
    teams.push({ id: item.id, teamNumber: item.teamNumber, name: item.name });
  }
  if (
    !isObject(value.assignedConstraints) ||
    !Array.isArray(value.assignedConstraints.rounds) ||
    typeof value.assignedConstraints.championship !== "boolean" ||
    !Array.isArray(value.assignedConstraints.positions) ||
    !Array.isArray(value.assignedConstraints.teamIds)
  ) {
    return null;
  }
  const assignedRounds = value.assignedConstraints.rounds;
  const assignedPositions = value.assignedConstraints.positions;
  const assignedTeamIds = value.assignedConstraints.teamIds;
  if (
    !assignedRounds.every((r): r is number => Number.isSafeInteger(r)) ||
    !assignedPositions.every(
      (p): p is JudgeAvailabilityPosition =>
        p === "PRESIDING" || p === "SCORING"
    ) ||
    !assignedTeamIds.every((id): id is string => typeof id === "string")
  ) {
    return null;
  }
  return {
    tournament: {
      id: value.tournament.id,
      name: value.tournament.name,
      rounds: value.tournament.rounds as number,
      format: value.tournament.format,
    },
    availability: judgeAvailabilityFromWire(value.availability),
    conflictDeclaration: {
      status: value.conflictDeclaration.status,
      updatedAt: value.conflictDeclaration.updatedAt,
    },
    conflicts,
    teams,
    assignedConstraints: {
      rounds: assignedRounds,
      championship: value.assignedConstraints.championship,
      positions: assignedPositions,
      teamIds: assignedTeamIds,
    },
  };
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function mapFailure(response: Response): Promise<JudgePreferencesResult> {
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
      detail:
        isObject(body) && typeof body.detail === "string" ? body.detail : null,
    };
  }
  return { kind: "UNAVAILABLE" };
}

export async function loadJudgePreferences(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<JudgePreferencesResult> {
  try {
    const response = await fetchImplementation(
      `/api/judge/preferences?tournamentId=${encodeURIComponent(tournamentId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return mapFailure(response);
    const data = parsePreferencesData(await readJson(response));
    return data ? { kind: "SUCCESS", data } : { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function saveJudgePreferences(
  input: SaveJudgePreferencesInput,
  fetchImplementation: BrowserFetch = fetch
): Promise<JudgePreferencesResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/judge/preferences",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (!response.ok) return mapFailure(response);
    const data = parsePreferencesData(await readJson(response));
    return data ? { kind: "SUCCESS", data } : { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
