import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";
import {
  judgeAvailabilityFromWire,
  type JudgeAvailability,
} from "@/lib/judges/judge-availability";
import type {
  AdminJudgeConflict,
  JudgeConflictDeclaration,
} from "@/lib/judges/judge-conflicts";

export type AdminJudgeAssignment = Readonly<{
  id: string;
  pairingId: string;
  roundNumber: number;
  room: string | null;
  position: "PRESIDING" | "SCORING" | null;
  status: string;
  ballotStatus: "DRAFT" | "SUBMITTED" | "REOPENED" | null;
  ballotSubmitted: boolean | null;
}>;

export type AdminJudge = Readonly<{
  id: string;
  name: string;
  legacyContactEmail: string | null;
  identityContactEmail: string | null;
  verifiedAccountEmail: string | null;
  identityStatus: "LEGACY_ONLY" | "PENDING" | "CLAIMED";
  invitationStatus:
    | "NOT_CREATED"
    | "NOT_SENT"
    | "PENDING"
    | "ACCEPTED"
    | "DELIVERED"
    | "FAILED"
    | "EXPIRED"
    | "REVOKED"
    | "CONFLICT"
    | "CLAIMED";
  accessStatus: "PENDING" | "ACTIVE" | "REVOKED" | "DISABLED" | "CONFLICT";
  // Tournament-scoped round/position availability. Absent means the server
  // sent no restriction (unrestricted); the server remains the authority.
  availability?: JudgeAvailability;
  conflictDeclaration?: JudgeConflictDeclaration;
  conflicts?: readonly AdminJudgeConflict[];
  // Server-computed: never claimed, no assignments, conflicts, legacy login,
  // or consumed invitation. The server re-checks before deleting.
  deletable?: boolean;
  assignments: readonly AdminJudgeAssignment[];
}>;

export type AdminJudgeAssignmentPresentation = Readonly<{
  label: string;
  needsAttention: boolean;
  canRemove: boolean;
  canReactivate: boolean;
  needsBallotReview: boolean;
}>;

const attentionInvitationStatuses = new Set([
  "FAILED",
  "EXPIRED",
  "CONFLICT",
]);

export function describeAdminJudgeAssignment(
  judge: AdminJudge,
  assignment: AdminJudgeAssignment
): AdminJudgeAssignmentPresentation {
  const hasSubmittedBallot =
    assignment.ballotStatus === "SUBMITTED" &&
    assignment.ballotSubmitted === true;
  if (hasSubmittedBallot) {
    return {
      label: "Submitted · counted",
      needsAttention: false,
      canRemove: false,
      canReactivate: false,
      needsBallotReview: false,
    };
  }

  const hasBallot = assignment.ballotStatus !== null;
  const membershipRevoked = assignment.status === "membership_revoked";
  const accessRestored = judge.accessStatus === "ACTIVE";
  const canRemove = !hasBallot && ["assigned", "membership_revoked"].includes(
    assignment.status
  );
  const canReactivate =
    membershipRevoked &&
    accessRestored &&
    assignment.position !== null &&
    assignment.ballotStatus !== "SUBMITTED";

  if (assignment.ballotStatus === "SUBMITTED") {
    return {
      label: "Submitted Ballot data needs review",
      needsAttention: true,
      canRemove: false,
      canReactivate: false,
      needsBallotReview: true,
    };
  }

  if (assignment.ballotStatus === "REOPENED") {
    if (membershipRevoked && accessRestored) {
      return {
        label: "Reopened · not counted · explicit reactivation required",
        needsAttention: true,
        canRemove: false,
        canReactivate,
        needsBallotReview: false,
      };
    }
    if (membershipRevoked || judge.accessStatus !== "ACTIVE") {
      return {
        label: "Reopened · not counted · manual review required",
        needsAttention: true,
        canRemove: false,
        canReactivate: false,
        needsBallotReview: true,
      };
    }
    return {
      label: "Reopened · not counted",
      needsAttention: true,
      canRemove: false,
      canReactivate: false,
      needsBallotReview: false,
    };
  }

  if (assignment.ballotStatus === "DRAFT") {
    if (membershipRevoked && accessRestored) {
      return {
        label: "Draft saved · not counted · explicit reactivation required",
        needsAttention: true,
        canRemove: false,
        canReactivate,
        needsBallotReview: false,
      };
    }
    if (membershipRevoked || judge.accessStatus !== "ACTIVE") {
      return {
        label: "Draft saved · not counted · manual review required",
        needsAttention: true,
        canRemove: false,
        canReactivate: false,
        needsBallotReview: true,
      };
    }
    return {
      label: "Draft saved · not counted",
      needsAttention: false,
      canRemove: false,
      canReactivate: false,
      needsBallotReview: false,
    };
  }

  if (membershipRevoked && accessRestored) {
    return {
      label: "Access restored · explicit reactivation required",
      needsAttention: true,
      canRemove,
      canReactivate,
      needsBallotReview: false,
    };
  }
  if (membershipRevoked) {
    return {
      label: "Access revoked · assignment can be removed to free this position",
      needsAttention: true,
      canRemove,
      canReactivate: false,
      needsBallotReview: false,
    };
  }
  if (assignment.status === "assigned" && judge.accessStatus === "ACTIVE") {
    return {
      label: "Assigned",
      needsAttention: assignment.position === null,
      canRemove,
      canReactivate: false,
      needsBallotReview: false,
    };
  }

  return {
    label: "Assignment data needs review",
    needsAttention: true,
    canRemove,
    canReactivate: false,
    needsBallotReview: false,
  };
}

