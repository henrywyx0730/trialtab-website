import { randomInt } from "node:crypto";

import type {
  Prisma,
  PrismaClient,
  RegistrationFormStatus,
  RegistrationType,
} from "@/app/generated/prisma/client";
import { AuthorizationError } from "@/lib/authorization/authorization";
import { createAuthorizationPolicyService } from "@/lib/authorization/authorization-policy";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import {
  AuthenticationHttpError,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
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
  formatFreeAgentGroupOverride,
  parseFreeAgentGroupOverride,
  planCodeBasedTeamFormation,
  type CodeBasedRegistrationRecord,
  type CodeBasedTeamFormationPlan,
} from "./team-formation";

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

export type RegistrationRateLimiter = (
  request: Request,
  slug: string,
  now: Date
) => Promise<{ allowed: boolean }>;

export type RegistrationHandlerDependencies = {
  database: PrismaClient;
  authenticateRead: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  authenticateMutation: (
    request: Request,
    now?: Date
  ) => Promise<AuthenticationContext>;
  now?: () => Date;
  rateLimit?: RegistrationRateLimiter;
};

type RegistrationErrorCode =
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

class RegistrationServiceError extends Error {
  constructor(
    readonly code: RegistrationErrorCode,
    readonly detail?: string
  ) {
    super(detail ?? code);
    this.name = "RegistrationServiceError";
  }
}

function reject(code: RegistrationErrorCode, detail?: string): never {
  throw new RegistrationServiceError(code, detail);
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,63}$/u;
// Internal key that ties together the members one captain submitted. It is
// stored in RegistrationSubmission.teamJoinCode and never shown publicly.
const GROUP_KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const GROUP_KEY_LENGTH = 10;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;
const PREFERRED_ROLES = new Set(["Attorney", "Witness", "Both"]);
const GENDER_OPTIONS = new Set(["男", "女"]);
const COUNSELOR_SUPPORT_OPTIONS = new Set(["是", "否", "无留学顾问"]);
const ABSOLUTE_MAX_MEMBERS = 20;

const privateHeaders = {
  "Cache-Control": "private, no-store",
  Vary: "Origin, Sec-Fetch-Site",
};

