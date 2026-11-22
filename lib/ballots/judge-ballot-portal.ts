import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

export type TournamentOption = Readonly<{
  id: string;
  name: string;
  rounds: number;
  format: "4v4" | "6v6";
}>;

export function selectAuthorizedJudgeTournament(
  tournaments: readonly TournamentOption[],
  requestedTournamentId: string | null
) {
  return (
    tournaments.find(({ id }) => id === requestedTournamentId) ?? tournaments[0]
  );
}

type TournamentMembershipOption = TournamentOption &
  Readonly<{ roles: readonly string[] }>;

export type TeamSummary = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
}>;

export type JudgePairing = Readonly<{
  id: string;
  tournamentId: string;
  roundNumber: number;
  room: string | null;
  isChampionship: boolean;
  prosecutionTeam: TeamSummary;
  defenseTeam: TeamSummary;
  roleAssignments: readonly JudgeRoleAssignment[];
  teamMembers: readonly JudgeTeamMember[];
}>;

// Imported TeamMembers for a pairing's two teams: award candidates and the
// participants a Judge may record on the Round roster. `id` is absent only in
// responses from older servers, where participant selection is unavailable.
export type JudgeTeamMember = Readonly<{
  id?: string;
  side: "P" | "D";
  name: string;
  preferredRole: "Attorney" | "Witness" | "Both" | null;
}>;

export type JudgeRoleAssignment = Readonly<{
  side: "P" | "D";
  role:
    | "opening"
    | "closing"
    | "direct_attorney"
    | "witness"
    | "cross_attorney";
  witnessSlot: number | null;
  participantName: string;
  memberId?: string;
}>;

export type RosterRole = JudgeRoleAssignment["role"];

export type SavedBallotScore = Readonly<{
  side: "P" | "D";
  category: string;
  slot: number | null;
  // null: a draft Comment saved before its score was entered.
  value: number | null;
  comment: string | null;
}>;

export type SavedAwardNomination = Readonly<{
  category: "attorney" | "witness";
  side: "P" | "D";
  rank: number;
  studentName: string;
}>;

export type JudgeBallot = Readonly<{
  id: string;
  pairingId: string;
  judgeName: string;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
  winnerTeamId: string | null;
  margin: number | null;
  generalComments: string | null;
  provenance: "JUDGE_ONLINE";
  lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED";
  submitted: boolean;
  scores: readonly SavedBallotScore[];
  awardNominations: readonly SavedAwardNomination[];
}>;

export type ScoreField = Readonly<{
  key: string;
  side: "P" | "D";
  category: string;
  slot: number | null;
  label: string;
  participantName: string | null;
  value: string;
  comment: string;
}>;

export type AwardField = Readonly<{
  key: string;
  category: "attorney" | "witness";
  rank: number;
  side: "" | "P" | "D";
  studentName: string;
}>;

export type JudgeBallotContent = Readonly<{
  scores: readonly Readonly<{
    side: "P" | "D";
    category: string;
    slot: number | null;
    value: number | null;
    comment: string | null;
  }>[];
  awardNominations: readonly SavedAwardNomination[];
  generalComments: string | null;
}>;

