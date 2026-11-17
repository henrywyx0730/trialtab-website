import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

export type AdminCourtroomMutationResult =
  | Readonly<{ kind: "SUCCESS" }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "CONFLICT" }>
  | Readonly<{ kind: "COURTROOM_IN_USE" }>
  | Readonly<{ kind: "INVALID" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export async function updateAdminCourtroomSchedule(
  input: Readonly<{
    id: string;
    room: string;
    presidingJudgeName: string;
    scoringJudgeNames: string;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminCourtroomMutationResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/pairings",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (response.ok) return { kind: "SUCCESS" };
    if (response.status === 401) return { kind: "ANONYMOUS" };
    if (response.status === 403 || response.status === 404) {
      return { kind: "FORBIDDEN" };
    }
    if (response.status === 409) {
      let error: unknown = null;
      try {
        error = ((await response.json()) as { error?: unknown }).error;
      } catch {
        // A missing body is the generic conflict below.
      }
      return error === "COURTROOM_IN_USE" ? { kind: "COURTROOM_IN_USE" } : { kind: "CONFLICT" };
    }
    if (response.status === 400) return { kind: "INVALID" };
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
