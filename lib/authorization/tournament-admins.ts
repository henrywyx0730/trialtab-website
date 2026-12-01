import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import {
  AuthenticationHttpError,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import { isPlatformAdminUser } from "@/lib/identity/platform-admin";
import {
  InvalidAuthenticationEmailError,
  normalizeAuthenticationEmail,
} from "@/lib/identity/user-email";

import { AuthorizationError } from "./authorization";

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

type Dependencies = {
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
  environment?: Readonly<Record<string, string | undefined>>;
};

type TournamentAdminErrorCode =
  | "INVALID_REQUEST"
  | "TOURNAMENT_NOT_FOUND"
  | "ACCOUNT_DISABLED"
  | "CANNOT_REMOVE_SELF"
  | "ADMIN_NOT_FOUND";

class TournamentAdminError extends Error {
  constructor(
    readonly code: TournamentAdminErrorCode,
    readonly detail?: string
  ) {
    super(detail ?? code);
    this.name = "TournamentAdminError";
  }
}

function reject(code: TournamentAdminErrorCode, detail?: string): never {
  throw new TournamentAdminError(code, detail);
}

const privateHeaders = {
  "Cache-Control": "private, no-store",
  Vary: "Origin, Sec-Fetch-Site",
};

function privateJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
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
  if (error instanceof InvalidAuthenticationEmailError) {
    return privateJson(
      { error: "INVALID_REQUEST", detail: "Please enter a valid email address." },
      400
    );
  }
  if (error instanceof TournamentAdminError) {
    const statusMap: Record<TournamentAdminErrorCode, number> = {
      INVALID_REQUEST: 400,
      TOURNAMENT_NOT_FOUND: 404,
      ADMIN_NOT_FOUND: 404,
      ACCOUNT_DISABLED: 409,
      CANNOT_REMOVE_SELF: 409,
    };
    return privateJson(
      {
        error: error.code,
        ...(error.detail ? { detail: error.detail } : {}),
      },
      statusMap[error.code]
    );
  }
  return privateJson({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function requiredId(value: unknown, label = "tournamentId") {
  if (typeof value !== "string" || value.trim().length === 0) {
    reject("INVALID_REQUEST", `${label} is required.`);
  }
  return value.trim();
}

async function loadTournamentAdminsList(
  tx: Prisma.TransactionClient,
  tournamentId: string,
  actorUserId: string
) {
  const tournament = await tx.tournament.findUnique({
    where: { id: tournamentId },
    select: { id: true, name: true },
  });
  if (!tournament) {
    reject("TOURNAMENT_NOT_FOUND");
  }

  const grants = await tx.tournamentRoleGrant.findMany({
    where: {
      role: "ADMIN",
      membership: { tournamentId },
    },
    select: {
      createdAt: true,
      membership: {
        select: {
          userId: true,
          user: {
            select: {
              status: true,
              emails: {
                select: {
                  displayEmail: true,
                  normalizedEmail: true,
                  isPrimary: true,
                },
                orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
              },
            },
          },
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  return {
    tournamentId: tournament.id,
    admins: grants.map((grant) => {
      const primaryEmail = grant.membership.user.emails[0];
      return {
        userId: grant.membership.userId,
        displayEmail: primaryEmail?.displayEmail ?? "(no email)",
        normalizedEmail: primaryEmail?.normalizedEmail ?? "",
        createdAt: grant.createdAt.toISOString(),
        isSelf: grant.membership.userId === actorUserId,
      };
    }),
  };
}

export function createTournamentAdminHandlers(dependencies: Dependencies) {
  const operationNow = () => dependencies.now?.() ?? new Date();
  const env = () => dependencies.environment ?? process.env;

  async function requirePlatformOwner(userId: string) {
    const allowed = await isPlatformAdminUser(
      dependencies.database,
      userId,
      env()
    );
    if (!allowed) {
      throw new AuthorizationError("FORBIDDEN");
    }
  }

  async function listAdmins(request: Request) {
    try {
      const actor = await dependencies.authenticateRead(
        request,
        operationNow()
      );
      await requirePlatformOwner(actor.userId);
      const tournamentId = requiredId(
        new URL(request.url).searchParams.get("tournamentId")
      );
      const payload = await dependencies.database.$transaction((tx) =>
        loadTournamentAdminsList(tx, tournamentId, actor.userId)
      );
      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function addAdmin(request: Request) {
    try {
      const now = operationNow();
      const actor = await dependencies.authenticateMutation(request, now);
      await requirePlatformOwner(actor.userId);
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      if (typeof input.email !== "string") {
        reject("INVALID_REQUEST", "Email is required.");
      }
      const { displayEmail, normalizedEmail } = normalizeAuthenticationEmail(
        input.email
      );

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          const tournament = await tx.tournament.findUnique({
            where: { id: tournamentId },
            select: { id: true },
          });
          if (!tournament) {
            reject("TOURNAMENT_NOT_FOUND");
          }

          const existingEmail = await tx.userEmail.findUnique({
            where: { normalizedEmail },
            select: {
              userId: true,
              user: { select: { status: true } },
            },
          });

          let targetUserId: string;
          if (existingEmail) {
            if (existingEmail.user.status !== "ACTIVE") {
              reject(
                "ACCOUNT_DISABLED",
                "This user account is currently disabled."
              );
            }
            targetUserId = existingEmail.userId;
          } else {
            const newUser = await tx.user.create({
              data: { status: "ACTIVE" },
              select: { id: true },
            });
            await tx.userEmail.create({
              data: {
                userId: newUser.id,
                displayEmail,
                normalizedEmail,
                verifiedAt: now,
                isPrimary: true,
              },
            });
            targetUserId = newUser.id;
          }

          const existingMembership = await tx.tournamentMembership.findUnique({
            where: {
              userId_tournamentId: {
                userId: targetUserId,
                tournamentId,
              },
            },
            select: { id: true },
          });

          const membershipId = existingMembership
            ? existingMembership.id
            : (
                await tx.tournamentMembership.create({
                  data: {
                    userId: targetUserId,
                    tournamentId,
                    role: "ADMIN",
                  },
                  select: { id: true },
                })
              ).id;

          const existingGrant = await tx.tournamentRoleGrant.findUnique({
            where: {
              membershipId_role: {
                membershipId,
                role: "ADMIN",
              },
            },
            select: { id: true },
          });

          if (!existingGrant) {
            await tx.tournamentRoleGrant.create({
              data: {
                membershipId,
                role: "ADMIN",
                createdAt: now,
              },
            });
          }

          return loadTournamentAdminsList(tx, tournamentId, actor.userId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function removeAdmin(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      await requirePlatformOwner(actor.userId);
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId);
      const targetUserId = requiredId(input.userId, "userId");

      if (targetUserId === actor.userId) {
        reject(
          "CANNOT_REMOVE_SELF",
          "You cannot remove your own ADMIN access."
        );
      }

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          const membership = await tx.tournamentMembership.findUnique({
            where: {
              userId_tournamentId: {
                userId: targetUserId,
                tournamentId,
              },
            },
            select: {
              id: true,
              roleGrants: { select: { id: true, role: true } },
            },
          });

          const adminGrant = membership?.roleGrants.find(
            (grant) => grant.role === "ADMIN"
          );
          if (!membership || !adminGrant) {
            reject("ADMIN_NOT_FOUND");
          }

          await tx.tournamentRoleGrant.delete({
            where: { id: adminGrant.id },
          });

          const remainingGrants = membership.roleGrants.filter(
            (grant) => grant.id !== adminGrant.id
          );
          if (remainingGrants.length === 0) {
            await tx.tournamentMembership.delete({
              where: { id: membership.id },
            });
          }

          return loadTournamentAdminsList(tx, tournamentId, actor.userId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    listAdmins,
    addAdmin,
    removeAdmin,
  };
}
