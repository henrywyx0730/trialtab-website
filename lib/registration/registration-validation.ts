import { randomInt } from "node:crypto";

import type {
  Prisma,
  RegistrationFormStatus,
  RegistrationType,
} from "@/app/generated/prisma/client";
import { AuthorizationError } from "@/lib/authorization/authorization";
import { AuthenticationHttpError } from "@/lib/identity/authentication-http-security";
import {
  InvalidAuthenticationEmailError,
  normalizeAuthenticationEmail,
} from "@/lib/identity/user-email";

import {
  isStructuredEnglishScoreType,
  normalizeStructuredEnglishScore,
} from "./english-level";
import {
  DEFAULT_MAX_TEAM_SIZE,
  DEFAULT_MIN_TEAM_SIZE,
  planCodeBasedTeamFormation,
  type CodeBasedRegistrationRecord,
  type CodeBasedTeamFormationPlan,
} from "./team-formation";

export type RegistrationRateLimiter = (
  request: Request,
  slug: string,
  now: Date
) => Promise<{ allowed: boolean }>;

export type RegistrationErrorCode =
  | "INVALID_REQUEST"
  | "FORM_NOT_FOUND"
  | "REGISTRATION_CLOSED"
  | "FORM_LOCKED"
  | "SLUG_IN_USE"
  | "ALREADY_REGISTERED"
  | "SUBMISSION_NOT_FOUND"
  | "NO_SUBMISSIONS"
  | "INCOMPLETE_TEAMS"
  | "UNPARSED_ENGLISH_LEVELS"
  | "INCOMPLETE_FREE_AGENT_POOL"
  | "RATE_LIMITED";

export class RegistrationServiceError extends Error {
  constructor(
    readonly code: RegistrationErrorCode,
    readonly detail?: string
  ) {
    super(detail ?? code);
    this.name = "RegistrationServiceError";
  }
}

export function reject(code: RegistrationErrorCode, detail?: string): never {
  throw new RegistrationServiceError(code, detail);
}

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,63}$/u;
// Internal key that ties together the members one captain submitted. It is
// stored in RegistrationSubmission.teamJoinCode and never shown publicly.
const GROUP_KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const GROUP_KEY_LENGTH = 10;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const PREFERRED_ROLES = new Set(["Attorney", "Witness", "Both"]);
const GENDER_OPTIONS = new Set(["男", "女"]);
const COUNSELOR_SUPPORT_OPTIONS = new Set(["是", "否", "无留学顾问"]);
export const ABSOLUTE_MAX_MEMBERS = 20;

const privateHeaders = {
  "Cache-Control": "private, no-store",
  Vary: "Origin, Sec-Fetch-Site",
};

export function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
}

function databaseErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
}

function isConcurrentWriteError(error: unknown) {
  return [
    "P2002",
    "P2034",
    "SQLITE_BUSY",
    "SQLITE_BUSY_SNAPSHOT",
  ].includes(databaseErrorCode(error));
}

