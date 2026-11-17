// ADMIN Team Roster reads and participant import. Every request re-authorizes the Session as a
// live ADMIN of the tournament; nothing here creates, renames or removes Teams.
//
// Import is two-step: PREVIEW computes the plan from the submitted rows and the current roster
// without writing; APPLY recomputes the plan inside one Serializable transaction and writes only
// if it matches the previewed plan exactly (digest). Existing members change only for rows the
// ADMIN explicitly confirmed.

import { createHash } from "node:crypto";

import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";
import {
  isRetryableSerializableTransactionError,
  runSerializableTransactionWithRetry,
} from "@/lib/database/serializable-transaction";
import {
  authenticationJsonResponse,
  AuthenticationHttpError,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import {
  IMPORT_NAME_FORMATS,
  planRosterImport,
  TEAM_MEMBER_LIMITS,
  type ImportNameFormat,
  type ImportSourceRow,
  type RosterSnapshotTeam,
} from "@/lib/teams/team-roster";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";

type Authenticated = (request: Request, now?: Date) => Promise<Readonly<{ userId: string }>>;

type Dependencies = {
  database: PrismaClient;
  authenticateRead: Authenticated;
  authenticateMutation: Authenticated;
  now?: () => Date;
};

class RosterRequestError extends Error {
  constructor(readonly status: 400 | 404 | 409, readonly code: string) {
    super(code);
    this.name = "RosterRequestError";
  }
}

const reject = (status: 400 | 404 | 409, code: string): never => {
  throw new RosterRequestError(status, code);
};

const IMPORT_BODY_BYTES = 256 * 1024;
const FIELD_LENGTH = 200;

function errorResponse(error: unknown) {
  if (error instanceof AuthorizationError) {
    const statuses: Record<AuthorizationError["code"], number> = {
      AUTHENTICATION_REQUIRED: 401,
      FORBIDDEN: 403,
      RESOURCE_NOT_FOUND: 404,
      AUTHORIZATION_CONFLICT: 409,
      SERVICE_UNAVAILABLE: 503,
    };
    return authenticationJsonResponse({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof AuthenticationHttpError) {
    return authenticationJsonResponse(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE" ? 413 : error.code === "REQUEST_REJECTED" ? 403 : 400
    );
  }
  if (error instanceof RosterRequestError) {
    return authenticationJsonResponse({ error: error.code }, error.status);
  }
  if (isRetryableSerializableTransactionError(error)) {
    return authenticationJsonResponse({ error: "CONCURRENT_MODIFICATION" }, 409);
  }
  return authenticationJsonResponse({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function requiredString(value: unknown) {
  if (typeof value !== "string" || value.length === 0 || value.length > 128) reject(400, "INVALID_REQUEST");
  return value as string;
}

function optionalCell(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > FIELD_LENGTH) reject(400, "INVALID_REQUEST");
  return value as string;
}

function readRows(value: unknown): ImportSourceRow[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > TEAM_MEMBER_LIMITS.importRows) {
    reject(400, "INVALID_REQUEST");
  }
  const seen = new Set<number>();
  return (value as unknown[]).map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) reject(400, "INVALID_REQUEST");
    const row = item as Record<string, unknown>;
    const rowNumber = row.rowNumber;
    if (typeof rowNumber !== "number" || !Number.isSafeInteger(rowNumber) || rowNumber < 1 || rowNumber > 1_000_000 || seen.has(rowNumber)) {
      reject(400, "INVALID_REQUEST");
    }
    seen.add(rowNumber as number);
    return {
      rowNumber: rowNumber as number,
      teamLabel: optionalCell(row.teamLabel),
      chineseName: optionalCell(row.chineseName),
      englishName: optionalCell(row.englishName),
      preferredRole: optionalCell(row.preferredRole),
      sidePreference: optionalCell(row.sidePreference),
    };
  });
}

function readFormat(value: unknown): ImportNameFormat {
  const format = IMPORT_NAME_FORMATS.find((candidate) => candidate === value);
  if (!format) reject(400, "INVALID_REQUEST");
  return format as ImportNameFormat;
}

async function rosterSnapshot(database: Prisma.TransactionClient | PrismaClient, tournamentId: string): Promise<RosterSnapshotTeam[]> {
  return database.team.findMany({
    where: { tournamentId },
    select: { id: true, teamNumber: true, name: true, members: { select: { id: true, name: true }, orderBy: { name: "asc" } } },
  });
}

function planDigest(tournamentId: string, format: ImportNameFormat, fingerprint: string) {
  return createHash("sha256").update(`${tournamentId}\0${format}\0${fingerprint}`).digest("hex");
}

function compareTeamNumbers(a: string, b: string) {
  const left = Number(a);
  const right = Number(b);
  return Number.isFinite(left) && Number.isFinite(right) ? left - right : a.localeCompare(b);
}

export function createTeamRosterHandlers(dependencies: Dependencies) {
  const now = () => dependencies.now?.() ?? new Date();

  async function run(operation: () => Promise<Response>) {
    try {
      return await operation();
    } catch (error) {
      return errorResponse(error);
    }
  }

  // GET /api/team-roster?tournamentId=  -> every team with its members' full details.
  async function listRoster(request: Request) {
    return run(async () => {
      const actor = await dependencies.authenticateRead(request, now());
      const tournamentId = requiredString(new URL(request.url).searchParams.get("tournamentId"));
      await createAuthorizationPolicyService({ database: dependencies.database }).requireTournamentAdmin({
        userId: actor.userId,
        tournamentId,
      });
      const teams = await dependencies.database.team.findMany({
        where: { tournamentId },
        select: {
          id: true,
          teamNumber: true,
          name: true,
          members: {
            select: {
              id: true,
              name: true,
              preferredRole: true,
              sidePreference: true,
              characterName: true,
              notes: true,
              _count: { select: { roleAssignments: true } },
              tournamentIdentity: { select: { id: true } },
            },
            orderBy: [{ name: "asc" }, { id: "asc" }],
          },
        },
      });
      return Response.json(
        teams
          .sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber))
          .map((team) => ({
            id: team.id,
            teamNumber: team.teamNumber,
            name: team.name,
            members: team.members.map(({ _count, tournamentIdentity, ...member }) => ({
              ...member,
              // A member with Round roster assignments or a claimed participant identity cannot be
              // removed; the page explains why instead of offering Remove.
              inUse: _count.roleAssignments > 0 || tournamentIdentity !== null,
            })),
          })),
        { headers: { "Cache-Control": "private, no-store" } }
      );
    });
  }

  // POST /api/team-roster/import  { tournamentId, format, rows, mode: "PREVIEW" | "APPLY", digest?, confirmUpdates? }
  async function importRoster(request: Request) {
    return run(async () => {
      const actor = await dependencies.authenticateMutation(request, now());
      const input = await readBoundedJsonObject(request, IMPORT_BODY_BYTES);
      const tournamentId = requiredString(input.tournamentId);
      const format = readFormat(input.format);
      const rows = readRows(input.rows);
      if (input.mode !== "PREVIEW" && input.mode !== "APPLY") reject(400, "INVALID_REQUEST");

      if (input.mode === "PREVIEW") {
        await createAuthorizationPolicyService({ database: dependencies.database }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        const plan = planRosterImport(rows, await rosterSnapshot(dependencies.database, tournamentId), format);
        return authenticationJsonResponse(
          { rows: plan.rows, counts: plan.counts, digest: planDigest(tournamentId, format, plan.fingerprint) },
          200
        );
      }

      const digest = requiredString(input.digest);
      const confirmed = input.confirmUpdates ?? [];
      if (!Array.isArray(confirmed) || confirmed.some((value) => typeof value !== "number" || !Number.isSafeInteger(value))) {
        reject(400, "INVALID_REQUEST");
      }
      const confirmUpdates = new Set(confirmed as number[]);

      const result = await runSerializableTransactionWithRetry(dependencies.database, async (tx) => {
        await createAuthorizationPolicyService({ database: tx }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        const plan = planRosterImport(rows, await rosterSnapshot(tx, tournamentId), format);
        if (planDigest(tournamentId, format, plan.fingerprint) !== digest) reject(409, "PLAN_CHANGED");
        for (const rowNumber of confirmUpdates) {
          const row = plan.rows.find((item) => item.rowNumber === rowNumber);
          if (!row || row.status !== "UPDATE_AVAILABLE") reject(400, "INVALID_REQUEST");
        }

        const outcomes: Array<{ rowNumber: number; outcome: "CREATED" | "UPDATED" | "UNCHANGED" | "SKIPPED" | "CONFLICT" }> = [];
        for (const row of plan.rows) {
          if (row.status === "NEW") {
            await tx.teamMember.create({
              data: {
                teamId: row.teamId!,
                name: row.name!,
                preferredRole: row.preferredRole,
                sidePreference: row.sidePreference,
              },
            });
            outcomes.push({ rowNumber: row.rowNumber, outcome: "CREATED" });
          } else if (row.status === "UPDATE_AVAILABLE" && confirmUpdates.has(row.rowNumber)) {
            // Only the name and any role/side the file actually provides change.
            await tx.teamMember.update({
              where: { id: row.existingMemberId! },
              data: {
                name: row.name!,
                ...(row.preferredRole ? { preferredRole: row.preferredRole } : {}),
                ...(row.sidePreference ? { sidePreference: row.sidePreference } : {}),
              },
            });
            outcomes.push({ rowNumber: row.rowNumber, outcome: "UPDATED" });
          } else if (row.status === "UNCHANGED") {
            outcomes.push({ rowNumber: row.rowNumber, outcome: "UNCHANGED" });
          } else if (row.status === "CONFLICT") {
            outcomes.push({ rowNumber: row.rowNumber, outcome: "CONFLICT" });
          } else {
            outcomes.push({ rowNumber: row.rowNumber, outcome: "SKIPPED" });
          }
        }
        return outcomes;
      });

      const count = (outcome: string) => result.filter((item) => item.outcome === outcome).length;
      return authenticationJsonResponse(
        {
          ok: true,
          created: count("CREATED"),
          updated: count("UPDATED"),
          unchanged: count("UNCHANGED"),
          skipped: count("SKIPPED"),
          conflicts: count("CONFLICT"),
          rows: result,
        },
        200
      );
    });
  }

  return { listRoster, importRoster };
}
