import { randomBytes } from "node:crypto";

import {
  Prisma,
  type PrismaClient,
} from "@/app/generated/prisma/client";
import { isRetryableSerializableTransactionError } from "@/lib/database/serializable-transaction";
import {
  AuthenticationHttpError,
  readBoundedJsonObject,
} from "@/lib/identity/authentication-http-security";
import {
  InvitationSendingError,
  type InvitationSendOutcome,
} from "@/lib/identity/invitation-sending";
import { InvalidAuthenticationEmailError, normalizeAuthenticationEmail } from "@/lib/identity/user-email";
import {
  judgeAvailabilityToWire,
  parseJudgeAvailability,
} from "@/lib/judges/judge-availability";

import { AuthorizationError } from "./authorization";
import { createAuthorizationPolicyService } from "./authorization-policy";

type AuthenticationContext = Readonly<{
  userId: string;
  sessionId: string;
}>;

type InvitationService = Readonly<{
  sendInitialInvitationForIdentity(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now?: Date;
  }): Promise<InvitationSendOutcome>;
  resendInvitationForIdentity(input: {
    tournamentIdentityId: string;
    replacementExpiresAt: Date;
    now?: Date;
  }): Promise<InvitationSendOutcome>;
  regenerateAndSendInvitationForIdentity(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now?: Date;
  }): Promise<InvitationSendOutcome>;
}>;

type CredentialService = Readonly<{
  revoke(input: {
    credentialId: string;
    reason: string;
    now?: Date;
  }): Promise<unknown>;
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
  getInvitations: () => InvitationService;
  credentials: CredentialService;
  now?: () => Date;
};

type ManagementErrorCode =
  | "INVALID_REQUEST"
  | "JUDGE_NOT_FOUND"
  | "JUDGE_CONFLICT"
  | "INVITATION_CONFLICT"
  | "ACCESS_CONFLICT"
  | "OPERATION_CONFLICT";

class AdminJudgeManagementError extends Error {
  constructor(readonly code: ManagementErrorCode) {
    super(code);
    this.name = "AdminJudgeManagementError";
  }
}

const invitationLifetimeMs = 7 * 24 * 60 * 60 * 1000;

function reject(code: ManagementErrorCode): never {
  throw new AdminJudgeManagementError(code);
}

function requiredString(value: unknown, maximumLength = 200) {
  if (typeof value !== "string") reject("INVALID_REQUEST");
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maximumLength) {
    reject("INVALID_REQUEST");
  }
  return trimmed;
}

function optionalId(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  return requiredString(value, 200);
}

function jsonResponse(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Origin, Sec-Fetch-Site",
    },
  });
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
    return jsonResponse({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof AuthenticationHttpError) {
    return jsonResponse(
      { error: error.code },
      error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : error.code === "REQUEST_REJECTED"
          ? 403
          : 400
    );
  }
  if (error instanceof AdminJudgeManagementError) {
    const statuses: Record<ManagementErrorCode, number> = {
      INVALID_REQUEST: 400,
      JUDGE_NOT_FOUND: 404,
      JUDGE_CONFLICT: 409,
      INVITATION_CONFLICT: 409,
      ACCESS_CONFLICT: 409,
      OPERATION_CONFLICT: 409,
    };
    return jsonResponse({ error: error.code }, statuses[error.code]);
  }
  if (error instanceof InvalidAuthenticationEmailError) {
    return jsonResponse({ error: "INVALID_REQUEST" }, 400);
  }
  if (error instanceof InvitationSendingError) {
    if (
      error.code === "IDENTITY_ALREADY_CLAIMED" ||
      error.code === "ACTIVE_CREDENTIAL_REQUIRES_RESEND" ||
      error.code === "CREDENTIAL_NOT_RESENDABLE" ||
      error.code === "CONCURRENT_SEND_CONFLICT"
    ) {
      return jsonResponse({ error: "INVITATION_CONFLICT" }, 409);
    }
  }
  if (isConcurrentWriteError(error)) {
    return jsonResponse({ error: "OPERATION_CONFLICT" }, 409);
  }
  return jsonResponse({ error: "SERVICE_UNAVAILABLE" }, 503);
}