export function errorResponse(error: unknown) {
  if (error instanceof AuthorizationError) {
    const statuses: Record<AuthorizationError["code"], number> = {
      AUTHENTICATION_REQUIRED: 401,
      FORBIDDEN: 403,
      RESOURCE_NOT_FOUND: 404,
      AUTHORIZATION_CONFLICT: 409,
      SERVICE_UNAVAILABLE: 503,
    };
    return privateJson({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof AuthenticationHttpError) {
    return privateJson(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  if (error instanceof RegistrationServiceError) {
    const statusMap: Record<RegistrationErrorCode, number> = {
      INVALID_REQUEST: 400,
      FORM_NOT_FOUND: 404,
      SUBMISSION_NOT_FOUND: 404,
      REGISTRATION_CLOSED: 409,
      FORM_LOCKED: 409,
      SLUG_IN_USE: 409,
      ALREADY_REGISTERED: 409,
      NO_SUBMISSIONS: 409,
      INCOMPLETE_TEAMS: 409,
      UNPARSED_ENGLISH_LEVELS: 409,
      INCOMPLETE_FREE_AGENT_POOL: 409,
      RATE_LIMITED: 429,
    };
    return privateJson(
      {
        error: error.code,
        ...(error.detail ? { detail: error.detail } : {}),
      },
      statusMap[error.code]
    );
  }
  if (isConcurrentWriteError(error)) {
    return privateJson({ error: "CONCURRENT_MODIFICATION" }, 409);
  }
  return privateJson({ error: "SERVICE_UNAVAILABLE" }, 503);
}

export function createInMemoryRateLimiter(
  maxRequests = 20,
  windowMs = 10 * 60 * 1000
): RegistrationRateLimiter {
  const buckets = new Map<string, number[]>();
  return async (request, slug, now) => {
    const forwarded = request.headers.get("x-forwarded-for");
    const ip =
      forwarded?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip")?.trim() ||
      "local";
    const key = `${slug}:${ip}`;
    const nowMs = now.getTime();
    const cutoff = nowMs - windowMs;

    if (buckets.size > 2000) {
      for (const [bucketKey, timestamps] of buckets) {
        const recent = timestamps.filter((ts) => ts > cutoff);
        if (recent.length === 0) buckets.delete(bucketKey);
        else buckets.set(bucketKey, recent);
      }
    }

    const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= maxRequests) {
      buckets.set(key, recent);
      return { allowed: false };
    }
    recent.push(nowMs);
    buckets.set(key, recent);
    return { allowed: true };
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requiredId(value: unknown, field = "tournamentId") {
  if (typeof value !== "string" || value.trim().length === 0) {
    reject("INVALID_REQUEST", `${field} is required.`);
  }
  return value.trim();
}

function normalizeText(
  value: unknown,
  options: { required: boolean; maxLength: number; label: string }
): string | null {
  if (value === undefined || value === null) {
    if (options.required) {
      reject("INVALID_REQUEST", `${options.label} is required.`);
    }
    return null;
  }
  if (typeof value !== "string") {
    reject("INVALID_REQUEST", `${options.label} must be text.`);
  }
  const trimmed = value.normalize("NFKC").replace(/\s+/gu, " ").trim();
  if (trimmed.length === 0) {
    if (options.required) {
      reject("INVALID_REQUEST", `${options.label} is required.`);
    }
    return null;
  }
  if (CONTROL_CHARS.test(trimmed) || trimmed.length > options.maxLength) {
    reject(
      "INVALID_REQUEST",
      `${options.label} must be at most ${options.maxLength} characters.`
    );
  }
  return trimmed;
}

export function normalizeSlug(raw: unknown) {
  if (typeof raw !== "string") {
    reject("INVALID_REQUEST", "Registration slug is required.");
  }
  const slug = raw.trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) {
    reject(
      "INVALID_REQUEST",
      "Slug must be 3-64 lowercase letters, digits, or hyphens."
    );
  }
  return slug;
}

export function generateGroupKey() {
  let key = "";
  for (let index = 0; index < GROUP_KEY_LENGTH; index += 1) {
    key += GROUP_KEY_ALPHABET[randomInt(0, GROUP_KEY_ALPHABET.length)];
  }
  return key;
}

// Preferred role is optional: empty or missing means no preference.
function parsePreferredRole(raw: unknown, label: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || !PREFERRED_ROLES.has(raw.trim())) {
    reject(
      "INVALID_REQUEST",
      `${label}: preferred role must be Attorney, Witness, or Both.`
    );
  }
  return raw.trim();
}

export type ParsedMember = Readonly<{
  displayEmail: string;
  normalizedEmail: string;
  chineseName: string;
  englishName: string;
  certificateName: string;
  gender: string;
  school: string;
  graduationYear: string;
  phone: string;
  wechatId: string;
  parentPhone: string;
  counselorSupport: string;
  mockTrialExperience: string;
  preferredRole: string | null;
  englishScoreType: string;
  englishScoreRaw: string;
  englishScoreNormalized: number;
}>;

export function parseMember(raw: unknown, index: number): ParsedMember {
  const label = `Member ${index + 1}`;
  if (!isPlainObject(raw)) reject("INVALID_REQUEST", `${label} is invalid.`);
  if (typeof raw.email !== "string") {
    reject("INVALID_REQUEST", `${label}: email is required.`);
  }
  let displayEmail: string;
  let normalizedEmail: string;
  try {
    ({ displayEmail, normalizedEmail } = normalizeAuthenticationEmail(raw.email));
  } catch (error) {
    if (error instanceof InvalidAuthenticationEmailError) {
      reject("INVALID_REQUEST", `${label}: please enter a valid email address.`);
    }
    throw error;
  }
  const chineseName = normalizeText(raw.chineseName, {
    required: true,
    maxLength: 80,
    label: `${label}: Chinese name`,
  })!;
  const englishName = normalizeText(raw.englishName, {
    required: true,
    maxLength: 80,
    label: `${label}: English name`,
  })!;
  const certificateName = normalizeText(raw.certificateName, {
    required: true,
    maxLength: 100,
    label: `${label}: Certificate name`,
  })!;
  const gender = normalizeText(raw.gender, {
    required: true,
    maxLength: 10,
    label: `${label}: Gender`,
  })!;
  if (!GENDER_OPTIONS.has(gender)) {
    reject("INVALID_REQUEST", `${label}: Gender must be 男 or 女.`);
  }
  const school = normalizeText(raw.school, {
    required: true,
    maxLength: 120,
    label: `${label}: School`,
  })!;
  const graduationYear = normalizeText(raw.graduationYear, {
    required: true,
    maxLength: 20,
    label: `${label}: Graduation year`,
  })!;
  const phone = normalizeText(raw.phone, {
    required: true,
    maxLength: 40,
    label: `${label}: Phone`,
  })!;
  const wechatId = normalizeText(raw.wechatId, {
    required: true,
    maxLength: 80,
    label: `${label}: WeChat ID`,
  })!;
  const parentPhone = normalizeText(raw.parentPhone, {
    required: true,
    maxLength: 40,
    label: `${label}: Parent phone`,
  })!;
  const counselorSupport = normalizeText(raw.counselorSupport, {
    required: true,
    maxLength: 20,
    label: `${label}: Counselor support`,
  })!;
  if (!COUNSELOR_SUPPORT_OPTIONS.has(counselorSupport)) {
    reject(
      "INVALID_REQUEST",
      `${label}: Counselor support must be 是, 否, or 无留学顾问.`
    );
  }
  const mockTrialExperience = normalizeText(raw.mockTrialExperience, {
    required: true,
    maxLength: 500,
    label: `${label}: Mock Trial / debate experience`,
  })!;
  const preferredRole = parsePreferredRole(raw.preferredRole, label);

  // English level is required for every participant (Full Team and Free Agent).
  if (!isStructuredEnglishScoreType(raw.englishScoreType)) {
    reject("INVALID_REQUEST", `${label}: please choose an English proficiency type.`);
  }
  if (typeof raw.englishScoreRaw !== "string") {
    reject("INVALID_REQUEST", `${label}: please enter an English score or tier.`);
  }
  const score = normalizeStructuredEnglishScore(
    raw.englishScoreType,
    raw.englishScoreRaw
  );
  if (!score.ok) {
    reject("INVALID_REQUEST", `${label}: ${score.error}`);
  }

  return {
    displayEmail,
    normalizedEmail,
    chineseName,
    englishName,
    certificateName,
    gender,
    school,
    graduationYear,
    phone,
    wechatId,
    parentPhone,
    counselorSupport,
    mockTrialExperience,
    preferredRole,
    englishScoreType: score.type,
    englishScoreRaw: score.rawStored,
    englishScoreNormalized: score.normalizedScore,
  };
}

export function serializeSubmission(row: {
  id: string;
  createdAt: Date;
  displayEmail: string;
  chineseName: string;
  englishName: string;
  certificateName: string | null;
  gender: string | null;
  graduationYear: string | null;
  phone: string | null;
  parentPhone: string | null;
  counselorSupport: string | null;
  mockTrialExperience: string | null;
  preferredRole: string | null;
  school: string | null;
  wechatId: string | null;
  registrationType: RegistrationType;
  teamJoinCode: string | null;
  teamName: string | null;
  englishScoreType: string | null;
  englishScoreRaw: string | null;
  englishScoreNormalized: number | null;
  englishScoreOverride: number | null;
  assignedTeamId: string | null;
}): CodeBasedRegistrationRecord {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    displayEmail: row.displayEmail,
    chineseName: row.chineseName,
    englishName: row.englishName,
    certificateName: row.certificateName,
    gender: row.gender,
    graduationYear: row.graduationYear,
    phone: row.phone,
    parentPhone: row.parentPhone,
    counselorSupport: row.counselorSupport,
    mockTrialExperience: row.mockTrialExperience,
    preferredRole: row.preferredRole,
    school: row.school,
    wechatId: row.wechatId,
    registrationType: row.registrationType,
    teamJoinCode: row.teamJoinCode,
    teamName: row.teamName,
    englishScoreType: row.englishScoreType,
    englishScoreRaw: row.englishScoreRaw,
    englishScoreNormalized: row.englishScoreNormalized,
    englishScoreOverride: row.englishScoreOverride,
    assignedTeamId: row.assignedTeamId,
  };
}

export async function loadAdminRegistrationsPayload(
  tx: Prisma.TransactionClient,
  tournamentId: string
): Promise<{
  tournament: { id: string; name: string; format: string; rounds: number };
  form: {
    id: string;
    slug: string;
    status: RegistrationFormStatus;
    minTeamSize: number;
    maxTeamSize: number;
    updatedAt: string;
  } | null;
  submissions: readonly CodeBasedRegistrationRecord[];
  plan: CodeBasedTeamFormationPlan;
  existingTeamCount: number;
  existingPairingCount: number;
}> {
  const [
    tournament,
    form,
    rawSubmissions,
    existingTeamCount,
    existingPairingCount,
  ] = await Promise.all([
    tx.tournament.findUnique({
      where: { id: tournamentId },
      select: { id: true, name: true, format: true, rounds: true },
    }),
    tx.registrationForm.findUnique({
      where: { tournamentId },
      select: {
        id: true,
        slug: true,
        status: true,
        minTeamSize: true,
        maxTeamSize: true,
        updatedAt: true,
      },
    }),
    tx.registrationSubmission.findMany({
      where: { tournamentId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    tx.team.count({ where: { tournamentId } }),
    tx.pairing.count({ where: { tournamentId } }),
  ]);

  if (!tournament) {
    throw new AuthorizationError("RESOURCE_NOT_FOUND");
  }

  const submissions = rawSubmissions.map(serializeSubmission);
  const minTeamSize = form?.minTeamSize ?? DEFAULT_MIN_TEAM_SIZE;
  const maxTeamSize = form?.maxTeamSize ?? DEFAULT_MAX_TEAM_SIZE;
  const plan = planCodeBasedTeamFormation(submissions, {
    minTeamSize,
    maxTeamSize,
  });

  return {
    tournament,
    form: form
      ? {
          id: form.id,
          slug: form.slug,
          status: form.status,
          minTeamSize: form.minTeamSize,
          maxTeamSize: form.maxTeamSize,
          updatedAt: form.updatedAt.toISOString(),
        }
      : null,
    submissions,
    plan,
    existingTeamCount,
    existingPairingCount,
  };
}

export function formatTeamMemberNotes(record: CodeBasedRegistrationRecord) {
  const parts: string[] = [];
  if (record.school) parts.push(record.school);
  if (record.wechatId) parts.push(`WeChat: ${record.wechatId}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