function privateJson(body: unknown, status = 200) {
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

function errorResponse(error: unknown) {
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

function createInMemoryRateLimiter(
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

function requiredId(value: unknown, field = "tournamentId") {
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

function normalizeSlug(raw: unknown) {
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

function generateGroupKey() {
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
    reject("INVALID_REQUEST", `${label}: preferred role must be Attorney, Witness, or Both.`);
  }
  return raw.trim();
}

type ParsedMember = Readonly<{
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

function parseMember(raw: unknown, index: number): ParsedMember {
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
  const score = normalizeStructuredEnglishScore(raw.englishScoreType, raw.englishScoreRaw);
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

function serializeSubmission(row: {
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

async function loadAdminRegistrationsPayload(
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
  const [tournament, form, rawSubmissions, existingTeamCount, existingPairingCount] =
    await Promise.all([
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

function formatTeamMemberNotes(record: CodeBasedRegistrationRecord) {
  const parts: string[] = [];
  if (record.school) parts.push(record.school);
  if (record.wechatId) parts.push(`WeChat: ${record.wechatId}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function createRegistrationHandlers(
  dependencies: RegistrationHandlerDependencies
) {
  const operationNow = () => dependencies.now?.() ?? new Date();
  const rateLimit = dependencies.rateLimit ?? createInMemoryRateLimiter();

  async function readPublicForm(_request: Request, slugParam: string) {
    try {
      const slug = slugParam.trim().toLowerCase();
      if (!SLUG_PATTERN.test(slug)) {
        reject("FORM_NOT_FOUND");
      }
      const form = await dependencies.database.registrationForm.findUnique({
        where: { slug },
        select: {
          slug: true,
          status: true,
          minTeamSize: true,
          maxTeamSize: true,
          tournament: {
            select: { name: true, format: true, rounds: true },
          },
        },
      });
      if (!form) {
        reject("FORM_NOT_FOUND");
      }
      return privateJson(
        {
          tournament: form.tournament,
          form: {
            slug: form.slug,
            status: form.status,
            minTeamSize: form.minTeamSize,
            maxTeamSize: form.maxTeamSize,
          },
        },
        200
      );
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function submitPublicRegistration(request: Request, slugParam: string) {
    try {
      const slug = slugParam.trim().toLowerCase();
      if (!SLUG_PATTERN.test(slug)) {
        reject("FORM_NOT_FOUND");
      }

      const now = operationNow();
      const limitCheck = await rateLimit(request, slug, now);
      if (!limitCheck.allowed) {
        reject(
          "RATE_LIMITED",
          "Too many submissions from this network. Please wait a few minutes and try again."
        );
      }

      const input = await readBoundedJsonObject(request, 64 * 1024);

      const registrationType = input.registrationType;
      if (registrationType !== "FULL_TEAM" && registrationType !== "FREE_AGENT") {
        reject("INVALID_REQUEST", "Please choose Full Team or Free Agent.");
      }

      if (
        !Array.isArray(input.members) ||
        input.members.length === 0 ||
        input.members.length > ABSOLUTE_MAX_MEMBERS
      ) {
        reject("INVALID_REQUEST", "Please enter participant information.");
      }
      if (registrationType === "FREE_AGENT" && input.members.length !== 1) {
        reject("INVALID_REQUEST", "A Free Agent registration has exactly one participant.");
      }

      const members = input.members.map((raw, index) => parseMember(raw, index));
      const seenEmails = new Set<string>();
      for (const member of members) {
        if (seenEmails.has(member.normalizedEmail)) {
          reject(
            "INVALID_REQUEST",
            `The email ${member.displayEmail} is used more than once. Each member needs their own email.`
          );
        }
        seenEmails.add(member.normalizedEmail);
      }

      const result = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          const form = await tx.registrationForm.findUnique({
            where: { slug },
            select: {
              id: true,
              tournamentId: true,
              status: true,
              minTeamSize: true,
              maxTeamSize: true,
            },
          });
          if (!form) {
            reject("FORM_NOT_FOUND");
          }
          if (form.status !== "OPEN") {
            reject(
              "REGISTRATION_CLOSED",
              "Registration is currently closed for this tournament."
            );
          }

          if (
            registrationType === "FULL_TEAM" &&
            (members.length < form.minTeamSize || members.length > form.maxTeamSize)
          ) {
            reject(
              "INVALID_REQUEST",
              `A Full Team must have ${form.minTeamSize}-${form.maxTeamSize} members.`
            );
          }

          const duplicates = await tx.registrationSubmission.findMany({
            where: {
              tournamentId: form.tournamentId,
              normalizedEmail: { in: members.map((m) => m.normalizedEmail) },
            },
            select: { displayEmail: true },
          });
          if (duplicates.length > 0) {
            reject(
              "ALREADY_REGISTERED",
              `Already registered for this tournament: ${duplicates
                .map((d) => d.displayEmail)
                .join(", ")}. Contact the tournament organizer if you need to make changes.`
            );
          }

          let groupKey: string | null = null;
          if (registrationType === "FULL_TEAM") {
            for (let attempt = 0; attempt < 10; attempt += 1) {
              const candidate = generateGroupKey();
              const collision = await tx.registrationSubmission.findFirst({
                where: { tournamentId: form.tournamentId, teamJoinCode: candidate },
                select: { id: true },
              });
              if (!collision) {
                groupKey = candidate;
                break;
              }
            }
            if (!groupKey) {
              throw new Error("Could not allocate an internal team key.");
            }
          }

          // Members keep the order the captain entered them in.
          const baseTime = now.getTime();
          for (const [index, member] of members.entries()) {
            await tx.registrationSubmission.create({
              data: {
                registrationFormId: form.id,
                tournamentId: form.tournamentId,
                displayEmail: member.displayEmail,
                normalizedEmail: member.normalizedEmail,
                chineseName: member.chineseName,
                englishName: member.englishName,
                certificateName: member.certificateName,
                gender: member.gender,
                graduationYear: member.graduationYear,
                phone: member.phone,
                parentPhone: member.parentPhone,
                counselorSupport: member.counselorSupport,
                mockTrialExperience: member.mockTrialExperience,
                preferredRole: member.preferredRole,
                school: member.school,
                wechatId: member.wechatId,
                registrationType,
                teamJoinCode: groupKey,
                teamName: null,
                englishScoreType: member.englishScoreType,
                englishScoreRaw: member.englishScoreRaw,
                englishScoreNormalized: member.englishScoreNormalized,
                createdAt: new Date(baseTime + index),
              },
            });
          }

          return {
            registrationType,
            memberCount: members.length,
            members: members.map((m) => ({
              chineseName: m.chineseName,
              englishName: m.englishName,
              displayEmail: m.displayEmail,
            })),
            minTeamSize: form.minTeamSize,
            maxTeamSize: form.maxTeamSize,
          };
        }
      );

      return privateJson(result, 201);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function readAdminRegistrations(request: Request) {
    try {
      const actor = await dependencies.authenticateRead(
        request,
        operationNow()
      );
      const tournamentId = requiredId(
        new URL(request.url).searchParams.get("tournamentId")
      );
      const payload = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        return loadAdminRegistrationsPayload(tx, tournamentId);
      });
      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function configureAdminRegistrationForm(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      const slug = normalizeSlug(input.slug);
      const status = input.status;
      if (status !== "OPEN" && status !== "CLOSED") {
        reject("INVALID_REQUEST", "Status must be OPEN or CLOSED.");
      }

      const minTeamSize =
        input.minTeamSize === undefined
          ? DEFAULT_MIN_TEAM_SIZE
          : Number(input.minTeamSize);
      const maxTeamSize =
        input.maxTeamSize === undefined
          ? DEFAULT_MAX_TEAM_SIZE
          : Number(input.maxTeamSize);

      if (
        !Number.isSafeInteger(minTeamSize) ||
        !Number.isSafeInteger(maxTeamSize) ||
        minTeamSize < 1 ||
        maxTeamSize < minTeamSize ||
        maxTeamSize > ABSOLUTE_MAX_MEMBERS
      ) {
        reject(
          "INVALID_REQUEST",
          "Team size bounds must be integers between 1 and 20 with min <= max."
        );
      }

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({
            userId: actor.userId,
            tournamentId,
          });

          const existing = await tx.registrationForm.findUnique({
            where: { tournamentId },
            select: { id: true, status: true },
          });
          if (existing?.status === "LOCKED") {
            reject(
              "FORM_LOCKED",
              "This registration form has been synced to Official Teams and locked."
            );
          }

          const slugConflict = await tx.registrationForm.findUnique({
            where: { slug },
            select: { tournamentId: true },
          });
          if (slugConflict && slugConflict.tournamentId !== tournamentId) {
            reject(
              "SLUG_IN_USE",
              "That registration URL slug is already used by another tournament."
            );
          }

          if (existing) {
            await tx.registrationForm.update({
              where: { id: existing.id },
              data: { slug, status, minTeamSize, maxTeamSize },
            });
          } else {
            await tx.registrationForm.create({
              data: { tournamentId, slug, status, minTeamSize, maxTeamSize },
            });
          }

          return loadAdminRegistrationsPayload(tx, tournamentId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function mutateAdminSubmission(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      const action = input.action;
      if (
        action !== "UPDATE_SUBMISSION" &&
        action !== "DELETE_SUBMISSION" &&
        action !== "MOVE_FREE_AGENT" &&
        action !== "RESET_FREE_AGENT_GROUPS"
      ) {
        reject("INVALID_REQUEST", "Unsupported action.");
      }

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({
            userId: actor.userId,
            tournamentId,
          });

          const form = await tx.registrationForm.findUnique({
            where: { tournamentId },
            select: {
              id: true,
              status: true,
              minTeamSize: true,
              maxTeamSize: true,
            },
          });

          if (form?.status === "LOCKED") {
            reject(
              "FORM_LOCKED",
              "Cannot edit submissions after syncing to Official Teams."
            );
          }

          if (action === "RESET_FREE_AGENT_GROUPS") {
            await tx.registrationSubmission.updateMany({
              where: {
                tournamentId,
                registrationType: "FREE_AGENT",
                assignedTeamId: null,
              },
              data: { teamName: null },
            });
            return loadAdminRegistrationsPayload(tx, tournamentId);
          }

          const submissionId = requiredId(input.submissionId, "submissionId");
          const submission = await tx.registrationSubmission.findUnique({
            where: { id: submissionId },
          });

          if (!submission || submission.tournamentId !== tournamentId) {
            reject("SUBMISSION_NOT_FOUND");
          }
          if (submission.assignedTeamId) {
            reject(
              "FORM_LOCKED",
              "This submission has already been synced to an official Team."
            );
          }

          if (action === "MOVE_FREE_AGENT") {
            if (submission.registrationType !== "FREE_AGENT") {
              reject(
                "INVALID_REQUEST",
                "Only Free Agent submissions can be moved between Free-Agent teams."
              );
            }
            const targetGroupNumber = Number(input.targetGroupNumber);
            if (
              !Number.isSafeInteger(targetGroupNumber) ||
              targetGroupNumber < 1 ||
              targetGroupNumber > 200
            ) {
              reject(
                "INVALID_REQUEST",
                "Target group number must be an integer between 1 and 200."
              );
            }

            // Snapshot current auto-grouped Free Agents before applying the first
            // manual move so moving one player never reshuffles other teams.
            const freeAgents = await tx.registrationSubmission.findMany({
              where: {
                tournamentId,
                registrationType: "FREE_AGENT",
                assignedTeamId: null,
              },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            });
            const hasManual = freeAgents.some(
              (row) => parseFreeAgentGroupOverride(row.teamName) !== null
            );
            if (!hasManual) {
              const plan = planCodeBasedTeamFormation(
                freeAgents.map(serializeSubmission),
                {
                  minTeamSize: form?.minTeamSize ?? DEFAULT_MIN_TEAM_SIZE,
                  maxTeamSize: form?.maxTeamSize ?? DEFAULT_MAX_TEAM_SIZE,
                }
              );
              for (const team of plan.freeAgentTeams) {
                const tag = formatFreeAgentGroupOverride(team.groupNumber);
                await tx.registrationSubmission.updateMany({
                  where: {
                    id: { in: team.members.map((m) => m.record.id) },
                  },
                  data: { teamName: tag },
                });
              }
            }

            await tx.registrationSubmission.update({
              where: { id: submission.id },
              data: {
                teamName: formatFreeAgentGroupOverride(targetGroupNumber),
              },
            });
            return loadAdminRegistrationsPayload(tx, tournamentId);
          }

          if (action === "DELETE_SUBMISSION") {
            await tx.registrationSubmission.delete({
              where: { id: submission.id },
            });
            return loadAdminRegistrationsPayload(tx, tournamentId);
          }

          let nextOverride = submission.englishScoreOverride;
          if ("englishScoreOverride" in input) {
            if (
              input.englishScoreOverride === null ||
              input.englishScoreOverride === ""
            ) {
              nextOverride = null;
            } else {
              const parsed = Number(input.englishScoreOverride);
              if (
                !Number.isSafeInteger(parsed) ||
                parsed < 0 ||
                parsed > 100
              ) {
                reject(
                  "INVALID_REQUEST",
                  "English score override must be an integer between 0 and 100."
                );
              }
              nextOverride = parsed;
            }
          }

          await tx.registrationSubmission.update({
            where: { id: submission.id },
            data: { englishScoreOverride: nextOverride },
          });

          return loadAdminRegistrationsPayload(tx, tournamentId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function syncAdminRegistrationsToTeams(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      const startingTeamNumber =
        input.startingTeamNumber === undefined
          ? 1
          : Number(input.startingTeamNumber);

      if (
        !Number.isSafeInteger(startingTeamNumber) ||
        startingTeamNumber < 1 ||
        startingTeamNumber > 99999
      ) {
        reject(
          "INVALID_REQUEST",
          "Starting team number must be an integer between 1 and 99999."
        );
      }

      const result = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({
            userId: actor.userId,
            tournamentId,
          });

          const [form, rawSubmissions, existingTeams] = await Promise.all([
            tx.registrationForm.findUnique({
              where: { tournamentId },
              select: {
                id: true,
                status: true,
                minTeamSize: true,
                maxTeamSize: true,
              },
            }),
            tx.registrationSubmission.findMany({
              where: { tournamentId },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            }),
            tx.team.findMany({
              where: { tournamentId },
              select: { teamNumber: true },
            }),
          ]);

          if (!form) {
            reject("FORM_NOT_FOUND", "Configure a registration form first.");
          }
          if (form.status === "LOCKED") {
            reject(
              "FORM_LOCKED",
              "Registrations have already been synced and locked."
            );
          }
          if (rawSubmissions.length === 0) {
            reject("NO_SUBMISSIONS", "There are no registrations to sync.");
          }

          const submissions = rawSubmissions.map(serializeSubmission);
          const plan = planCodeBasedTeamFormation(submissions, {
            minTeamSize: form.minTeamSize,
            maxTeamSize: form.maxTeamSize,
          });

          const badFullTeams = plan.fullTeams.filter(
            (team) => team.status !== "READY"
          );
          if (badFullTeams.length > 0) {
            const summary = badFullTeams
              .map(
                (team) =>
                  `${team.members[0].englishName} (${team.members.length})`
              )
              .join(", ");
            reject(
              "INCOMPLETE_TEAMS",
              `Every Full Team must have ${form.minTeamSize}-${form.maxTeamSize} members before syncing. Full Teams led by: ${summary}.`
            );
          }

          if (plan.unparsedFreeAgents.length > 0) {
            reject(
              "UNPARSED_ENGLISH_LEVELS",
              `${plan.unparsedFreeAgents.length} Free Agent(s) need an English score override before syncing.`
            );
          }

          const badFreeAgentTeams = plan.freeAgentTeams.filter(
            (team) => team.status !== "READY"
          );
          if (badFreeAgentTeams.length > 0) {
            reject(
              "INCOMPLETE_FREE_AGENT_POOL",
              `Free Agent pool has fewer than ${form.minTeamSize} members and cannot form a valid Team yet.`
            );
          }

          const usedTeamNumbers = new Set(
            existingTeams.map((team) => team.teamNumber.trim())
          );
          let nextNumber = startingTeamNumber;
          const allocateTeamNumber = () => {
            while (usedTeamNumbers.has(String(nextNumber))) {
              nextNumber += 1;
            }
            const assigned = String(nextNumber);
            usedTeamNumbers.add(assigned);
            nextNumber += 1;
            return assigned;
          };

          const createdTeams: Array<{
            id: string;
            teamNumber: string;
            memberCount: number;
            source: "FULL_TEAM" | "FREE_AGENT";
          }> = [];
          let syncedMemberCount = 0;

          // Teams are simply numbered (Team 1, Team 2, ...); no team names.
          const createOfficialTeam = async (
            members: readonly CodeBasedRegistrationRecord[],
            source: "FULL_TEAM" | "FREE_AGENT"
          ) => {
            const teamNumber = allocateTeamNumber();
            const createdTeam = await tx.team.create({
              data: { tournamentId, teamNumber, name: null },
              select: { id: true, teamNumber: true },
            });

            await tx.teamMember.createMany({
              data: members.map((member) => ({
                teamId: createdTeam.id,
                name: `${member.englishName} (${member.chineseName})`,
                preferredRole: member.preferredRole,
                notes: formatTeamMemberNotes(member),
              })),
            });

            await tx.registrationSubmission.updateMany({
              where: { id: { in: members.map((member) => member.id) } },
              data: { assignedTeamId: createdTeam.id },
            });

            createdTeams.push({
              id: createdTeam.id,
              teamNumber: createdTeam.teamNumber,
              memberCount: members.length,
              source,
            });
            syncedMemberCount += members.length;
          };

          for (const team of plan.fullTeams) {
            await createOfficialTeam(team.members, "FULL_TEAM");
          }
          for (const team of plan.freeAgentTeams) {
            await createOfficialTeam(
              team.members.map((member) => member.record),
              "FREE_AGENT"
            );
          }

          await tx.registrationForm.update({
            where: { id: form.id },
            data: { status: "LOCKED" },
          });

          const state = await loadAdminRegistrationsPayload(tx, tournamentId);
          return {
            syncedTeamCount: createdTeams.length,
            syncedMemberCount,
            createdTeams,
            state,
          };
        }
      );

      return privateJson(result, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    readPublicForm,
    submitPublicRegistration,
    readAdminRegistrations,
    configureAdminRegistrationForm,
    mutateAdminSubmission,
    syncAdminRegistrationsToTeams,
  };
}