export function adminJudgeNeedsAttention(judge: AdminJudge) {
  return (
    judge.accessStatus === "CONFLICT" ||
    attentionInvitationStatuses.has(judge.invitationStatus) ||
    judge.assignments.some(
      (assignment) => describeAdminJudgeAssignment(judge, assignment).needsAttention
    )
  );
}

type AdminJudgeFailure =
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "NOT_FOUND" }>
  | Readonly<{ kind: "INVALID"; error: string }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AdminJudgesResult =
  | Readonly<{ kind: "SUCCESS"; judges: readonly AdminJudge[] }>
  | AdminJudgeFailure;

export type AdminJudgeMutationResult =
  | Readonly<{ kind: "SUCCESS"; deliveryAccepted?: boolean }>
  | AdminJudgeFailure;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseAssignment(value: unknown): AdminJudgeAssignment | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.pairingId !== "string" ||
    !Number.isSafeInteger(value.roundNumber) ||
    !nullableString(value.room) ||
    (value.position !== null &&
      value.position !== "PRESIDING" &&
      value.position !== "SCORING") ||
    typeof value.status !== "string" ||
    (value.ballotSubmitted !== null &&
      typeof value.ballotSubmitted !== "boolean") ||
    (value.ballotStatus !== null &&
      value.ballotStatus !== "DRAFT" &&
      value.ballotStatus !== "SUBMITTED" &&
      value.ballotStatus !== "REOPENED")
  ) {
    return null;
  }
  return {
    id: value.id,
    pairingId: value.pairingId,
    roundNumber: value.roundNumber as number,
    room: value.room,
    position: value.position,
    status: value.status,
    ballotStatus: value.ballotStatus,
    ballotSubmitted: value.ballotSubmitted,
  };
}

function parseConflict(value: unknown): AdminJudgeConflict | null {
  if (
    !isObject(value) ||
    typeof value.teamId !== "string" ||
    typeof value.teamNumber !== "string" ||
    !nullableString(value.teamName) ||
    !nullableString(value.note)
  ) {
    return null;
  }
  return {
    teamId: value.teamId,
    teamNumber: value.teamNumber,
    teamName: value.teamName,
    note: value.note,
  };
}

function parseConflictDeclaration(
  value: unknown
): JudgeConflictDeclaration | null {
  if (
    !isObject(value) ||
    !["NOT_SUBMITTED", "NO_CONFLICTS", "HAS_CONFLICTS", "INVALID"].includes(
      String(value.status)
    ) ||
    !nullableString(value.updatedAt)
  ) {
    return null;
  }
  return {
    status: value.status as JudgeConflictDeclaration["status"],
    updatedAt: value.updatedAt,
  };
}

