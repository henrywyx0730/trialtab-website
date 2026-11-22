import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

export type AdminBallotTeam = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
}>;

export type AdminBallotPairing = Readonly<{
  id: string;
  roundNumber: number;
  prosecutionId: string;
  defenseId: string;
  room: string | null;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  presidingJudgeName: string | null;
  scoringJudgeNames: string | null;
  prosecutionTeam: AdminBallotTeam;
  defenseTeam: AdminBallotTeam;
}>;

export type AdminBallotTeamMember = Readonly<{
  id: string;
  name: string;
  preferredRole: string | null;
}>;

export type AdminBallotScore = Readonly<{
  side: "P" | "D";
  category: string;
  slot: number | null;
  // null only on a Judge draft row holding a Comment before its score.
  value: number | null;
  comment: string | null;
}>;

export type AdminBallotAward = Readonly<{
  category: "attorney" | "witness";
  side: "P" | "D";
  rank: number;
  studentName: string;
}>;

export type AdminEditableBallot = Readonly<{
  id: string;
  pairingId: string;
  judgeName: string;
  provenance: "HISTORICAL_UNATTRIBUTED" | "ADMIN_PAPER" | "JUDGE_ONLINE";
  lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED";
  submitted: boolean;
  revisionNumber: number;
  pairing: Readonly<{ tournamentId: string }>;
  scores: readonly AdminBallotScore[];
  awardNominations: readonly AdminBallotAward[];
}>;

export type AdminBallotContent = Readonly<{
  judgeName: string;
  scores: readonly AdminBallotScore[];
  awardNominations: readonly AdminBallotAward[];
}>;

type AdminBallotFailure =
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string }>
  | Readonly<{ kind: "CONFLICT"; error: string }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AdminBallotPairingsResult =
  | Readonly<{ kind: "SUCCESS"; pairings: readonly AdminBallotPairing[] }>
  | AdminBallotFailure;

export type AdminBallotMembersResult =
  | Readonly<{ kind: "SUCCESS"; members: readonly AdminBallotTeamMember[] }>
  | AdminBallotFailure;

export type AdminEditableBallotResult =
  | Readonly<{ kind: "SUCCESS"; ballot: AdminEditableBallot }>
  | AdminBallotFailure;

export type AdminBallotMutationResult =
  | Readonly<{
      kind: "SUCCESS";
      ballot: AdminEditableBallot;
      prosecutionTotal: number;
      defenseTotal: number;
      margin: number;
    }>
  | AdminBallotFailure;

export type AdminAllLossResult =
  | Readonly<{ kind: "SUCCESS" }>
  | AdminBallotFailure;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseTeam(value: unknown): AdminBallotTeam | null {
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
  return {
    id: value.id,
    teamNumber: value.teamNumber,
    name: value.name,
  };
}

function parsePairing(value: unknown): AdminBallotPairing | null {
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
    typeof value.prosecutionAllLossPenalty !== "boolean" ||
    typeof value.defenseAllLossPenalty !== "boolean" ||
    value.prosecutionAllLossPenalty !== value.defenseAllLossPenalty ||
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
    prosecutionAllLossPenalty: value.prosecutionAllLossPenalty,
    defenseAllLossPenalty: value.defenseAllLossPenalty,
    presidingJudgeName: value.presidingJudgeName,
    scoringJudgeNames: value.scoringJudgeNames,
    prosecutionTeam,
    defenseTeam,
  };
}

function parseTeamMember(value: unknown): AdminBallotTeamMember | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    !nullableString(value.preferredRole)
  ) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    preferredRole: value.preferredRole,
  };
}

function parseScore(value: unknown): AdminBallotScore | null {
  if (
    !isObject(value) ||
    (value.side !== "P" && value.side !== "D") ||
    typeof value.category !== "string" ||
    value.category.length === 0 ||
    (value.slot !== null &&
      (!Number.isSafeInteger(value.slot) || (value.slot as number) < 1)) ||
    (value.value !== null &&
      (!Number.isSafeInteger(value.value) ||
        (value.value as number) < 0 ||
        (value.value as number) > 10)) ||
    !nullableString(value.comment)
  ) {
    return null;
  }
  return {
    side: value.side,
    category: value.category,
    slot: value.slot as number | null,
    value: value.value as number | null,
    comment: value.comment,
  };
}

function parseAward(value: unknown): AdminBallotAward | null {
  if (
    !isObject(value) ||
    (value.category !== "attorney" && value.category !== "witness") ||
    (value.side !== "P" && value.side !== "D") ||
    !Number.isSafeInteger(value.rank) ||
    (value.rank as number) < 1 ||
    (value.rank as number) > 4 ||
    typeof value.studentName !== "string" ||
    value.studentName.length === 0
  ) {
    return null;
  }
  return {
    category: value.category,
    side: value.side,
    rank: value.rank as number,
    studentName: value.studentName,
  };
}

