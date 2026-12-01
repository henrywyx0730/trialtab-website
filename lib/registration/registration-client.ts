import {
  authenticatedMutationFetch,
  type BrowserFetch,
} from "@/lib/identity/authenticated-fetch";

import type { StructuredEnglishScoreType } from "./english-level";
import type {
  CodeBasedRegistrationRecord,
  CodeBasedTeamFormationPlan,
} from "./team-formation";

export type PublicRegistrationFormData = Readonly<{
  tournament: Readonly<{
    name: string;
    format: string;
    rounds: number;
  }>;
  form: Readonly<{
    slug: string;
    status: "OPEN" | "CLOSED" | "LOCKED";
    minTeamSize: number;
    maxTeamSize: number;
  }>;
}>;

export type PublicRegistrationMemberInput = Readonly<{
  email: string;
  chineseName: string;
  englishName: string;
  certificateName: string;
  gender: "男" | "女";
  school: string;
  graduationYear: string;
  phone: string;
  wechatId: string;
  parentPhone: string;
  counselorSupport: "是" | "否" | "无留学顾问";
  mockTrialExperience: string;
  preferredRole?: "Attorney" | "Witness" | "Both" | "";
  englishScoreType: StructuredEnglishScoreType;
  englishScoreRaw: string;
}>;

export type PublicRegistrationSubmitInput = Readonly<{
  registrationType: "FULL_TEAM" | "FREE_AGENT";
  members: readonly PublicRegistrationMemberInput[];
}>;

export type PublicRegistrationReceipt = Readonly<{
  registrationType: "FULL_TEAM" | "FREE_AGENT";
  memberCount: number;
  members: readonly Readonly<{
    chineseName: string;
    englishName: string;
    displayEmail: string;
  }>[];
  minTeamSize: number;
  maxTeamSize: number;
}>;

export type PublicFormLoadResult =
  | Readonly<{ kind: "READY"; data: PublicRegistrationFormData }>
  | Readonly<{ kind: "NOT_FOUND" }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type PublicSubmitResult =
  | Readonly<{ kind: "SUCCESS"; receipt: PublicRegistrationReceipt }>
  | Readonly<{ kind: "ERROR"; error: string; detail: string | null }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AdminRegistrationsData = Readonly<{
  tournament: Readonly<{
    id: string;
    name: string;
    format: string;
    rounds: number;
  }>;
  form: Readonly<{
    id: string;
    slug: string;
    status: "OPEN" | "CLOSED" | "LOCKED";
    minTeamSize: number;
    maxTeamSize: number;
    updatedAt: string;
  }> | null;
  submissions: readonly CodeBasedRegistrationRecord[];
  plan: CodeBasedTeamFormationPlan;
  existingTeamCount: number;
  existingPairingCount: number;
}>;

export type AdminRegistrationsResult =
  | Readonly<{ kind: "SUCCESS"; data: AdminRegistrationsData }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string; detail: string | null }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

