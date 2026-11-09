import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

export type OfficialRosterSide = "P" | "D";

export type OfficialRosterAssignmentInput = Readonly<{
  memberId: string;
  side: OfficialRosterSide;
  role: string;
  witnessSlot: number | null;
}>;

export type OfficialRosterSaveInput = Readonly<{
  pairingId: string;
  teamId: string;
  side: OfficialRosterSide;
  selectedWitnesses: readonly string[];
  assignments: readonly OfficialRosterAssignmentInput[];
}>;

export type SavedOfficialRosterAssignment = Readonly<{
  memberId: string;
  role: string;
  witnessSlot: number | null;
}>;

export type OfficialRosterSaveResult =
  | Readonly<{
      kind: "SUCCESS";
      assignments: readonly SavedOfficialRosterAssignment[];
    }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "NOT_FOUND" }>
  | Readonly<{ kind: "INVALID" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

function parseSavedAssignment(value: unknown): SavedOfficialRosterAssignment | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.memberId !== "string" ||
    record.memberId.length === 0 ||
    typeof record.role !== "string" ||
    record.role.length === 0 ||
    (record.witnessSlot !== null && typeof record.witnessSlot !== "number")
  ) {
    return null;
  }
  return {
    memberId: record.memberId,
    role: record.role,
    witnessSlot: record.witnessSlot,
  };
}

function mapFailure(status: number): OfficialRosterSaveResult {
  if (status === 401) return { kind: "ANONYMOUS" };
  if (status === 403) return { kind: "FORBIDDEN" };
  if (status === 404) return { kind: "NOT_FOUND" };
  if (status === 400 || status === 413) return { kind: "INVALID" };
  return { kind: "UNAVAILABLE" };
}

// POST /api/rosters is a Session-authenticated mutation: it must carry the
// current Session CSRF token (x-numt-csrf), which authenticatedMutationFetch
// obtains from /api/auth/me and sends with same-origin credentials.
export async function saveOfficialRoster(
  input: OfficialRosterSaveInput,
  fetchImplementation: BrowserFetch = fetch
): Promise<OfficialRosterSaveResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/rosters",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (!response.ok) return mapFailure(response.status);
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      return { kind: "UNAVAILABLE" };
    }
    if (!Array.isArray(value)) return { kind: "UNAVAILABLE" };
    const assignments = value.map(parseSavedAssignment);
    if (assignments.some((assignment) => assignment === null)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      assignments: assignments as SavedOfficialRosterAssignment[],
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export function officialRosterSaveMessage(result: OfficialRosterSaveResult) {
  switch (result.kind) {
    case "SUCCESS":
      return `Saved ${result.assignments.length} roster assignments.`;
    case "ANONYMOUS":
      return "Your session has ended. Sign in again, then save the roster.";
    case "FORBIDDEN":
      return "This roster could not be saved. Reload the page, then try again.";
    case "NOT_FOUND":
      return "This pairing, team, or student is no longer available. Reload the page, then try again.";
    case "INVALID":
      return "Check the roster assignments, then try again.";
    case "UNAVAILABLE":
      return "TrialTab could not save this roster. No change was confirmed. Try again.";
  }
}
