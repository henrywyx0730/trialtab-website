// Pure presentation rules for the ADMIN Judges roster. Server authorization,
// invitation verification, and access lifecycle rules stay in the API layer;
// these helpers only describe states the existing backend already reports.
import {
  adminJudgeNeedsAttention,
  describeAdminJudgeAssignment,
  type AdminJudge,
  type AdminJudgeMutationResult,
} from "./admin-judges-client";

// Mirrors the server limits in admin-judge-management.ts and user-email.ts.
export const JUDGE_NAME_MAX_LENGTH = 200;
export const JUDGE_EMAIL_MAX_LENGTH = 254;

export type JudgeRosterFilter = "ALL" | "ACTIVE" | "PENDING" | "ATTENTION";
export type JudgeStatusTone = "ACTIVE" | "PENDING" | "ATTENTION" | "INACTIVE";

const accessLabels = {
  PENDING: "Invitation pending",
  ACTIVE: "Active access",
  REVOKED: "Access revoked",
  DISABLED: "Account disabled",
  CONFLICT: "Access needs review",
} as const satisfies Record<AdminJudge["accessStatus"], string>;

const invitationLabels = {
  NOT_CREATED: "Not invited",
  NOT_SENT: "Invitation not sent",
  PENDING: "Sending",
  ACCEPTED: "Email accepted",
  DELIVERED: "Email delivered",
  FAILED: "Delivery failed",
  EXPIRED: "Invitation expired",
  REVOKED: "Invitation revoked",
  CONFLICT: "Invitation needs review",
  CLAIMED: "Invitation claimed",
} as const satisfies Record<AdminJudge["invitationStatus"], string>;

export function judgeAccessLabel(status: AdminJudge["accessStatus"]) {
  return accessLabels[status];
}

export function judgeInvitationLabel(status: AdminJudge["invitationStatus"]) {
  return invitationLabels[status];
}

export function judgeStatusLabel(judge: AdminJudge) {
  if (judge.identityStatus === "LEGACY_ONLY") return "Not invited";
  if (judge.accessStatus !== "PENDING") return judgeAccessLabel(judge.accessStatus);
  return judgeInvitationLabel(judge.invitationStatus);
}

export function judgeStatusTone(judge: AdminJudge): JudgeStatusTone {
  if (judge.accessStatus === "ACTIVE") return "ACTIVE";
  if (
    judge.accessStatus === "CONFLICT" ||
    ["FAILED", "EXPIRED", "REVOKED", "CONFLICT"].includes(judge.invitationStatus)
  ) {
    return "ATTENTION";
  }
  if (judge.accessStatus === "PENDING") return "PENDING";
  return "INACTIVE";
}

export function judgeRosterSummary(judges: readonly AdminJudge[]) {
  return {
    total: judges.length,
    active: judges.filter((judge) => judge.accessStatus === "ACTIVE").length,
    pending: judges.filter((judge) => judge.accessStatus === "PENDING").length,
    attention: judges.filter(adminJudgeNeedsAttention).length,
  };
}

export function filterJudgeRoster(
  judges: readonly AdminJudge[],
  query: string,
  filter: JudgeRosterFilter
) {
  const normalizedQuery = query.trim().toLowerCase();
  return judges.filter((judge) => {
    const matchesQuery =
      normalizedQuery.length === 0 ||
      [
        judge.name,
        judge.verifiedAccountEmail,
        judge.identityContactEmail,
        judge.legacyContactEmail,
      ].some((value) => value?.toLowerCase().includes(normalizedQuery));
    const matchesFilter =
      filter === "ALL" ||
      (filter === "ACTIVE" && judge.accessStatus === "ACTIVE") ||
      (filter === "PENDING" && judge.accessStatus === "PENDING") ||
      (filter === "ATTENTION" && adminJudgeNeedsAttention(judge));
    return matchesQuery && matchesFilter;
  });
}

// Judges answers WHO may judge. Assignment details are summarized read-only
// here and managed only on the Pairings page.
export function judgeAssignmentSummary(judge: AdminJudge) {
  return {
    total: judge.assignments.length,
    needsBallotReview: judge.assignments.some(
      (assignment) =>
        describeAdminJudgeAssignment(judge, assignment).needsBallotReview
    ),
  };
}