function isConcurrentWriteError(error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";
  return (
    ["P2002", "P2034", "SQLITE_BUSY", "SQLITE_BUSY_SNAPSHOT"].includes(code) ||
    isRetryableSerializableTransactionError(error)
  );
}

function invitationStatus(
  identity: {
    claimedByUserId: string | null;
    activationCredentials: readonly {
      status: "ACTIVE" | "CONSUMED" | "REVOKED" | "EXPIRED";
      expiresAt: Date;
      deliveryAttempts: readonly {
        status: "PENDING" | "ACCEPTED" | "DELIVERED" | "FAILED";
      }[];
    }[];
  } | null,
  now: Date
) {
  if (!identity) return "NOT_CREATED" as const;
  if (identity.claimedByUserId) return "CLAIMED" as const;
  const credential = identity.activationCredentials[0];
  if (!credential) return "NOT_SENT" as const;
  if (credential.status === "CONSUMED") return "CONFLICT" as const;
  if (
    credential.status === "EXPIRED" ||
    (credential.status === "ACTIVE" && credential.expiresAt <= now)
  ) {
    return "EXPIRED" as const;
  }
  if (credential.status === "REVOKED") return "REVOKED" as const;
  const delivery = credential.deliveryAttempts[0]?.status;
  return delivery ?? ("PENDING" as const);
}

function accessStatus(identity: {
  claimedByUserId: string | null;
  claimedByUser: {
    status: "ACTIVE" | "DISABLED";
    memberships: readonly {
      roleGrants: readonly {
        role: "ADMIN" | "JUDGE" | "PARTICIPANT";
      }[];
    }[];
  } | null;
} | null) {
  if (!identity?.claimedByUserId) return "PENDING" as const;
  if (!identity.claimedByUser) reject("ACCESS_CONFLICT");
  if (identity.claimedByUser.status === "DISABLED") return "DISABLED" as const;
  const membership = identity.claimedByUser.memberships[0];
  if (!membership) return "REVOKED" as const;
  if (!membership.roleGrants.some(({ role }) => role === "JUDGE")) {
    return "REVOKED" as const;
  }
  return "ACTIVE" as const;
}