type RequestFailure =
  | Readonly<{ kind: "AUTHENTICATION_REQUIRED" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "CONFLICT" }>
  | Readonly<{ kind: "INVALID" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type TournamentResult =
  | Readonly<{ kind: "OK"; tournaments: readonly TournamentOption[] }>
  | RequestFailure;
export type PairingResult =
  | Readonly<{ kind: "OK"; pairings: readonly JudgePairing[] }>
  | RequestFailure;
export type BallotResult =
  | Readonly<{
      kind: "OK";
      ballot: JudgeBallot | null;
      revisionNumber?: number;
    }>
  | RequestFailure;
export type BallotMutationResult =
  | Readonly<{
      kind: "OK";
      ballot: JudgeBallot;
      revisionNumber: number;
    }>
  | RequestFailure;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function failureForStatus(status: number): RequestFailure {
  if (status === 401) return { kind: "AUTHENTICATION_REQUIRED" };
  if (status === 403 || status === 404) return { kind: "FORBIDDEN" };
  if (status === 409) return { kind: "CONFLICT" };
  if (status === 400 || status === 413 || status === 422) {
    return { kind: "INVALID" };
  }
  return { kind: "UNAVAILABLE" };
}

function stringValue(value: unknown): value is string {
  return typeof value === "string";
}

function nullableString(value: unknown): value is string | null {
  return value === null || stringValue(value);
}

function nullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function parseTeam(value: unknown): TeamSummary | null {
  if (
    !isObject(value) ||
    !stringValue(value.id) ||
    !stringValue(value.teamNumber) ||
    !nullableString(value.name)
  ) {
    return null;
  }
  return { id: value.id, teamNumber: value.teamNumber, name: value.name };
}

function parseRoleAssignment(value: unknown): JudgeRoleAssignment | null {
  if (
    !isObject(value) ||
    (value.side !== "P" && value.side !== "D") ||
    !["opening", "closing", "direct_attorney", "witness", "cross_attorney"].includes(
      String(value.role)
    ) ||
    (value.witnessSlot !== null && !Number.isSafeInteger(value.witnessSlot)) ||
    !stringValue(value.participantName) ||
    !value.participantName.trim()
  ) {
    return null;
  }
  if (value.memberId !== undefined && (!stringValue(value.memberId) || !value.memberId)) {
    return null;
  }
  return {
    side: value.side,
    role: value.role as JudgeRoleAssignment["role"],
    witnessSlot: value.witnessSlot as number | null,
    participantName: value.participantName,
    ...(value.memberId ? { memberId: value.memberId as string } : {}),
  };
}

function parseTeamMember(value: unknown): JudgeTeamMember | null {
  if (
    !isObject(value) ||
    (value.side !== "P" && value.side !== "D") ||
    !stringValue(value.name) ||
    !value.name.trim() ||
    (value.preferredRole !== null &&
      value.preferredRole !== "Attorney" &&
      value.preferredRole !== "Witness" &&
      value.preferredRole !== "Both")
  ) {
    return null;
  }
  if (value.id !== undefined && (!stringValue(value.id) || !value.id)) return null;
  return {
    ...(value.id ? { id: value.id as string } : {}),
    side: value.side,
    name: value.name,
    preferredRole: value.preferredRole as JudgeTeamMember["preferredRole"],
  };
}

function parseTournament(value: unknown): TournamentMembershipOption | null {
  if (
    !isObject(value) ||
    !stringValue(value.id) ||
    !stringValue(value.name) ||
    !Number.isSafeInteger(value.rounds) ||
    (value.format !== "4v4" && value.format !== "6v6") ||
    !Array.isArray(value.roles) ||
    value.roles.some((role) => !stringValue(role))
  ) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    rounds: value.rounds as number,
    format: value.format,
    roles: value.roles as string[],
  };
}

function parsePairing(value: unknown): JudgePairing | null {
  if (
    !isObject(value) ||
    !stringValue(value.id) ||
    !stringValue(value.tournamentId) ||
    !Number.isSafeInteger(value.roundNumber) ||
    !nullableString(value.room) ||
    typeof value.isChampionship !== "boolean" ||
    !Array.isArray(value.roleAssignments)
  ) {
    return null;
  }
  const prosecutionTeam = parseTeam(value.prosecutionTeam);
  const defenseTeam = parseTeam(value.defenseTeam);
  const roleAssignments = value.roleAssignments.map(parseRoleAssignment);
  // Older responses without a member list simply offer free-text awards.
  const teamMembers = Array.isArray(value.teamMembers)
    ? value.teamMembers.map(parseTeamMember)
    : [];
  if (
    !prosecutionTeam ||
    !defenseTeam ||
    roleAssignments.some((assignment) => !assignment) ||
    teamMembers.some((member) => !member)
  ) {
    return null;
  }
  return {
    id: value.id,
    tournamentId: value.tournamentId,
    roundNumber: value.roundNumber as number,
    room: value.room,
    isChampionship: value.isChampionship,
    prosecutionTeam,
    defenseTeam,
    roleAssignments: roleAssignments as JudgeRoleAssignment[],
    teamMembers: teamMembers as JudgeTeamMember[],
  };
}

