import { caseSideLabel } from "@/lib/case-sides";
import {
  buildScoreFields,
  type JudgeRoleAssignment,
  type ScoreField,
  type TeamSummary,
} from "@/lib/ballots/judge-ballot-portal";

// Participant-facing Judge feedback.
//
// Numerical scores, totals, results, and Individual Awards are confidential and
// are never distributed to teams. This module is the only path from a Ballot to
// the printable feedback document, and its types carry no score, total, result,
// or award field at all: a value that is not in the projection cannot be
// printed, hidden, or leaked through markup. Nothing here writes anything.

export type FeedbackSide = "P" | "D";

// One written comment, detached from its score. Built either from the Judge
// Portal's editor state (feedbackCommentsFromScoreFields) or from the
// ADMIN-only feedback read, which never selects score values.
export type FeedbackComment = Readonly<{
  side: FeedbackSide;
  category: string;
  slot: number | null;
  comment: string;
}>;

export type JudgeFeedbackSource = Readonly<{
  tournamentName: string;
  format: "4v4" | "6v6";
  roundNumber: number;
  isChampionship: boolean;
  prosecutionTeam: TeamSummary;
  defenseTeam: TeamSummary;
  judgeName: string | null;
  lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED" | null;
  roleAssignments: readonly JudgeRoleAssignment[];
  comments: readonly FeedbackComment[];
  generalComments: string;
}>;

export type JudgeFeedbackEntry = Readonly<{
  key: string;
  group: string | null;
  label: string;
  participantName: string | null;
  comment: string;
}>;

export type JudgeFeedbackDocument = Readonly<{
  tournamentName: string;
  roundLabel: string;
  team: TeamSummary;
  side: FeedbackSide;
  // "π" / "Δ" and the spelled-out case side ("Plaintiff" / "Defendant").
  sideSymbol: "π" | "Δ";
  sideName: string;
  judgeName: string | null;
  final: boolean;
  entries: readonly JudgeFeedbackEntry[];
  // null when General Comments were excluded (or empty) for this export.
  generalComments: string | null;
  title: string;
}>;

export const PARTICIPANT_NOT_RECORDED = "Participant not recorded";
export const NO_WRITTEN_COMMENTS = "No written comments.";

export function feedbackSideLabel(side: FeedbackSide) {
  return caseSideLabel(side).full;
}