function parseJudge(value: unknown): AdminJudge | null {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    !nullableString(value.legacyContactEmail) ||
    !nullableString(value.identityContactEmail) ||
    !nullableString(value.verifiedAccountEmail) ||
    !["LEGACY_ONLY", "PENDING", "CLAIMED"].includes(
      String(value.identityStatus)
    ) ||
    ![
      "NOT_CREATED",
      "NOT_SENT",
      "PENDING",
      "ACCEPTED",
      "DELIVERED",
      "FAILED",
      "EXPIRED",
      "REVOKED",
      "CONFLICT",
      "CLAIMED",
    ].includes(String(value.invitationStatus)) ||
    !["PENDING", "ACTIVE", "REVOKED", "DISABLED", "CONFLICT"].includes(
      String(value.accessStatus)
    ) ||
    !Array.isArray(value.assignments) ||
    (value.deletable !== undefined && typeof value.deletable !== "boolean")
  ) {
    return null;
  }
  const assignments = value.assignments.map(parseAssignment);
  if (assignments.some((assignment) => assignment === null)) return null;
  let conflicts: AdminJudgeConflict[] | undefined;
  if (value.conflicts !== undefined) {
    if (!Array.isArray(value.conflicts)) return null;
    const parsedConflicts = value.conflicts.map(parseConflict);
    if (parsedConflicts.some((conflict) => conflict === null)) return null;
    conflicts = parsedConflicts as AdminJudgeConflict[];
  }
  let conflictDeclaration: JudgeConflictDeclaration | undefined;
  if (value.conflictDeclaration !== undefined) {
    const parsedDeclaration = parseConflictDeclaration(
      value.conflictDeclaration
    );
    if (!parsedDeclaration) return null;
    conflictDeclaration = parsedDeclaration;
  }
  return {
    id: value.id,
    name: value.name,
    legacyContactEmail: value.legacyContactEmail,
    identityContactEmail: value.identityContactEmail,
    verifiedAccountEmail: value.verifiedAccountEmail,
    identityStatus: value.identityStatus as AdminJudge["identityStatus"],
    invitationStatus:
      value.invitationStatus as AdminJudge["invitationStatus"],
    accessStatus: value.accessStatus as AdminJudge["accessStatus"],
    ...(value.availability === undefined
      ? {}
      : { availability: judgeAvailabilityFromWire(value.availability) }),
    ...(conflictDeclaration === undefined ? {} : { conflictDeclaration }),
    ...(conflicts === undefined ? {} : { conflicts }),
    // Fail closed: only an explicit server `true` offers deletion.
    deletable: value.deletable === true,
    assignments: assignments as AdminJudgeAssignment[],
  };
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function mapFailure(response: Response): Promise<AdminJudgeFailure> {
  if (response.status === 401) return { kind: "ANONYMOUS" };
  if (response.status === 403) return { kind: "FORBIDDEN" };
  if (response.status === 404) return { kind: "NOT_FOUND" };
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

export async function loadAdminJudges(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminJudgesResult> {
  try {
    const response = await fetchImplementation(
      `/api/judges?tournamentId=${encodeURIComponent(tournamentId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return mapFailure(response);
    const value = await readJson(response);
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const judges = value.map(parseJudge);
    if (judges.some((judge) => judge === null)) {
      return { kind: "UNAVAILABLE" };
    }
    return { kind: "SUCCESS", judges: judges as AdminJudge[] };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

async function mutateJudge(
  method: "POST" | "PATCH",
  body: JsonObject,
  fetchImplementation: BrowserFetch
): Promise<AdminJudgeMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/judges",
      {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      fetchImplementation
    );
    if (!response.ok) return mapFailure(response);
    const value = await readJson(response);
    if (!isObject(value)) return { kind: "UNAVAILABLE" };
    return {
      kind: "SUCCESS",
      ...(typeof value.deliveryAccepted === "boolean"
        ? { deliveryAccepted: value.deliveryAccepted }
        : {}),
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export function inviteAdminJudge(
  input: Readonly<{
    tournamentId: string;
    name?: string;
    judgeId?: string;
    email: string;
  }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateJudge("POST", input, fetchImplementation);
}

export function resendAdminJudgeInvitation(
  input: Readonly<{ tournamentId: string; judgeId: string }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateJudge(
    "PATCH",
    { action: "RESEND_INVITATION", ...input },
    fetchImplementation
  );
}

export function sendAdminJudgeInvitation(
  input: Readonly<{ tournamentId: string; judgeId: string }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateJudge(
    "PATCH",
    { action: "SEND_INVITATION", ...input },
    fetchImplementation
  );
}

export function revokeAdminJudgeInvitation(
  input: Readonly<{
    tournamentId: string;
    judgeId: string;
    reason: string;
  }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateJudge(
    "PATCH",
    { action: "REVOKE_INVITATION", ...input },
    fetchImplementation
  );
}

export function revokeAdminJudgeAccess(
  input: Readonly<{ tournamentId: string; judgeId: string }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateJudge(
    "PATCH",
    { action: "REVOKE_ACCESS", ...input },
    fetchImplementation
  );
}

export function restoreAdminJudgeAccess(
  input: Readonly<{ tournamentId: string; judgeId: string }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateJudge(
    "PATCH",
    { action: "RESTORE_ACCESS", ...input },
    fetchImplementation
  );
}

export function deleteAdminJudge(
  input: Readonly<{ tournamentId: string; judgeId: string }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateJudge(
    "PATCH",
    { action: "DELETE_JUDGE", ...input },
    fetchImplementation
  );
}

export function assignAdminJudge(
  input: Readonly<{
    judgeId: string;
    pairingId: string;
    position: "PRESIDING" | "SCORING";
  }>,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateAssignment("POST", input, fetchImplementation);
}

export function removeAdminJudgeAssignment(
  assignmentId: string,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateAssignment("DELETE", { assignmentId }, fetchImplementation);
}

export function reactivateAdminJudgeAssignment(
  assignmentId: string,
  fetchImplementation: BrowserFetch = fetch
) {
  return mutateAssignment("PATCH", { assignmentId }, fetchImplementation);
}

async function mutateAssignment(
  method: "POST" | "PATCH" | "DELETE",
  body: JsonObject,
  fetchImplementation: BrowserFetch
): Promise<AdminJudgeMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/judge-assignments",
      {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      fetchImplementation
    );
    if (!response.ok) return mapFailure(response);
    return { kind: "SUCCESS" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