function parseScore(value: unknown): SavedBallotScore | null {
  if (
    !isObject(value) ||
    (value.side !== "P" && value.side !== "D") ||
    !stringValue(value.category) ||
    (value.slot !== null && !Number.isSafeInteger(value.slot)) ||
    (value.value !== null && !Number.isSafeInteger(value.value)) ||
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

function parseAward(value: unknown): SavedAwardNomination | null {
  if (
    !isObject(value) ||
    (value.category !== "attorney" && value.category !== "witness") ||
    (value.side !== "P" && value.side !== "D") ||
    !Number.isSafeInteger(value.rank) ||
    !stringValue(value.studentName)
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

function parseBallot(value: unknown): JudgeBallot | null {
  if (
    !isObject(value) ||
    !stringValue(value.id) ||
    !stringValue(value.pairingId) ||
    !stringValue(value.judgeName) ||
    !nullableNumber(value.prosecutionTotal) ||
    !nullableNumber(value.defenseTotal) ||
    !nullableString(value.winnerTeamId) ||
    !nullableNumber(value.margin) ||
    !nullableString(value.generalComments) ||
    value.provenance !== "JUDGE_ONLINE" ||
    !["DRAFT", "SUBMITTED", "REOPENED"].includes(
      String(value.lifecycleStatus)
    ) ||
    typeof value.submitted !== "boolean" ||
    !Array.isArray(value.scores) ||
    !Array.isArray(value.awardNominations)
  ) {
    return null;
  }
  const scores = value.scores.map(parseScore);
  const awardNominations = value.awardNominations.map(parseAward);
  if (scores.some((score) => !score) || awardNominations.some((award) => !award)) {
    return null;
  }
  return {
    id: value.id,
    pairingId: value.pairingId,
    judgeName: value.judgeName,
    prosecutionTotal: value.prosecutionTotal,
    defenseTotal: value.defenseTotal,
    winnerTeamId: value.winnerTeamId,
    margin: value.margin,
    generalComments: value.generalComments,
    provenance: value.provenance,
    lifecycleStatus: value.lifecycleStatus as JudgeBallot["lifecycleStatus"],
    submitted: value.submitted,
    scores: scores as SavedBallotScore[],
    awardNominations: awardNominations as SavedAwardNomination[],
  };
}

async function readBallotResponse(response: Response): Promise<BallotMutationResult> {
  if (!response.ok) return failureForStatus(response.status);
  const value = await readJson(response);
  if (!isObject(value) || !Number.isSafeInteger(value.revisionNumber)) {
    return { kind: "UNAVAILABLE" };
  }
  const ballot = parseBallot(value.ballot);
  if (!ballot) return { kind: "UNAVAILABLE" };
  return {
    kind: "OK",
    ballot,
    revisionNumber: value.revisionNumber as number,
  };
}

function getWitnessCount(format: "4v4" | "6v6") {
  return format === "4v4" ? 2 : 3;
}

function fieldKey(side: "P" | "D", category: string, slot: number | null) {
  return `${side}:${category}:${slot ?? "none"}`;
}

// The Round roster role performed in one score category. Both witness score
// categories belong to the same witness performer.
export function rosterRoleForCategory(category: string): RosterRole | null {
  switch (category) {
    case "opening":
    case "closing":
      return category;
    case "direct_exam":
      return "direct_attorney";
    case "witness_direct":
    case "witness_cross":
      return "witness";
    case "cross_exam":
      return "cross_attorney";
    default:
      return null;
  }
}

export function findRoleAssignment(
  roleAssignments: readonly JudgeRoleAssignment[],
  side: "P" | "D",
  role: RosterRole,
  witnessSlot: number | null
) {
  return roleAssignments.find(
    (candidate) =>
      candidate.side === side &&
      candidate.role === role &&
      candidate.witnessSlot === witnessSlot
  );
}

// The editor's unsaved-change fingerprint. Participant names come from the
// shared Round roster, which saves on its own, so they never mark a Ballot
// as having unsaved changes.
export function ballotEditorFingerprint(input: Readonly<{
  scoreFields: readonly ScoreField[];
  awardFields: readonly AwardField[];
  generalComments: string;
}>) {
  return JSON.stringify({
    scoreFields: input.scoreFields.map(
      ({ key, value, comment }) => [key, value, comment] as const
    ),
    awardFields: input.awardFields,
    generalComments: input.generalComments,
  });
}

export function buildScoreFields(
  format: "4v4" | "6v6",
  savedScores: readonly SavedBallotScore[] = [],
  roleAssignments: readonly JudgeRoleAssignment[] = []
): ScoreField[] {
  const values = new Map(
    savedScores.map((score) => [
      fieldKey(score.side, score.category, score.slot),
      { value: score.value === null ? "" : String(score.value), comment: score.comment ?? "" },
    ])
  );
  const fields: Omit<
    ScoreField,
    "key" | "participantName" | "value" | "comment"
  >[] = [
    { side: "P", category: "opening", slot: null, label: "Opening Statement" },
    { side: "D", category: "opening", slot: null, label: "Opening Statement" },
  ];
  for (let slot = 1; slot <= getWitnessCount(format); slot += 1) {
    for (const side of ["P", "D"] as const) {
      fields.push(
        { side, category: "direct_exam", slot, label: "Directing Attorney" },
        { side, category: "witness_direct", slot, label: "Witness on Direct" },
        { side, category: "witness_cross", slot, label: "Witness on Cross" },
        { side, category: "cross_exam", slot, label: "Crossing Attorney" }
      );
    }
  }
  fields.push(
    { side: "P", category: "closing", slot: null, label: "Closing Argument" },
    { side: "D", category: "closing", slot: null, label: "Closing Argument" }
  );
  return fields.map((field) => {
    const key = fieldKey(field.side, field.category, field.slot);
    const saved = values.get(key);
    const role = rosterRoleForCategory(field.category);
    const assignment = role
      ? findRoleAssignment(roleAssignments, field.side, role, field.slot)
      : undefined;
    return {
      ...field,
      key,
      participantName: assignment?.participantName ?? null,
      value: saved?.value ?? "",
      comment: saved?.comment ?? "",
    };
  });
}

export function buildAwardFields(
  savedAwards: readonly SavedAwardNomination[] = []
): AwardField[] {
  const values = new Map(
    savedAwards.map((award) => [
      `${award.category}:${award.rank}`,
      award,
    ])
  );
  const fields: AwardField[] = [];
  for (const category of ["attorney", "witness"] as const) {
    for (let rank = 1; rank <= 4; rank += 1) {
      const key = `${category}:${rank}`;
      const saved = values.get(key);
      fields.push({
        key,
        category,
        rank,
        side: saved?.side ?? "",
        studentName: saved?.studentName ?? "",
      });
    }
  }
  return fields;
}

// Award candidates for one rank: the complete imported rosters of both teams
// in the pairing, in both categories. Roles are not known in advance (the
// workbook has no reliable role column), so nothing is filtered by preferred
// role or Round roster. Only a member already ranked elsewhere in the SAME
// category is excluded; the same student may be ranked in both categories.
export function awardCandidates(
  award: AwardField,
  awards: readonly AwardField[],
  pairing: Pick<JudgePairing, "teamMembers">
): readonly JudgeTeamMember[] {
  const used = new Set(
    awards
      .filter(
        (item) =>
          item.category === award.category && item.key !== award.key && item.studentName.trim()
      )
      .map((item) => `${item.side}:${item.studentName.trim()}`)
  );
  return pairing.teamMembers.filter((member) => !used.has(`${member.side}:${member.name}`));
}

export function calculateBallotPreview(scoreFields: readonly ScoreField[]) {
  const complete =
    scoreFields.length > 0 &&
    scoreFields.every((field) => {
      const value = Number(field.value);
      return (
        field.value !== "" &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        value <= 10
      );
    });
  const total = (side: "P" | "D") =>
    scoreFields
      .filter((field) => field.side === side)
      .reduce((sum, field) => {
        const value = Number(field.value);
        return sum + (Number.isInteger(value) && value >= 0 && value <= 10 ? value : 0);
      }, 0);
  const prosecutionTotal = total("P");
  const defenseTotal = total("D");
  const winner =
    prosecutionTotal > defenseTotal
      ? ("P" as const)
      : defenseTotal > prosecutionTotal
        ? ("D" as const)
        : ("TIE" as const);
  return {
    complete,
    prosecutionTotal,
    defenseTotal,
    differential: Math.abs(prosecutionTotal - defenseTotal),
    winner,
    prosecutionBallotWins: winner === "P" ? 1 : winner === "TIE" ? 0.5 : 0,
    defenseBallotWins: winner === "D" ? 1 : winner === "TIE" ? 0.5 : 0,
  };
}

export function createJudgeBallotContent(input: Readonly<{
  scoreFields: readonly ScoreField[];
  awardFields: readonly AwardField[];
  generalComments: string;
  requireComplete: boolean;
}>):
  | Readonly<{ kind: "READY"; content: JudgeBallotContent }>
  | Readonly<{ kind: "INCOMPLETE" }> {
  const scores: Array<JudgeBallotContent["scores"][number]> = [];
  for (const field of input.scoreFields) {
    if (field.value === "") {
      if (input.requireComplete) return { kind: "INCOMPLETE" };
      // A draft keeps a Comment whose score is not entered yet: it is saved
      // with no score (never as zero) so the text is never discarded.
      const comment = field.comment.trim();
      if (comment) {
        scores.push({ side: field.side, category: field.category, slot: field.slot, value: null, comment });
      }
      continue;
    }
    const value = Number(field.value);
    if (!Number.isSafeInteger(value) || value < 0 || value > 10) {
      return { kind: "INCOMPLETE" };
    }
    scores.push({
      side: field.side,
      category: field.category,
      slot: field.slot,
      value,
      comment: field.comment.trim() || null,
    });
  }
  const awardNominations: SavedAwardNomination[] = [];
  for (const award of input.awardFields) {
    const studentName = award.studentName.trim();
    if (!award.side && !studentName) continue;
    if (!award.side || !studentName) return { kind: "INCOMPLETE" };
    awardNominations.push({
      category: award.category,
      side: award.side,
      rank: award.rank,
      studentName,
    });
  }
  return {
    kind: "READY",
    content: {
      scores,
      awardNominations,
      generalComments: input.generalComments.trim() || null,
    },
  };
}

// True only when the Ballot the server returned after a save holds exactly the
// content that was sent: every score (or its absence), every Comment, every
// award nomination, and General Comments. "Draft saved" and clearing the local
// recovery copy depend on this, so a field the server did not keep is never
// reported as saved.
export function savedBallotMatchesContent(
  ballot: Pick<JudgeBallot, "scores" | "awardNominations" | "generalComments">,
  content: JudgeBallotContent
) {
  const scoreEntries = (scores: JudgeBallotContent["scores"]) =>
    scores
      .map(
        (score) =>
          `${fieldKey(score.side, score.category, score.slot)}=${score.value ?? ""}|${score.comment?.trim() ?? ""}`
      )
      .sort();
  const awardEntries = (awards: readonly SavedAwardNomination[]) =>
    awards.map((award) => `${award.category}:${award.rank}=${award.side}|${award.studentName.trim()}`).sort();
  return (
    JSON.stringify(scoreEntries(ballot.scores)) === JSON.stringify(scoreEntries(content.scores)) &&
    JSON.stringify(awardEntries(ballot.awardNominations)) ===
      JSON.stringify(awardEntries(content.awardNominations)) &&
    (ballot.generalComments?.trim() || null) === (content.generalComments?.trim() || null)
  );
}

export async function loadJudgeTournaments(
  fetchImplementation: BrowserFetch = fetch
): Promise<TournamentResult> {
  try {
    const response = await fetchImplementation("/api/tournaments", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return failureForStatus(response.status);
    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const tournaments = value.map(parseTournament);
    if (tournaments.some((tournament) => !tournament)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "OK",
      tournaments: (tournaments as TournamentMembershipOption[])
        .filter(({ roles }) => roles.includes("JUDGE"))
        .map(({ id, name, rounds, format }) => ({ id, name, rounds, format })),
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function loadAssignedJudgePairings(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<PairingResult> {
  try {
    const response = await fetchImplementation(
      `/api/judge/pairings?tournamentId=${encodeURIComponent(tournamentId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return failureForStatus(response.status);
    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const pairings = value.map(parsePairing);
    if (pairings.some((pairing) => !pairing)) return { kind: "UNAVAILABLE" };
    return { kind: "OK", pairings: pairings as JudgePairing[] };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function loadJudgeBallot(
  pairingId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<BallotResult> {
  try {
    const response = await fetchImplementation(
      `/api/judge/ballots?pairingId=${encodeURIComponent(pairingId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return failureForStatus(response.status);
    const value = await readJson(response);
    if (!isObject(value)) return { kind: "UNAVAILABLE" };
    if (value.ballot === null && Object.keys(value).length === 1) {
      return { kind: "OK", ballot: null };
    }
    const ballot = parseBallot(value.ballot);
    if (!ballot || !Number.isSafeInteger(value.revisionNumber)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "OK",
      ballot,
      revisionNumber: value.revisionNumber as number,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function saveJudgeBallot(
  input: Readonly<{
    pairingId: string;
    ballotId: string | null;
    expectedRevisionNumber: number | null;
    content: JudgeBallotContent;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<BallotMutationResult> {
  try {
    const existing = Boolean(input.ballotId);
    const response = await authenticatedMutationFetch(
      "/api/judge/ballots",
      {
        method: existing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          existing
            ? {
                action: "SAVE",
                ballotId: input.ballotId,
                expectedRevisionNumber: input.expectedRevisionNumber,
                ...input.content,
              }
            : { pairingId: input.pairingId, ...input.content }
        ),
      },
      fetchImplementation
    );
    return readBallotResponse(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function submitJudgeBallot(
  input: Readonly<{
    ballotId: string;
    expectedRevisionNumber: number;
    content: JudgeBallotContent;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<BallotMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/judge/ballots",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SUBMIT",
          ballotId: input.ballotId,
          expectedRevisionNumber: input.expectedRevisionNumber,
          ...input.content,
        }),
      },
      fetchImplementation
    );
    return readBallotResponse(response);
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export type RosterRoleSaveResult =
  | Readonly<{ kind: "OK"; roleAssignments: readonly JudgeRoleAssignment[] }>
  // Another Judge or ADMIN changed this role first; nothing was written.
  | Readonly<{ kind: "CHANGED"; roleAssignments: readonly JudgeRoleAssignment[] }>
  | Readonly<{ kind: "BALLOT_SUBMITTED" }>
  | RequestFailure;

function parseRoleAssignments(value: unknown) {
  if (!isObject(value) || !Array.isArray(value.roleAssignments)) return null;
  const roleAssignments = value.roleAssignments.map(parseRoleAssignment);
  return roleAssignments.some((assignment) => !assignment)
    ? null
    : (roleAssignments as JudgeRoleAssignment[]);
}

// Records one participant on the shared Round roster (memberId null clears the
// role). expectedMemberId is the participant this Judge last saw for the role.
export async function saveJudgeRosterRole(
  input: Readonly<{
    pairingId: string;
    side: "P" | "D";
    role: RosterRole;
    witnessSlot: number | null;
    memberId: string | null;
    expectedMemberId: string | null;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<RosterRoleSaveResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/rosters",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    const value = await readJson(response);
    if (response.status === 409 && isObject(value)) {
      if (value.error === "BALLOT_SUBMITTED") return { kind: "BALLOT_SUBMITTED" };
      const current = parseRoleAssignments(value);
      if (value.error === "CONCURRENT_MODIFICATION" && current) {
        return { kind: "CHANGED", roleAssignments: current };
      }
    }
    if (!response.ok) return failureForStatus(response.status);
    const roleAssignments = parseRoleAssignments(value);
    return roleAssignments
      ? { kind: "OK", roleAssignments }
      : { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