export function judgeAccessActions(judge: AdminJudge) {
  const invitationPending = judge.identityStatus === "PENDING";
  return {
    canInvite: judge.identityStatus === "LEGACY_ONLY",
    canSendInvitation:
      invitationPending && judge.invitationStatus === "NOT_SENT",
    canResendInvitation:
      invitationPending &&
      judge.invitationStatus !== "NOT_SENT" &&
      judge.invitationStatus !== "CONFLICT",
    canRevokeInvitation:
      invitationPending &&
      ["PENDING", "ACCEPTED", "DELIVERED"].includes(judge.invitationStatus),
    canRevokeAccess: judge.accessStatus === "ACTIVE",
    canRestoreAccess: judge.accessStatus === "REVOKED",
    // Claimed, assigned, or otherwise referenced Judges are never deletable.
    canDelete:
      judge.deletable === true &&
      judge.identityStatus !== "CLAIMED" &&
      judge.assignments.length === 0,
  };
}

// The address shown when confirming deletion: the invitation email the
// identity was created for, else the unverified legacy contact email.
export function judgeDeletionEmail(judge: AdminJudge) {
  return judge.identityContactEmail ?? judge.legacyContactEmail ?? null;
}

export type JudgeInvitationErrors = Readonly<{ name?: string; email?: string }>;

// Structural pre-check only; the server's normalizeAuthenticationEmail remains
// the authority for whether an address is acceptable.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@.][^\s@]*$/;

export function validateJudgeInvitation(
  input: Readonly<{ name: string; email: string; requireName: boolean }>
): JudgeInvitationErrors {
  const errors: { name?: string; email?: string } = {};
  if (input.requireName) {
    const name = input.name.trim();
    if (name.length === 0) {
      errors.name = "Enter the Judge's name.";
    } else if (name.length > JUDGE_NAME_MAX_LENGTH) {
      errors.name = `Judge name must be ${JUDGE_NAME_MAX_LENGTH} characters or fewer.`;
    }
  }
  const email = input.email.trim();
  if (email.length === 0) {
    errors.email = "Enter the Judge's email address.";
  } else if (email.length > JUDGE_EMAIL_MAX_LENGTH) {
    errors.email = `Email address must be ${JUDGE_EMAIL_MAX_LENGTH} characters or fewer.`;
  } else if (!EMAIL_SHAPE.test(email)) {
    errors.email = "Enter a valid email address, such as judge@example.org.";
  }
  return errors;
}

export type JudgeAccessOperation =
  | "INVITE"
  | "SEND_INVITATION"
  | "RESEND_INVITATION"
  | "REVOKE_INVITATION"
  | "REVOKE_ACCESS"
  | "RESTORE_ACCESS"
  | "DELETE_JUDGE";

export function judgeAccessMutationMessage(
  result: Exclude<AdminJudgeMutationResult, { kind: "SUCCESS" }>,
  operation: JudgeAccessOperation
) {
  if (result.kind === "INVALID") {
    if (result.error === "JUDGE_CONFLICT") {
      return operation === "INVITE"
        ? "That email is already associated with a Judge in this tournament."
        : "The Judge directory changed before this action completed. The latest information is shown.";
    }
    if (result.error === "JUDGE_NOT_DELETABLE") {
      return "This Judge can no longer be deleted because their account, assignments, or invitation changed. Nothing was deleted. The latest information is shown.";
    }
    if (result.error === "INVITATION_CONFLICT") {
      return "This invitation changed before the action completed. The latest invitation status is shown.";
    }
    if (result.error === "ACCESS_CONFLICT") {
      return operation === "REVOKE_ACCESS"
        ? "Judge access changed before revocation completed. Access was not changed by this request."
        : "Judge access changed before restoration completed. Access was not changed by this request.";
    }
    if (result.error === "OPERATION_CONFLICT" && operation === "DELETE_JUDGE") {
      return "Another Judge-directory change completed first. Nothing was deleted. The latest information is shown.";
    }
    if (result.error === "OPERATION_CONFLICT") {
      return "Another Judge-directory change completed first. The latest information is shown; try this action again if it is still needed.";
    }
    return "Check the Judge name, email, and confirmation details.";
  }
  if (result.kind === "UNAVAILABLE") {
    return "TrialTab could not complete this Judge operation. Try again.";
  }
  if (result.kind === "NOT_FOUND") {
    return operation === "DELETE_JUDGE"
      ? "This Judge is no longer in the roster. The latest directory has been reloaded."
      : "This Judge is no longer available. The latest directory has been reloaded.";
  }
  return "Your tournament access changed. Return to the dashboard and refresh.";
}