async function loadDirectory(
  database: PrismaClient | Prisma.TransactionClient,
  tournamentId: string,
  now: Date
) {
  const judges = await database.judge.findMany({
    where: { tournamentId },
    select: {
      id: true,
      tournamentId: true,
      name: true,
      email: true,
      preferences: true,
      tournamentIdentity: {
        select: {
          id: true,
          tournamentId: true,
          type: true,
          claimedByUserId: true,
          contactEmail: true,
          claimedAt: true,
          claimedByUser: {
            select: {
              status: true,
              emails: {
                select: {
                  displayEmail: true,
                  isPrimary: true,
                  verifiedAt: true,
                },
                orderBy: [{ isPrimary: "desc" }, { verifiedAt: "asc" }],
              },
              memberships: {
                where: { tournamentId },
                select: {
                  roleGrants: { select: { role: true } },
                },
              },
            },
          },
          activationCredentials: {
            select: {
              status: true,
              expiresAt: true,
              deliveryAttempts: {
                select: { status: true },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                take: 1,
              },
            },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
          },
        },
      },
      assignments: {
        select: {
          id: true,
          pairingId: true,
          position: true,
          status: true,
          pairing: {
            select: {
              tournamentId: true,
              roundNumber: true,
              room: true,
            },
          },
          ballot: {
            select: { lifecycleStatus: true, submitted: true },
          },
        },
        orderBy: [
          { pairing: { roundNumber: "asc" } },
          { pairingId: "asc" },
        ],
      },
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });

  return judges.map((judge) => {
    const identity = judge.tournamentIdentity;
    if (
      judge.tournamentId !== tournamentId ||
      (identity &&
        (identity.tournamentId !== tournamentId || identity.type !== "JUDGE")) ||
      judge.assignments.some(
        (assignment) => assignment.pairing.tournamentId !== tournamentId
      )
    ) {
      throw new AuthorizationError("AUTHORIZATION_CONFLICT");
    }
    const verifiedEmail =
      identity?.claimedByUser?.emails.find((email) => email.isPrimary)
        ?.displayEmail ??
      identity?.claimedByUser?.emails[0]?.displayEmail ??
      null;
    return {
      id: judge.id,
      name: judge.name,
      legacyContactEmail: judge.email,
      identityContactEmail: identity?.contactEmail ?? null,
      verifiedAccountEmail: verifiedEmail,
      identityStatus: !identity
        ? ("LEGACY_ONLY" as const)
        : identity.claimedByUserId
          ? ("CLAIMED" as const)
          : ("PENDING" as const),
      invitationStatus: invitationStatus(identity, now),
      accessStatus: accessStatus(identity),
      // Parsed availability only; the raw column is never returned.
      availability: judgeAvailabilityToWire(
        parseJudgeAvailability(judge.preferences)
      ),
      assignments: judge.assignments.map((assignment) => ({
        id: assignment.id,
        pairingId: assignment.pairingId,
        roundNumber: assignment.pairing.roundNumber,
        room: assignment.pairing.room,
        position: assignment.position,
        status: assignment.status,
        ballotStatus: assignment.ballot?.lifecycleStatus ?? null,
        ballotSubmitted: assignment.ballot?.submitted ?? null,
      })),
    };
  });
}

export function createAdminJudgeManagementHandlers(
  dependencies: Dependencies
) {
  const operationNow = () => dependencies.now?.() ?? new Date();

  async function listJudges(request: Request) {
    try {
      const now = operationNow();
      const actor = await dependencies.authenticateRead(request, now);
      const tournamentId = requiredString(
        new URL(request.url).searchParams.get("tournamentId")
      );
      const directory = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        return loadDirectory(tx, tournamentId, now);
      });
      return jsonResponse(directory, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function inviteJudge(request: Request) {
    try {
      const now = operationNow();
      const actor = await dependencies.authenticateMutation(request, now);
      const input = await readBoundedJsonObject(request, 32 * 1024);
      const tournamentId = requiredString(input.tournamentId);
      const judgeId = optionalId(input.judgeId);
      const name = judgeId ? null : requiredString(input.name);
      const email = normalizeAuthenticationEmail(requiredString(input.email, 254));

      let identityId: string;
      try {
        identityId = await dependencies.database.$transaction(async (tx) => {
          await createAuthorizationPolicyService({
            database: tx,
          }).requireTournamentAdmin({
            userId: actor.userId,
            tournamentId,
          });

          const existingContacts = await tx.tournamentIdentity.findMany({
            where: {
              tournamentId,
              type: "JUDGE",
              contactEmail: { not: null },
            },
            select: { id: true, contactEmail: true },
          });
          if (
            existingContacts.some((identity) => {
              try {
                return (
                  normalizeAuthenticationEmail(identity.contactEmail ?? "")
                    .normalizedEmail === email.normalizedEmail
                );
              } catch {
                throw new AuthorizationError("AUTHORIZATION_CONFLICT");
              }
            })
          ) {
            reject("JUDGE_CONFLICT");
          }

          if (judgeId) {
            const judge = await tx.judge.findUnique({
              where: { id: judgeId },
              select: {
                id: true,
                tournamentId: true,
                tournamentIdentity: { select: { id: true } },
              },
            });
            if (!judge || judge.tournamentId !== tournamentId) {
              reject("JUDGE_NOT_FOUND");
            }
            if (judge.tournamentIdentity) reject("INVITATION_CONFLICT");
            const identity = await tx.tournamentIdentity.create({
              data: {
                tournamentId,
                type: "JUDGE",
                judgeId: judge.id,
                contactEmail: email.displayEmail,
              },
              select: { id: true },
            });
            return identity.id;
          }

          const judge = await tx.judge.create({
            data: {
              tournamentId,
              name: name!,
              accessCode: randomBytes(32).toString("base64url"),
            },
            select: { id: true },
          });
          const identity = await tx.tournamentIdentity.create({
            data: {
              tournamentId,
              type: "JUDGE",
              judgeId: judge.id,
              contactEmail: email.displayEmail,
            },
            select: { id: true },
          });
          return identity.id;
        }, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (isConcurrentWriteError(error)) reject("OPERATION_CONFLICT");
        throw error;
      }

      const outcome =
        await dependencies.getInvitations().sendInitialInvitationForIdentity({
          tournamentIdentityId: identityId,
          expiresAt: new Date(now.getTime() + invitationLifetimeMs),
          now,
        });
      return jsonResponse(
        { invited: true, deliveryAccepted: outcome.kind === "ACCEPTED" },
        201
      );
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function mutateJudge(request: Request) {
    try {
      const now = operationNow();
      const actor = await dependencies.authenticateMutation(request, now);
      const input = await readBoundedJsonObject(request, 32 * 1024);
      const action = requiredString(input.action, 64);
      const tournamentId = requiredString(input.tournamentId);
      const judgeId = requiredString(input.judgeId);

      if (action === "RESTORE_ACCESS") {
        try {
          await dependencies.database.$transaction(async (tx) => {
            await createAuthorizationPolicyService({
              database: tx,
            }).requireTournamentAdmin({
              userId: actor.userId,
              tournamentId,
            });
            const judge = await tx.judge.findUnique({
              where: { id: judgeId },
              select: {
                tournamentId: true,
                tournamentIdentity: {
                  select: {
                    tournamentId: true,
                    type: true,
                    claimedByUserId: true,
                    claimedByUser: {
                      select: {
                        status: true,
                        memberships: {
                          where: { tournamentId },
                          select: {
                            id: true,
                            roleGrants: { select: { role: true } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            });
            const identity = judge?.tournamentIdentity;
            if (
              !judge ||
              judge.tournamentId !== tournamentId ||
              !identity?.claimedByUserId ||
              identity.tournamentId !== tournamentId ||
              identity.type !== "JUDGE"
            ) {
              reject("JUDGE_NOT_FOUND");
            }
            if (!identity.claimedByUser || identity.claimedByUser.status !== "ACTIVE") {
              reject("ACCESS_CONFLICT");
            }
            const memberships = identity.claimedByUser.memberships;
            if (memberships.length > 1) reject("ACCESS_CONFLICT");
            const membership = memberships[0];
            if (membership?.roleGrants.some(({ role }) => role === "JUDGE")) {
              reject("ACCESS_CONFLICT");
            }
            if (membership) {
              await tx.tournamentRoleGrant.create({
                data: {
                  membershipId: membership.id,
                  role: "JUDGE",
                  createdAt: now,
                },
              });
            } else {
              await tx.tournamentMembership.create({
                data: {
                  userId: identity.claimedByUserId,
                  tournamentId,
                  role: "JUDGE",
                  createdAt: now,
                  updatedAt: now,
                  roleGrants: {
                    create: { role: "JUDGE", createdAt: now },
                  },
                },
              });
            }
          }, {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          });
        } catch (error) {
          if (isConcurrentWriteError(error)) reject("ACCESS_CONFLICT");
          throw error;
        }
        return jsonResponse({ restored: true }, 200);
      }

      if (action === "REVOKE_ACCESS") {
        try {
          await dependencies.database.$transaction(async (tx) => {
            await createAuthorizationPolicyService({
              database: tx,
            }).requireTournamentAdmin({
              userId: actor.userId,
              tournamentId,
            });
            const judge = await tx.judge.findUnique({
              where: { id: judgeId },
              select: {
                tournamentId: true,
                tournamentIdentity: {
                  select: { claimedByUserId: true, type: true, tournamentId: true },
                },
              },
            });
            const identity = judge?.tournamentIdentity;
            if (
              !judge ||
              judge.tournamentId !== tournamentId ||
              !identity?.claimedByUserId ||
              identity.type !== "JUDGE" ||
              identity.tournamentId !== tournamentId
            ) {
              reject("JUDGE_NOT_FOUND");
            }
            await tx.judgeAssignment.updateMany({
              where: {
                judgeId: judgeId,
                status: "assigned",
                pairing: { tournamentId },
              },
              data: { status: "membership_revoked" },
            });
            const membership = await tx.tournamentMembership.findUnique({
              where: {
                userId_tournamentId: {
                  userId: identity.claimedByUserId,
                  tournamentId,
                },
              },
              select: { id: true },
            });
            if (!membership) reject("ACCESS_CONFLICT");
            const removed = await tx.tournamentRoleGrant.deleteMany({
              where: { membershipId: membership.id, role: "JUDGE" },
            });
            if (removed.count !== 1) reject("ACCESS_CONFLICT");
            const remainingRoles = await tx.tournamentRoleGrant.count({
              where: { membershipId: membership.id },
            });
            if (remainingRoles === 0) {
              const removedMembership = await tx.tournamentMembership.deleteMany({
                where: { id: membership.id },
              });
              if (removedMembership.count !== 1) reject("ACCESS_CONFLICT");
            }
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        } catch (error) {
          if (isConcurrentWriteError(error)) reject("ACCESS_CONFLICT");
          throw error;
        }
        return jsonResponse({ revoked: true }, 200);
      }

      const invitation = await dependencies.database.$transaction(async (tx) => {
        await createAuthorizationPolicyService({
          database: tx,
        }).requireTournamentAdmin({
          userId: actor.userId,
          tournamentId,
        });
        const judge = await tx.judge.findUnique({
          where: { id: judgeId },
          select: {
            tournamentId: true,
            tournamentIdentity: {
              select: {
                id: true,
                tournamentId: true,
                type: true,
                claimedByUserId: true,
                activationCredentials: {
                  where: { status: "ACTIVE" },
                  select: { id: true },
                  orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                  take: 2,
                },
              },
            },
          },
        });
        const identity = judge?.tournamentIdentity;
        if (
          !judge ||
          judge.tournamentId !== tournamentId ||
          !identity ||
          identity.tournamentId !== tournamentId ||
          identity.type !== "JUDGE" ||
          identity.claimedByUserId
        ) {
          reject("JUDGE_NOT_FOUND");
        }
        if (identity.activationCredentials.length > 1) {
          throw new AuthorizationError("AUTHORIZATION_CONFLICT");
        }
        return {
          identityId: identity.id,
          activeCredentialId: identity.activationCredentials[0]?.id ?? null,
        };
      });

      if (action === "SEND_INVITATION") {
        if (invitation.activeCredentialId) reject("INVITATION_CONFLICT");
        const outcome =
          await dependencies.getInvitations().sendInitialInvitationForIdentity({
            tournamentIdentityId: invitation.identityId,
            expiresAt: new Date(now.getTime() + invitationLifetimeMs),
            now,
          });
        return jsonResponse(
          { sent: true, deliveryAccepted: outcome.kind === "ACCEPTED" },
          200
        );
      }

      if (action === "REVOKE_INVITATION") {
        const reason = requiredString(input.reason, 500);
        if (!invitation.activeCredentialId) reject("INVITATION_CONFLICT");
        await dependencies.credentials.revoke({
          credentialId: invitation.activeCredentialId,
          reason,
          now,
        });
        return jsonResponse({ revoked: true }, 200);
      }

      if (action === "RESEND_INVITATION") {
        const expiresAt = new Date(now.getTime() + invitationLifetimeMs);
        let outcome: InvitationSendOutcome;
        try {
          outcome =
            await dependencies.getInvitations().resendInvitationForIdentity({
              tournamentIdentityId: invitation.identityId,
              replacementExpiresAt: expiresAt,
              now,
            });
        } catch (error) {
          if (
            !(error instanceof InvitationSendingError) ||
            error.code !== "CREDENTIAL_NOT_RESENDABLE"
          ) {
            throw error;
          }
          outcome =
            await dependencies
              .getInvitations()
              .regenerateAndSendInvitationForIdentity({
              tournamentIdentityId: invitation.identityId,
              expiresAt,
              now,
            });
        }
        return jsonResponse(
          { resent: true, deliveryAccepted: outcome.kind === "ACCEPTED" },
          200
        );
      }

      reject("INVALID_REQUEST");
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { listJudges, inviteJudge, mutateJudge };
}
