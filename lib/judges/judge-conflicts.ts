// Tournament-scoped Judge conflict declarations and self-service assignment
// protection rules. Pure module (no database or server imports) shared by the
// Judge Portal, Pairings assignment checks, and Admin Judges roster.

import {
  judgeAvailableFor,
  type JudgeAvailability,
  type JudgeAvailabilityPosition,
} from "./judge-availability";

export const JUDGE_CONFLICT_DECLARATION_MARKER =
  "trialtabJudgeConflictDeclaration";
export const JUDGE_CONFLICT_DECLARATION_VERSION = 1;
export const JUDGE_CONFLICT_NOTE_MAX_LENGTH = 200;
export const JUDGE_CONFLICT_MAX_TEAMS = 200;

export type JudgeConflictDeclarationStatus =
  | "NOT_SUBMITTED"
  | "NO_CONFLICTS"
  | "HAS_CONFLICTS"
  | "INVALID";

export type JudgeConflictDeclaration = Readonly<{
  status: JudgeConflictDeclarationStatus;
  updatedAt: string | null;
}>;

export type AdminJudgeConflict = Readonly<{
  teamId: string;
  teamNumber: string;
  teamName: string | null;
  note: string | null;
}>;

export type ExistingJudgeAssignmentConstraint = Readonly<{
  roundNumber: number;
  isChampionship: boolean;
  position: JudgeAvailabilityPosition | null;
  prosecutionId: string;
  defenseId: string;
}>;

export type AssignmentCompatibilityResult =
  | Readonly<{ kind: "OK" }>
  | Readonly<{
      kind: "UNAVAILABLE";
      roundNumber: number;
      isChampionship: boolean;
      position: JudgeAvailabilityPosition;
    }>
  | Readonly<{
      kind: "TEAM_CONFLICT";
      teamId: string;
      roundNumber: number;
      isChampionship: boolean;
    }>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    Number.isFinite(Date.parse(value))
  );
}

export function parseJudgeConflictDeclaration(
  notes: string | null | undefined
): JudgeConflictDeclaration {
  if (typeof notes !== "string" || notes.trim().length === 0) {
    return Object.freeze({ status: "NOT_SUBMITTED", updatedAt: null });
  }
  let document: unknown;
  try {
    document = JSON.parse(notes);
  } catch {
    return Object.freeze({ status: "NOT_SUBMITTED", updatedAt: null });
  }
  if (!isPlainObject(document) || !(JUDGE_CONFLICT_DECLARATION_MARKER in document)) {
    return Object.freeze({ status: "NOT_SUBMITTED", updatedAt: null });
  }
  const allowedKeys = [
    JUDGE_CONFLICT_DECLARATION_MARKER,
    "status",
    "updatedAt",
  ];
  if (
    document[JUDGE_CONFLICT_DECLARATION_MARKER] !==
      JUDGE_CONFLICT_DECLARATION_VERSION ||
    Object.keys(document).some((key) => !allowedKeys.includes(key)) ||
    (document.status !== "NO_CONFLICTS" &&
      document.status !== "HAS_CONFLICTS") ||
    !isIsoTimestamp(document.updatedAt)
  ) {
    return Object.freeze({ status: "INVALID", updatedAt: null });
  }
  return Object.freeze({
    status: document.status,
    updatedAt: document.updatedAt,
  });
}

export function serializeJudgeConflictDeclaration(
  input: Readonly<{
    status: "NO_CONFLICTS" | "HAS_CONFLICTS";
    updatedAt: string;
  }>
) {
  return JSON.stringify({
    [JUDGE_CONFLICT_DECLARATION_MARKER]: JUDGE_CONFLICT_DECLARATION_VERSION,
    status: input.status,
    updatedAt: input.updatedAt,
  });
}

export function resolveEffectiveConflictDeclaration(
  declaration: JudgeConflictDeclaration,
  conflictCount: number
): JudgeConflictDeclaration {
  if (declaration.status === "INVALID") {
    return declaration;
  }
  if (conflictCount > 0) {
    return Object.freeze({
      status: "HAS_CONFLICTS",
      updatedAt: declaration.updatedAt,
    });
  }
  if (declaration.status === "NO_CONFLICTS") {
    return declaration;
  }
  return Object.freeze({
    status: "NOT_SUBMITTED",
    updatedAt: null,
  });
}

export function normalizeConflictNote(value: unknown): string | null | "INVALID" {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return "INVALID";
  const cleaned = value.trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length > JUDGE_CONFLICT_NOTE_MAX_LENGTH) return "INVALID";
  if (/[\u0000-\u001f\u007f]/u.test(cleaned)) return "INVALID";
  return cleaned;
}

export function judgeHasTeamConflict(
  conflictTeamIds: Iterable<string>,
  pairing: Readonly<{ prosecutionId: string; defenseId: string }>
) {
  for (const teamId of conflictTeamIds) {
    if (teamId === pairing.prosecutionId || teamId === pairing.defenseId) {
      return true;
    }
  }
  return false;
}

export function findConflictingExistingAssignment(
  nextAvailability: JudgeAvailability,
  conflictTeamIds: ReadonlySet<string>,
  existingAssignments: readonly ExistingJudgeAssignmentConstraint[]
): AssignmentCompatibilityResult {
  for (const assignment of existingAssignments) {
    if (
      assignment.position !== null &&
      !judgeAvailableFor(
        nextAvailability,
        {
          roundNumber: assignment.roundNumber,
          isChampionship: assignment.isChampionship,
        },
        assignment.position
      )
    ) {
      return {
        kind: "UNAVAILABLE",
        roundNumber: assignment.roundNumber,
        isChampionship: assignment.isChampionship,
        position: assignment.position,
      };
    }
    if (conflictTeamIds.has(assignment.prosecutionId)) {
      return {
        kind: "TEAM_CONFLICT",
        teamId: assignment.prosecutionId,
        roundNumber: assignment.roundNumber,
        isChampionship: assignment.isChampionship,
      };
    }
    if (conflictTeamIds.has(assignment.defenseId)) {
      return {
        kind: "TEAM_CONFLICT",
        teamId: assignment.defenseId,
        roundNumber: assignment.roundNumber,
        isChampionship: assignment.isChampionship,
      };
    }
  }
  return { kind: "OK" };
}

export function describeJudgeConflictSummary(
  declaration: JudgeConflictDeclaration | undefined,
  conflicts: readonly Pick<AdminJudgeConflict, "teamNumber">[] | undefined
) {
  const list = conflicts ?? [];
  const effective = resolveEffectiveConflictDeclaration(
    declaration ?? { status: "NOT_SUBMITTED", updatedAt: null },
    list.length
  );
  if (effective.status === "INVALID") return "Conflict declaration invalid";
  if (effective.status === "NO_CONFLICTS") return "No conflicts confirmed";
  if (effective.status === "HAS_CONFLICTS") {
    const numbers = list.map((item) => item.teamNumber).join(", ");
    return numbers
      ? `Conflicts: ${numbers}`
      : `${list.length} conflict${list.length === 1 ? "" : "s"}`;
  }
  return "Not submitted";
}