export function feedbackTeamLabel(team: TeamSummary) {
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

export function feedbackRoundLabel(
  source: Pick<JudgeFeedbackSource, "isChampionship" | "roundNumber">
) {
  return source.isChampionship ? "Championship" : `Round ${source.roundNumber}`;
}

// Strips score values from the Judge Portal's editor fields. Only the comment
// text and the field identity survive.
export function feedbackCommentsFromScoreFields(
  fields: readonly ScoreField[]
): FeedbackComment[] {
  return fields.map((field) => ({
    side: field.side,
    category: field.category,
    slot: field.slot,
    comment: field.comment,
  }));
}

// Header text shared by the printed (browser) and generated (batch) PDFs, so
// both say exactly the same thing:
//   NUMT 2026 Fall
//   Round 1 · π · Team 9
//   Judge: Henry Wu
//   Plaintiff · Lincoln Academy
export function feedbackHeaderLines(
  doc: Pick<JudgeFeedbackDocument, "tournamentName" | "roundLabel" | "sideSymbol" | "sideName" | "team" | "judgeName">
) {
  return {
    title: doc.tournamentName,
    subtitle: `${doc.roundLabel} · ${doc.sideSymbol} · Team ${doc.team.teamNumber}`,
    judge: `Judge: ${doc.judgeName ?? "Not recorded"}`,
    detail: doc.team.name ? `${doc.sideName} · ${doc.team.name}` : doc.sideName,
  };
}

function commentKey(side: FeedbackSide, category: string, slot: number | null) {
  return `${side}:${category}:${slot ?? "none"}`;
}

function entryGroup(field: ScoreField, recipient: FeedbackSide) {
  if (field.slot === null) return null;
  const opposing: FeedbackSide = recipient === "P" ? "D" : "P";
  return field.category === "cross_exam"
    ? `${caseSideLabel(opposing).full} Witness ${field.slot}`
    : `${caseSideLabel(recipient).full} Witness ${field.slot}`;
}

const ownWitnessOrder = ["direct_exam", "witness_direct", "witness_cross"];

// The recipient team's own performances, in a stable reading order: opening,
// each of the team's witnesses (directing attorney, witness on direct, witness
// on cross), the team's cross-examinations of opposing witnesses, closing.
function orderedRecipientFields(fields: readonly ScoreField[], recipient: FeedbackSide) {
  const own = fields.filter((field) => field.side === recipient);
  const bySlot = (a: ScoreField, b: ScoreField) => (a.slot ?? 0) - (b.slot ?? 0);
  return [
    ...own.filter((field) => field.category === "opening"),
    ...own
      .filter((field) => ownWitnessOrder.includes(field.category))
      .sort(
        (a, b) =>
          bySlot(a, b) ||
          ownWitnessOrder.indexOf(a.category) - ownWitnessOrder.indexOf(b.category)
      ),
    ...own.filter((field) => field.category === "cross_exam").sort(bySlot),
    ...own.filter((field) => field.category === "closing"),
  ];
}

function filenameSafe(text: string) {
  return text.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
}

// Builds the feedback document for ONE recipient team. Only the recipient's
// category comments are included; the opposing team's comments never enter
// the document. General Comments can discuss both teams; export controls
// include them for both teams by default and the exporting user can exclude
// them per recipient.
// Comment text is preserved exactly as saved (no trimming, rewriting, or
// truncation). Participant names come only from the Round Roster; a missing
// assignment is shown as a neutral placeholder, never guessed.
export function buildJudgeFeedbackDocument(
  source: JudgeFeedbackSource,
  options: Readonly<{ recipient: FeedbackSide; includeGeneralComments: boolean }>
): JudgeFeedbackDocument {
  const { recipient } = options;
  const team = recipient === "P" ? source.prosecutionTeam : source.defenseTeam;
  const comments = new Map(
    source.comments
      .filter((comment) => comment.side === recipient)
      .map((comment) => [
        commentKey(comment.side, comment.category, comment.slot),
        comment.comment,
      ])
  );
  const fields = buildScoreFields(source.format, [], source.roleAssignments);
  const entries = orderedRecipientFields(fields, recipient).map((field) => ({
    key: field.key,
    group: entryGroup(field, recipient),
    label: field.label,
    participantName: field.participantName,
    comment: comments.get(field.key) ?? "",
  }));
  const roundLabel = feedbackRoundLabel(source);
  const generalComments =
    options.includeGeneralComments && source.generalComments.trim() !== ""
      ? source.generalComments
      : null;
  return {
    tournamentName: source.tournamentName,
    roundLabel,
    team,
    side: recipient,
    sideSymbol: caseSideLabel(recipient).symbol,
    sideName: caseSideLabel(recipient).name,
    judgeName: source.judgeName?.trim() ? source.judgeName : null,
    final: source.lifecycleStatus === "SUBMITTED",
    entries,
    generalComments,
    title: filenameSafe(
      `${source.tournamentName} - ${roundLabel} - ${caseSideLabel(recipient).ascii} - Team ${team.teamNumber} - Judge Feedback`
    ),
  };
}

export type FeedbackSourceResult =
  | Readonly<{ kind: "OK"; source: JudgeFeedbackSource }>
  | Readonly<{ kind: "NOT_SUBMITTED" | "UNAVAILABLE" | "FORBIDDEN" | "FAILED" }>;

// ADMIN-only read of a submitted Ballot's comments for feedback distribution.
export async function loadBallotFeedbackSource(
  ballotId: string,
  fetchImpl: typeof fetch = fetch
): Promise<FeedbackSourceResult> {
  try {
    const response = await fetchImpl(
      `/api/ballots/feedback?id=${encodeURIComponent(ballotId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return { kind: body?.error === "BALLOT_NOT_SUBMITTED" ? "NOT_SUBMITTED" : "FAILED" };
    }
    if (response.status === 401 || response.status === 403) return { kind: "FORBIDDEN" };
    if (response.status === 404) return { kind: "UNAVAILABLE" };
    if (!response.ok) return { kind: "FAILED" };
    const source = parseJudgeFeedbackSource(await response.json());
    return source ? { kind: "OK", source } : { kind: "FAILED" };
  } catch {
    return { kind: "FAILED" };
  }
}

export function feedbackSourceErrorMessage(kind: Exclude<FeedbackSourceResult["kind"], "OK">) {
  if (kind === "NOT_SUBMITTED") return "Feedback can be printed only from a submitted Ballot.";
  if (kind === "FORBIDDEN") return "Your ADMIN access to this tournament has changed. Sign in again.";
  if (kind === "UNAVAILABLE") return "This Ballot is no longer available.";
  return "TrialTab could not load this Ballot's feedback. Try again.";
}

// Validates the ADMIN feedback read response. Anything malformed is rejected
// rather than partially printed.
export function parseJudgeFeedbackSource(value: unknown): JudgeFeedbackSource | null {
  if (typeof value !== "object" || value === null) return null;
  const body = value as Record<string, unknown>;
  const team = (input: unknown): TeamSummary | null => {
    if (typeof input !== "object" || input === null) return null;
    const candidate = input as Record<string, unknown>;
    if (typeof candidate.id !== "string" || typeof candidate.teamNumber !== "string") return null;
    if (candidate.name !== null && typeof candidate.name !== "string") return null;
    return { id: candidate.id, teamNumber: candidate.teamNumber, name: candidate.name };
  };
  const side = (input: unknown): input is FeedbackSide => input === "P" || input === "D";
  const slot = (input: unknown): input is number | null =>
    input === null || (typeof input === "number" && Number.isSafeInteger(input));
  const prosecutionTeam = team(body.prosecutionTeam);
  const defenseTeam = team(body.defenseTeam);
  if (
    typeof body.tournamentName !== "string" ||
    (body.format !== "4v4" && body.format !== "6v6") ||
    typeof body.roundNumber !== "number" ||
    typeof body.isChampionship !== "boolean" ||
    !prosecutionTeam ||
    !defenseTeam ||
    (body.judgeName !== null && typeof body.judgeName !== "string") ||
    (body.lifecycleStatus !== "DRAFT" &&
      body.lifecycleStatus !== "SUBMITTED" &&
      body.lifecycleStatus !== "REOPENED") ||
    typeof body.generalComments !== "string" ||
    !Array.isArray(body.comments) ||
    !Array.isArray(body.roleAssignments)
  ) {
    return null;
  }
  const comments: FeedbackComment[] = [];
  for (const item of body.comments as unknown[]) {
    if (typeof item !== "object" || item === null) return null;
    const entry = item as Record<string, unknown>;
    if (!side(entry.side) || typeof entry.category !== "string" || !slot(entry.slot) || typeof entry.comment !== "string") {
      return null;
    }
    comments.push({ side: entry.side, category: entry.category, slot: entry.slot, comment: entry.comment });
  }
  const roleAssignments: JudgeRoleAssignment[] = [];
  for (const item of body.roleAssignments as unknown[]) {
    if (typeof item !== "object" || item === null) return null;
    const entry = item as Record<string, unknown>;
    if (
      !side(entry.side) ||
      typeof entry.role !== "string" ||
      !["opening", "closing", "direct_attorney", "witness", "cross_attorney"].includes(entry.role) ||
      !slot(entry.witnessSlot) ||
      typeof entry.participantName !== "string"
    ) {
      return null;
    }
    roleAssignments.push({
      side: entry.side,
      role: entry.role as JudgeRoleAssignment["role"],
      witnessSlot: entry.witnessSlot,
      participantName: entry.participantName,
    });
  }
  return {
    tournamentName: body.tournamentName,
    format: body.format,
    roundNumber: body.roundNumber,
    isChampionship: body.isChampionship,
    prosecutionTeam,
    defenseTeam,
    judgeName: body.judgeName,
    lifecycleStatus: body.lifecycleStatus,
    roleAssignments,
    comments,
    generalComments: body.generalComments,
  };
}