function parseEditableBallot(value: unknown): AdminEditableBallot | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.pairingId !== "string" ||
    value.pairingId.length === 0 ||
    typeof value.judgeName !== "string" ||
    value.judgeName.length === 0 ||
    (value.provenance !== "HISTORICAL_UNATTRIBUTED" &&
      value.provenance !== "ADMIN_PAPER" &&
      value.provenance !== "JUDGE_ONLINE") ||
    (value.lifecycleStatus !== "DRAFT" &&
      value.lifecycleStatus !== "SUBMITTED" &&
      value.lifecycleStatus !== "REOPENED") ||
    typeof value.submitted !== "boolean" ||
    !Number.isSafeInteger(value.revisionNumber) ||
    (value.revisionNumber as number) < 1 ||
    !isObject(value.pairing) ||
    typeof value.pairing.tournamentId !== "string" ||
    value.pairing.tournamentId.length === 0 ||
    !Array.isArray(value.scores) ||
    !Array.isArray(value.awardNominations)
  ) {
    return null;
  }

  const scores = value.scores.map(parseScore);
  const awardNominations = value.awardNominations.map(parseAward);
  if (
    scores.some((score) => score === null) ||
    awardNominations.some((award) => award === null)
  ) {
    return null;
  }

  return {
    id: value.id,
    pairingId: value.pairingId,
    judgeName: value.judgeName,
    provenance: value.provenance,
    lifecycleStatus: value.lifecycleStatus,
    submitted: value.submitted,
    revisionNumber: value.revisionNumber as number,
    pairing: { tournamentId: value.pairing.tournamentId },
    scores: scores as AdminBallotScore[],
    awardNominations: awardNominations as AdminBallotAward[],
  };
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function mapFailure(response: Response): Promise<AdminBallotFailure> {
  if (response.status === 401) return { kind: "ANONYMOUS" };
  if (response.status === 403 || response.status === 404) {
    return { kind: "FORBIDDEN" };
  }
  if (response.status === 400) {
    const body = await readJson(response);
    return {
      kind: "INVALID",
      error:
        isObject(body) && typeof body.error === "string"
          ? body.error
          : "INVALID_REQUEST",
    };
  }
  if (response.status === 409) {
    const body = await readJson(response);
    return {
      kind: "CONFLICT",
      error:
        isObject(body) && typeof body.error === "string"
          ? body.error
          : "MUTATION_CONFLICT",
    };
  }
  return { kind: "UNAVAILABLE" };
}

export async function loadAdminBallotPairings(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminBallotPairingsResult> {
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
    return { kind: "SUCCESS", pairings: pairings as AdminBallotPairing[] };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function loadAdminBallotTeamMembers(
  teamId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminBallotMembersResult> {
  try {
    const response = await fetchImplementation(
      `/api/team-members?teamId=${encodeURIComponent(teamId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return mapFailure(response);
    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const members = value.map(parseTeamMember);
    if (members.some((member) => member === null)) {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "SUCCESS", members: members as AdminBallotTeamMember[] };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function loadAdminEditableBallot(
  ballotId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminEditableBallotResult> {
  try {
    const response = await fetchImplementation(
      `/api/ballots?id=${encodeURIComponent(ballotId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return mapFailure(response);
    const ballot = parseEditableBallot(await readJson(response));
    return ballot
      ? { kind: "SUCCESS", ballot }
      : { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function updateAdminPairingAllLoss(
  pairingId: string,
  checked: boolean,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminAllLossResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/pairings",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: pairingId, allLossPenalty: checked }),
      },
      fetchImplementation
    );
    return response.ok ? { kind: "SUCCESS" } : mapFailure(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

async function mutateAdminBallot(
  input:
    | Readonly<{
        method: "POST";
        pairingId: string;
        content: AdminBallotContent;
      }>
    | Readonly<{
        method: "PATCH";
        ballotId: string;
        expectedRevisionNumber: number;
        reason: string;
        content: AdminBallotContent;
      }>,
  fetchImplementation: BrowserFetch
): Promise<AdminBallotMutationResult> {
  try {
    const body =
      input.method === "POST"
        ? { pairingId: input.pairingId, ...input.content }
        : {
            ballotId: input.ballotId,
            expectedRevisionNumber: input.expectedRevisionNumber,
            reason: input.reason,
            ...input.content,
          };
    const response = await authenticatedMutationFetch(
      "/api/ballots",
      {
        method: input.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      fetchImplementation
    );
    if (!response.ok) return mapFailure(response);
    const value = await readJson(response);
    const ballot = parseEditableBallot(value);
    if (
      !ballot ||
      !isObject(value) ||
      typeof value.prosecutionTotal !== "number" ||
      typeof value.defenseTotal !== "number" ||
      typeof value.margin !== "number"
    ) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      ballot,
      prosecutionTotal: value.prosecutionTotal,
      defenseTotal: value.defenseTotal,
      margin: value.margin,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export function createAdminPaperBallot(
  input: Readonly<{ pairingId: string; content: AdminBallotContent }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateAdminBallot(
    { method: "POST", pairingId: input.pairingId, content: input.content },
    fetchImplementation
  );
}

export function correctAdminPaperBallot(
  input: Readonly<{
    ballotId: string;
    expectedRevisionNumber: number;
    reason: string;
    content: AdminBallotContent;
  }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateAdminBallot(
    {
      method: "PATCH",
      ballotId: input.ballotId,
      expectedRevisionNumber: input.expectedRevisionNumber,
      reason: input.reason,
      content: input.content,
    },
    fetchImplementation
  );
}
