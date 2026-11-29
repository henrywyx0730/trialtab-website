// Pure presentation rules for per-pairing Judge assignment on the Pairings
// page. The server (judge-assignment-management.ts) remains the authority for
// every eligibility, conflict, and Ballot-preservation rule.
import {
  judgeAvailableFor,
  UNRESTRICTED_JUDGE_AVAILABILITY,
} from "@/lib/judges/judge-availability";
import { judgeHasTeamConflict } from "@/lib/judges/judge-conflicts";

import type {
  AdminJudge,
  AdminJudgeAssignment,
  AdminJudgeMutationResult,
} from "./admin-judges-client";
import type { AdminPairing } from "./admin-pairings-client";

export type JudgeAssignmentPosition = "PRESIDING" | "SCORING";
export type JudgeAssignmentOperation =
  | "ASSIGN"
  | "REMOVE_ASSIGNMENT"
  | "REACTIVATE_ASSIGNMENT";

export type PairingJudgeAssignment = Readonly<{
  judge: AdminJudge;
  assignment: AdminJudgeAssignment;
}>;

export const JUDGE_ASSIGNMENT_POSITIONS: readonly JudgeAssignmentPosition[] = [
  "PRESIDING",
  "SCORING",
];

export function judgeAssignmentPositionLabel(position: JudgeAssignmentPosition) {
  return position === "PRESIDING" ? "Presiding Judge" : "Scoring Judge";
}

// A Judge is offered for a vacant position only when their access is active,
// they are not already on this Pairing, and they hold no current assignment in
// the same round. This mirrors the previous Judges-page behavior exactly.
export function judgeEligibleForPairing(judge: AdminJudge, pairing: AdminPairing) {
  return (
    judge.accessStatus === "ACTIVE" &&
    !judgeHasTeamConflict(
      (judge.conflicts ?? []).map((conflict) => conflict.teamId),
      pairing
    ) &&
    !judge.assignments.some(
      (assignment) =>
        assignment.pairingId === pairing.id ||
        (assignment.roundNumber === pairing.roundNumber &&
          ["assigned", "submitted", "membership_revoked"].includes(
            assignment.status
          ))
    )
  );
}

// Adds tournament-scoped availability for this Pairing's round and the
// specific position. The Pairings page lists preliminary Pairings only, so
// the championship flag is false here; the server re-checks every request.
export function judgeEligibleForPairingPosition(
  judge: AdminJudge,
  pairing: AdminPairing,
  position: JudgeAssignmentPosition
) {
  return (
    judgeEligibleForPairing(judge, pairing) &&
    judgeAvailableFor(
      judge.availability ?? UNRESTRICTED_JUDGE_AVAILABILITY,
      { roundNumber: pairing.roundNumber, isChampionship: false },
      position
    )
  );
}

export function pairingJudgeAssignments(
  judges: readonly AdminJudge[],
  pairingId: string
): PairingJudgeAssignment[] {
  return judges.flatMap((judge) =>
    judge.assignments
      .filter((assignment) => assignment.pairingId === pairingId)
      .map((assignment) => ({ judge, assignment }))
  );
}

export function judgeAssignmentMutationMessage(
  result: Exclude<AdminJudgeMutationResult, { kind: "SUCCESS" }>,
  operation: JudgeAssignmentOperation
) {
  if (result.kind === "INVALID") {
    if (result.error === "ASSIGNMENT_CONFLICT") {
      return operation === "REACTIVATE_ASSIGNMENT"
        ? "This assignment can no longer be reactivated because its position or Judge has another current assignment. The latest assignments are shown."
        : operation === "REMOVE_ASSIGNMENT"
          ? "This assignment changed or now has Ballot activity, so it was not removed. The latest assignment is shown."
          : "This position or Judge now conflicts with another assignment. The latest assignments are shown.";
    }
    if (result.error === "JUDGE_UNAVAILABLE") {
      return "This Judge is not available for this round or position. The latest Judge availability is shown.";
    }
    if (result.error === "JUDGE_TEAM_CONFLICT") {
      return "This Judge has a declared conflict with a team in this pairing. The latest Judge conflicts are shown.";
    }
    if (
      result.error === "JUDGE_CONFLICT" ||
      result.error === "OPERATION_CONFLICT"
    ) {
      return "Another Judge change completed first. The latest assignments are shown; try again if it is still needed.";
    }
    return "Check the selected Judge and position.";
  }
  if (result.kind === "UNAVAILABLE") {
    return "TrialTab could not complete this assignment change. Try again.";
  }
  if (result.kind === "NOT_FOUND") {
    return "This Judge or assignment is no longer available. The latest assignments have been reloaded.";
  }
  return "Your tournament access changed. Return to the dashboard and refresh.";
}
