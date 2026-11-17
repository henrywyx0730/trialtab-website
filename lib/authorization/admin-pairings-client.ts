import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

export type AdminPairingTeam = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
}>;

export type AdminPairing = Readonly<{
  id: string;
  roundNumber: number;
  prosecutionId: string;
  defenseId: string;
  room: string | null;
  presidingJudgeName: string | null;
  scoringJudgeNames: string | null;
  prosecutionTeam: AdminPairingTeam;
  defenseTeam: AdminPairingTeam;
}>;

type AdminPairingFailure =
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AdminPairingsResult =
  | Readonly<{ kind: "SUCCESS"; pairings: readonly AdminPairing[] }>
  | AdminPairingFailure;

export type AdminPairingMutationResult =
  | Readonly<{ kind: "SUCCESS" }>
  | AdminPairingFailure;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseTeam(value: unknown): AdminPairingTeam | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.teamNumber !== "string" ||
    value.teamNumber.length === 0 ||
    !nullableString(value.name)
  ) {
    return null;
  }
  return { id: value.id, teamNumber: value.teamNumber, name: value.name };
}

function parsePairing(value: unknown): AdminPairing | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    !Number.isSafeInteger(value.roundNumber) ||
    (value.roundNumber as number) < 1 ||
    typeof value.prosecutionId !== "string" ||
    value.prosecutionId.length === 0 ||
    typeof value.defenseId !== "string" ||
    value.defenseId.length === 0 ||
    value.prosecutionId === value.defenseId ||
    !nullableString(value.room) ||
    !nullableString(value.presidingJudgeName) ||
    !nullableString(value.scoringJudgeNames)
  ) {
    return null;
  }

  const prosecutionTeam = parseTeam(value.prosecutionTeam);
  const defenseTeam = parseTeam(value.defenseTeam);
  if (
    !prosecutionTeam ||
    !defenseTeam ||
    prosecutionTeam.id !== value.prosecutionId ||
    defenseTeam.id !== value.defenseId
  ) {
    return null;
  }

  return {
    id: value.id,
    roundNumber: value.roundNumber as number,
    prosecutionId: value.prosecutionId,
    defenseId: value.defenseId,
    room: value.room,
    presidingJudgeName: value.presidingJudgeName,
    scoringJudgeNames: value.scoringJudgeNames,
    prosecutionTeam,
    defenseTeam,
  };
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function mapFailure(response: Response): Promise<AdminPairingFailure> {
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

export async function loadAdminPairings(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminPairingsResult> {
  try {
    const response = await fetchImplementation(
      `/api/pairings?tournamentId=${encodeURIComponent(tournamentId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return mapFailure(response);

    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const pairings = value.map(parsePairing);
    if (pairings.some((pairing) => pairing === null)) {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "SUCCESS", pairings: pairings as AdminPairing[] };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function createAdminPairing(
  input: Readonly<{
    tournamentId: string;
    roundNumber: number;
    prosecutionId: string;
    defenseId: string;
    // Optional courtroom; empty or omitted leaves it unassigned (TBD).
    room?: string;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminPairingMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/pairings",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    return response.ok ? { kind: "SUCCESS" } : mapFailure(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function deleteAdminPairing(
  pairingId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminPairingMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      `/api/pairings?id=${encodeURIComponent(pairingId)}`,
      { method: "DELETE", headers: { "Content-Type": "application/json" } },
      fetchImplementation
    );
    return response.ok ? { kind: "SUCCESS" } : mapFailure(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

// Changes only the courtroom of an existing preliminary Pairing (empty unassigns it). The
// server refuses a courtroom already used in the same round with 409 COURTROOM_IN_USE.
export async function updateAdminPairingCourtroom(
  input: Readonly<{ id: string; room: string }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminPairingMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/pairings",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: input.id, room: input.room }),
      },
      fetchImplementation
    );
    return response.ok ? { kind: "SUCCESS" } : mapFailure(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