export type AdminSyncResult =
  | Readonly<{
      kind: "SUCCESS";
      syncedTeamCount: number;
      syncedMemberCount: number;
      createdTeams: readonly Readonly<{
        id: string;
        teamNumber: string;
        memberCount: number;
        source: "FULL_TEAM" | "FREE_AGENT";
      }>[];
      data: AdminRegistrationsData;
    }>
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string; detail: string | null }>
  | Readonly<{ kind: "UNAVAILABLE" }>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(response: Response) {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

export async function loadPublicRegistrationForm(
  slug: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<PublicFormLoadResult> {
  try {
    const response = await fetchImplementation(
      `/api/register/${encodeURIComponent(slug)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (response.status === 404) return { kind: "NOT_FOUND" };
    if (!response.ok) return { kind: "UNAVAILABLE" };
    const body = await readJson(response);
    if (!isObject(body) || !isObject(body.tournament) || !isObject(body.form)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "READY",
      data: body as unknown as PublicRegistrationFormData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function submitPublicRegistrationForm(
  slug: string,
  input: PublicRegistrationSubmitInput,
  fetchImplementation: BrowserFetch = fetch
): Promise<PublicSubmitResult> {
  try {
    const response = await fetchImplementation(
      `/api/register/${encodeURIComponent(slug)}`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    );
    const body = await readJson(response);
    if (response.ok && isObject(body) && Array.isArray(body.members)) {
      return {
        kind: "SUCCESS",
        receipt: body as unknown as PublicRegistrationReceipt,
      };
    }
    if (response.status >= 400 && response.status < 500) {
      return {
        kind: "ERROR",
        error:
          isObject(body) && typeof body.error === "string"
            ? body.error
            : "INVALID_REQUEST",
        detail:
          isObject(body) && typeof body.detail === "string" ? body.detail : null,
      };
    }
    return { kind: "UNAVAILABLE" };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

async function mapAdminFailure(
  response: Response
): Promise<
  | Readonly<{ kind: "ANONYMOUS" }>
  | Readonly<{ kind: "FORBIDDEN" }>
  | Readonly<{ kind: "INVALID"; error: string; detail: string | null }>
  | Readonly<{ kind: "UNAVAILABLE" }>
> {
  if (response.status === 401) return { kind: "ANONYMOUS" };
  if (response.status === 403) return { kind: "FORBIDDEN" };
  if (
    response.status === 400 ||
    response.status === 404 ||
    response.status === 409
  ) {
    const body = await readJson(response);
    return {
      kind: "INVALID",
      error:
        isObject(body) && typeof body.error === "string"
          ? body.error
          : "INVALID_REQUEST",
      detail:
        isObject(body) && typeof body.detail === "string" ? body.detail : null,
    };
  }
  return { kind: "UNAVAILABLE" };
}

export async function loadAdminRegistrations(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminRegistrationsResult> {
  try {
    const response = await fetchImplementation(
      `/api/registrations?tournamentId=${encodeURIComponent(tournamentId)}`,
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!response.ok) return mapAdminFailure(response);
    const body = await readJson(response);
    if (!isObject(body) || !isObject(body.tournament) || !isObject(body.plan)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      data: body as unknown as AdminRegistrationsData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function configureAdminRegistrationForm(
  input: Readonly<{
    tournamentId: string;
    slug: string;
    status: "OPEN" | "CLOSED";
    minTeamSize: number;
    maxTeamSize: number;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminRegistrationsResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/registrations",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (!response.ok) return mapAdminFailure(response);
    const body = await readJson(response);
    if (!isObject(body) || !isObject(body.tournament) || !isObject(body.plan)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      data: body as unknown as AdminRegistrationsData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function updateAdminRegistrationSubmission(
  input: Readonly<{
    tournamentId: string;
    submissionId: string;
    englishScoreOverride: number | null;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminRegistrationsResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/registrations",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "UPDATE_SUBMISSION", ...input }),
      },
      fetchImplementation
    );
    if (!response.ok) return mapAdminFailure(response);
    const body = await readJson(response);
    if (!isObject(body) || !isObject(body.tournament) || !isObject(body.plan)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      data: body as unknown as AdminRegistrationsData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function deleteAdminRegistrationSubmission(
  input: Readonly<{
    tournamentId: string;
    submissionId: string;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminRegistrationsResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/registrations",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "DELETE_SUBMISSION", ...input }),
      },
      fetchImplementation
    );
    if (!response.ok) return mapAdminFailure(response);
    const body = await readJson(response);
    if (!isObject(body) || !isObject(body.tournament) || !isObject(body.plan)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      data: body as unknown as AdminRegistrationsData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function moveAdminFreeAgentGroup(
  input: Readonly<{
    tournamentId: string;
    submissionId: string;
    targetGroupNumber: number;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminRegistrationsResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/registrations",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "MOVE_FREE_AGENT", ...input }),
      },
      fetchImplementation
    );
    if (!response.ok) return mapAdminFailure(response);
    const body = await readJson(response);
    if (!isObject(body) || !isObject(body.tournament) || !isObject(body.plan)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      data: body as unknown as AdminRegistrationsData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function resetAdminFreeAgentGroups(
  tournamentId: string,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminRegistrationsResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/registrations",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "RESET_FREE_AGENT_GROUPS", tournamentId }),
      },
      fetchImplementation
    );
    if (!response.ok) return mapAdminFailure(response);
    const body = await readJson(response);
    if (!isObject(body) || !isObject(body.tournament) || !isObject(body.plan)) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      data: body as unknown as AdminRegistrationsData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}

export async function syncAdminRegistrationsToTeams(
  input: Readonly<{
    tournamentId: string;
    startingTeamNumber: number;
  }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<AdminSyncResult> {
  try {
    const response = await authenticatedMutationFetch(
      "/api/registrations/sync",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      fetchImplementation
    );
    if (!response.ok) return mapAdminFailure(response);
    const body = await readJson(response);
    if (
      !isObject(body) ||
      typeof body.syncedTeamCount !== "number" ||
      typeof body.syncedMemberCount !== "number" ||
      !Array.isArray(body.createdTeams) ||
      !isObject(body.state)
    ) {
      return { kind: "UNAVAILABLE" };
    }
    return {
      kind: "SUCCESS",
      syncedTeamCount: body.syncedTeamCount,
      syncedMemberCount: body.syncedMemberCount,
      createdTeams: body.createdTeams as readonly Readonly<{
        id: string;
        teamNumber: string;
        memberCount: number;
        source: "FULL_TEAM" | "FREE_AGENT";
      }>[],
      data: body.state as unknown as AdminRegistrationsData,
    };
  } catch {
    return { kind: "UNAVAILABLE" };
  }
}
