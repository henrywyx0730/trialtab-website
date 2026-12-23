import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";
import { runSerializableTransactionWithRetry } from "@/lib/database/serializable-transaction";
import {
  AuthenticationHttpError,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import {
  InvalidAuthenticationEmailError,
  normalizeAuthenticationEmail,
} from "@/lib/identity/user-email";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";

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
};

type TeamAccessErrorCode =
  | "INVALID_REQUEST"
  | "TEAM_NOT_FOUND"
  | "ACCOUNT_DISABLED"
  | "ALREADY_ASSIGNED_OTHER_TEAM"
  | "ACCESS_NOT_FOUND";

class TeamAccessError extends Error {
  constructor(
    readonly code: TeamAccessErrorCode,
    readonly detail?: string
  ) {
    super(detail ?? code);
    this.name = "TeamAccessError";
  }
}

function reject(code: TeamAccessErrorCode, detail?: string): never {
  throw new TeamAccessError(code, detail);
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
  if (error instanceof TeamAccessError) {
    const statusMap: Record<TeamAccessErrorCode, number> = {
      INVALID_REQUEST: 400,
      TEAM_NOT_FOUND: 404,
      ACCESS_NOT_FOUND: 404,
      ACCOUNT_DISABLED: 409,
      ALREADY_ASSIGNED_OTHER_TEAM: 409,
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

function requiredId(value: unknown, label: string) {
  if (typeof value !== "string" || value.trim().length === 0) {
    reject("INVALID_REQUEST", `${label} is required.`);
  }
  return value.trim();
}

async function loadTeamAccessList(
  tx: Prisma.TransactionClient,
  tournamentId: string,
  teamId: string
) {
  const team = await tx.team.findUnique({
    where: { id: teamId },
    select: { id: true, tournamentId: true, teamNumber: true, name: true },
  });
  if (!team || team.tournamentId !== tournamentId) {
    reject("TEAM_NOT_FOUND");
  }

  const identities = await tx.tournamentIdentity.findMany({
    where: {
      tournamentId,
      type: "PARTICIPANT",
      claimedByUserId: { not: null },
      teamMember: { teamId },
    },
    select: {
      id: true,
      claimedByUserId: true,
      claimedAt: true,
      contactEmail: true,
      teamMember: {
        select: {
          id: true,
          name: true,
        },
      },
      claimedByUser: {
        select: {
          id: true,
          emails: {
            select: {
              displayEmail: true,
              isPrimary: true,
            },
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          },
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  return {
    tournamentId,
    teamId: team.id,
    teamNumber: team.teamNumber,
    accounts: identities.flatMap((identity) => {
      if (!identity.claimedByUserId || !identity.claimedByUser) return [];
      const email =
        identity.claimedByUser.emails[0]?.displayEmail ??
        identity.contactEmail ??
        "";
      return [
        {
          userId: identity.claimedByUserId,
          email,
          displayName: identity.teamMember?.name ?? null,
          teamMemberId: identity.teamMember?.id ?? null,
          claimedAt: identity.claimedAt?.toISOString() ?? null,
        },
      ];
    }),
  };
}

export function createTeamAccessHandlers(dependencies: Dependencies) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function listTeamAccess(request: Request) {
    try {
      const actor = await dependencies.authenticateRead(
        request,
        operationNow()
      );
      const params = new URL(request.url).searchParams;
      const tournamentId = requiredId(params.get("tournamentId"), "tournamentId");
      const teamId = requiredId(params.get("teamId"), "teamId");

      const payload = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentAdmin({ userId: actor.userId, tournamentId });
        return loadTeamAccessList(tx, tournamentId, teamId);
      });
      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function addTeamAccess(request: Request) {
    try {
      const now = operationNow();
      const actor = await dependencies.authenticateMutation(request, now);
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId, "tournamentId");
      const teamId = requiredId(input.teamId, "teamId");
      if (typeof input.email !== "string") {
        reject("INVALID_REQUEST", "Email is required.");
      }
      const { displayEmail, normalizedEmail } = normalizeAuthenticationEmail(
        input.email
      );
      const optionalName =
        typeof input.displayName === "string" && input.displayName.trim()
          ? input.displayName.trim().slice(0, 120)
          : null;

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({ userId: actor.userId, tournamentId });

          const team = await tx.team.findUnique({
            where: { id: teamId },
            select: { id: true, tournamentId: true, teamNumber: true },
          });
          if (!team || team.tournamentId !== tournamentId) {
            reject("TEAM_NOT_FOUND");
          }

          let userEmail = await tx.userEmail.findUnique({
            where: { normalizedEmail },
            select: {
              userId: true,
              user: { select: { id: true, status: true } },
            },
          });

          let userId: string;
          if (userEmail) {
            if (userEmail.user.status !== "ACTIVE") {
              reject(
                "ACCOUNT_DISABLED",
                "This account is disabled and cannot be granted Team Portal access."
              );
            }
            userId = userEmail.userId;
          } else {
            const createdUser = await tx.user.create({
              data: { status: "ACTIVE" },
              select: { id: true },
            });
            await tx.userEmail.create({
              data: {
                userId: createdUser.id,
                displayEmail,
                normalizedEmail,
                isPrimary: true,
                verifiedAt: now,
              },
            });
            userId = createdUser.id;
            userEmail = null;
          }

          const existingIdentity = await tx.tournamentIdentity.findFirst({
            where: {
              claimedByUserId: userId,
              tournamentId,
              type: "PARTICIPANT",
            },
            select: {
              id: true,
              teamMember: { select: { teamId: true, team: { select: { teamNumber: true } } } },
            },
          });

          if (
            existingIdentity &&
            existingIdentity.teamMember?.teamId &&
            existingIdentity.teamMember.teamId !== teamId
          ) {
            reject(
              "ALREADY_ASSIGNED_OTHER_TEAM",
              `This account already has Team Portal access for Team ${existingIdentity.teamMember.team.teamNumber}.`
            );
          }

          const existingMembership = await tx.tournamentMembership.findUnique({
            where: {
              userId_tournamentId: { userId, tournamentId },
            },
            select: { id: true },
          });

          const membership =
            existingMembership ??
            (await tx.tournamentMembership.create({
              data: { userId, tournamentId, role: "PARTICIPANT" },
              select: { id: true },
            }));

          const existingGrant = await tx.tournamentRoleGrant.findUnique({
            where: {
              membershipId_role: {
                membershipId: membership.id,
                role: "PARTICIPANT",
              },
            },
            select: { id: true },
          });

          if (!existingGrant) {
            await tx.tournamentRoleGrant.create({
              data: {
                membershipId: membership.id,
                role: "PARTICIPANT",
              },
            });
          }

          if (!existingIdentity) {
            // Find an unclaimed member row on this team to anchor the identity,
            // preferring a name match; create a lightweight captain record if needed.
            const teamMembers = await tx.teamMember.findMany({
              where: { teamId },
              select: {
                id: true,
                name: true,
                tournamentIdentity: { select: { id: true, claimedByUserId: true } },
              },
              orderBy: { name: "asc" },
            });

            const unclaimedMembers = teamMembers.filter(
              (member) =>
                !member.tournamentIdentity ||
                !member.tournamentIdentity.claimedByUserId
            );
            const matchedMember =
              (optionalName
                ? unclaimedMembers.find(
                    (member) =>
                      member.name.toLowerCase() === optionalName.toLowerCase()
                  )
                : undefined) ?? unclaimedMembers[0];

            let anchorMemberId: string;
            let anchorIdentityId: string | null = null;
            if (matchedMember) {
              anchorMemberId = matchedMember.id;
              anchorIdentityId = matchedMember.tournamentIdentity?.id ?? null;
            } else {
              const createdMember = await tx.teamMember.create({
                data: {
                  teamId,
                  name: optionalName ?? displayEmail,
                  notes: "Team Portal account",
                },
                select: { id: true },
              });
              anchorMemberId = createdMember.id;
            }

            if (anchorIdentityId) {
              await tx.tournamentIdentity.update({
                where: { id: anchorIdentityId },
                data: {
                  claimedByUserId: userId,
                  claimedAt: now,
                  contactEmail: displayEmail,
                },
              });
            } else {
              await tx.tournamentIdentity.create({
                data: {
                  tournamentId,
                  type: "PARTICIPANT",
                  teamMemberId: anchorMemberId,
                  claimedByUserId: userId,
                  claimedAt: now,
                  contactEmail: displayEmail,
                },
              });
            }
          }

          return loadTeamAccessList(tx, tournamentId, teamId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function removeTeamAccess(request: Request) {
    try {
      const actor = await dependencies.authenticateMutation(
        request,
        operationNow()
      );
      const input = await readBoundedJsonObject(request, 16 * 1024);
      const tournamentId = requiredId(input.tournamentId, "tournamentId");
      const teamId = requiredId(input.teamId, "teamId");
      const targetUserId = requiredId(input.userId, "userId");

      const payload = await runSerializableTransactionWithRetry(
        dependencies.database,
        async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({ userId: actor.userId, tournamentId });

          const identity = await tx.tournamentIdentity.findFirst({
            where: {
              claimedByUserId: targetUserId,
              tournamentId,
              type: "PARTICIPANT",
              teamMember: { teamId },
            },
            select: { id: true },
          });

          if (!identity) {
            reject("ACCESS_NOT_FOUND");
          }

          await tx.tournamentIdentity.update({
            where: { id: identity.id },
            data: { claimedByUserId: null, claimedAt: null },
          });

          const membership = await tx.tournamentMembership.findUnique({
            where: {
              userId_tournamentId: { userId: targetUserId, tournamentId },
            },
            select: {
              id: true,
              roleGrants: { select: { id: true, role: true } },
            },
          });

          if (membership) {
            await tx.tournamentRoleGrant.deleteMany({
              where: { membershipId: membership.id, role: "PARTICIPANT" },
            });
            const remaining = membership.roleGrants.filter(
              (grant) => grant.role !== "PARTICIPANT"
            );
            if (remaining.length === 0) {
              await tx.tournamentMembership.delete({
                where: { id: membership.id },
              });
            }
          }

          return loadTeamAccessList(tx, tournamentId, teamId);
        }
      );

      return privateJson(payload, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    listTeamAccess,
    addTeamAccess,
    removeTeamAccess,
  };
}
