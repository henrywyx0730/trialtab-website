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
import {
  parseJudgeConflictDeclaration,
  resolveEffectiveConflictDeclaration,
} from "@/lib/judges/judge-conflicts";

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
  | "JUDGE_NOT_DELETABLE"
  | "OPERATION_CONFLICT";

class AdminJudgeManagementError extends Error {
  constructor(readonly code: ManagementErrorCode) {
    super(code);
    this.name = "AdminJudgeManagementError";
  }
}

const invitationLifetimeMs = 7 * 24 * 60 * 60 * 1000;

// Recorded on any still-ACTIVE invitation credential when its Judge roster
// entry is deleted. Already revoked or expired credentials keep their own
// original reason and timestamps.
export const JUDGE_DELETION_REVOCATION_REASON =
  "Judge roster entry deleted by ADMIN";
const unnamedRetiredJudge = "(unnamed Judge)";

type JudgeDeletionFacts = Readonly<{
  tournamentId: string;
  identity: {
    tournamentId: string;
    type: "PARTICIPANT" | "JUDGE";
    claimedByUserId: string | null;
    claimedAt: Date | null;
    consumedCredentials: number;
  } | null;
  assignments: number;
  conflicts: number;
  legacyAccounts: number;
}>;

// A Judge roster entry is deletable only when nothing depends on it: it was
// never claimed (no account, membership, or grant can derive from it), it has
// no JudgeAssignment (so no Ballot, score, or revision references it), no
// JudgeConflict, no legacy UserAccount login, and no consumed invitation.
// Pending, revoked, and expired invitations do not block deletion; their
// credentials and delivery history are retained on the retired identity.
function judgeIsDeletable(facts: JudgeDeletionFacts) {
  const identity = facts.identity;
  return (
    facts.assignments === 0 &&
    facts.conflicts === 0 &&
    facts.legacyAccounts === 0 &&
    (identity === null ||
      (identity.tournamentId === facts.tournamentId &&
        identity.type === "JUDGE" &&
        identity.claimedByUserId === null &&
        identity.claimedAt === null &&
        identity.consumedCredentials === 0))
  );
}

function retiredJudgeName(name: string) {
  return name.trim().length > 0 ? name : unnamedRetiredJudge;
}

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
      JUDGE_NOT_DELETABLE: 409,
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

// PostgreSQL SQLSTATEs for a delete refused because a row still references
// the Judge or because the identity CHECK would be violated. ON DELETE
// RESTRICT reports 23001 (restrict_violation), not 23503.
const restrictedDeleteSqlStates = ["23001", "23503", "23514"];

// A delete the database refuses because a row still references the Judge
// (foreign key RESTRICT) or because the identity CHECK would be violated.
export function isRestrictedDeleteError(error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";
  if (
    [
      "P2003",
      "P2004",
      "SQLITE_CONSTRAINT_FOREIGNKEY",
      "SQLITE_CONSTRAINT_CHECK",
      ...restrictedDeleteSqlStates,
    ].includes(code)
  ) {
    return true;
  }
  // Prisma has no error code for 23001 or 23514, so through the Neon adapter
  // it rethrows the DriverAdapterError itself, with the SQLSTATE only in
  // cause.originalCode. Any other SQLSTATE is not a deletion conflict.
  if (
    typeof error !== "object" ||
    error === null ||
    (error as { name?: unknown }).name !== "DriverAdapterError"
  ) {
    return false;
  }
  const cause = (error as { cause?: unknown }).cause;
  return (
    typeof cause === "object" &&
    cause !== null &&
    restrictedDeleteSqlStates.includes(
      String((cause as { originalCode?: unknown }).originalCode)
    )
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
  const [judges, teams] = await Promise.all([
    database.judge.findMany({
      where: { tournamentId },
      select: {
        id: true,
        tournamentId: true,
        name: true,
        email: true,
        preferences: true,
        notes: true,
        conflicts: {
          select: { teamId: true, note: true },
          orderBy: [{ teamId: "asc" }, { id: "asc" }],
        },
        _count: { select: { conflicts: true } },
      tournamentIdentity: {
        select: {
          id: true,
          tournamentId: true,
          type: true,
          claimedByUserId: true,
          contactEmail: true,
          claimedAt: true,
          _count: {
            select: {
              activationCredentials: { where: { status: "CONSUMED" } },
            },
          },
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
    }),
    database.team.findMany({
      where: { tournamentId },
      select: { id: true, teamNumber: true, name: true },
    }),
  ]);
  const teamById = new Map(teams.map((team) => [team.id, team]));
  // Legacy UserAccount rows reference a Judge by plain id (no foreign key).
  const legacyAccountJudgeIds = new Set(
    (
      await database.userAccount.findMany({
        where: { judgeId: { in: judges.map(({ id }) => id) } },
        select: { judgeId: true },
      })
    ).map(({ judgeId }) => judgeId)
  );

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
    const judgeConflicts: {
      teamId: string;
      teamNumber: string;
      teamName: string | null;
      note: string | null;
    }[] = [];
    const seenConflictTeams = new Set<string>();
    for (const conflict of judge.conflicts) {
      if (!conflict.teamId || seenConflictTeams.has(conflict.teamId)) continue;
      const team = teamById.get(conflict.teamId);
      if (!team) continue;
      seenConflictTeams.add(conflict.teamId);
      judgeConflicts.push({
        teamId: team.id,
        teamNumber: team.teamNumber,
        teamName: team.name,
        note: conflict.note ?? null,
      });
    }
    judgeConflicts.sort((a, b) =>
      a.teamNumber.localeCompare(b.teamNumber, "en-US", { numeric: true })
    );
    const conflictDeclaration = resolveEffectiveConflictDeclaration(
      parseJudgeConflictDeclaration(judge.notes),
      judgeConflicts.length
    );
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
      conflictDeclaration: {
        status: conflictDeclaration.status,
        updatedAt: conflictDeclaration.updatedAt,
      },
      conflicts: judgeConflicts,
      deletable: judgeIsDeletable({
        tournamentId,
        identity: identity
          ? {
              tournamentId: identity.tournamentId,
              type: identity.type,
              claimedByUserId: identity.claimedByUserId,
              claimedAt: identity.claimedAt,
              consumedCredentials: identity._count.activationCredentials,
            }
          : null,
        assignments: judge.assignments.length,
        conflicts: judge._count.conflicts,
        legacyAccounts: legacyAccountJudgeIds.has(judge.id) ? 1 : 0,
      }),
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
              // A deleted Judge's retired identity keeps its email for audit
              // only; it must not block inviting that address again.
              retiredAt: null,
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

      if (action === "DELETE_JUDGE") {
        let retiredIdentityId: string | null;
        try {
          retiredIdentityId = await dependencies.database.$transaction(
            async (tx) => {
              await createAuthorizationPolicyService({
                database: tx,
              }).requireTournamentAdmin({
                userId: actor.userId,
                tournamentId,
              });
              const judge = await tx.judge.findUnique({
                where: { id: judgeId },
                select: {
                  id: true,
                  tournamentId: true,
                  name: true,
                  _count: { select: { assignments: true, conflicts: true } },
                  tournamentIdentity: {
                    select: {
                      id: true,
                      tournamentId: true,
                      type: true,
                      claimedByUserId: true,
                      claimedAt: true,
                      retiredAt: true,
                      activationCredentials: {
                        select: { id: true, status: true },
                      },
                    },
                  },
                },
              });
              if (!judge || judge.tournamentId !== tournamentId) {
                reject("JUDGE_NOT_FOUND");
              }
              const identity = judge.tournamentIdentity;
              const legacyAccounts = await tx.userAccount.count({
                where: { judgeId: judge.id },
              });
              if (
                !judgeIsDeletable({
                  tournamentId,
                  identity: identity
                    ? {
                        tournamentId: identity.tournamentId,
                        type: identity.type,
                        claimedByUserId: identity.claimedByUserId,
                        claimedAt: identity.claimedAt,
                        consumedCredentials:
                          identity.activationCredentials.filter(
                            ({ status }) => status === "CONSUMED"
                          ).length,
                      }
                    : null,
                  assignments: judge._count.assignments,
                  conflicts: judge._count.conflicts,
                  legacyAccounts,
                }) ||
                identity?.retiredAt
              ) {
                reject("JUDGE_NOT_DELETABLE");
              }

              if (identity) {
                // Invalidate every outstanding invitation link. The
                // credential rows, their delivery attempts, and provider
                // events are kept; only ACTIVE rows change, exactly as an
                // ADMIN revocation would change them.
                const activeCredentialIds = identity.activationCredentials
                  .filter(({ status }) => status === "ACTIVE")
                  .map(({ id }) => id);
                if (activeCredentialIds.length > 0) {
                  const revoked = await tx.activationCredential.updateMany({
                    where: {
                      id: { in: activeCredentialIds },
                      tournamentIdentityId: identity.id,
                      status: "ACTIVE",
                    },
                    data: {
                      status: "REVOKED",
                      revokedAt: now,
                      revocationReason: JUDGE_DELETION_REVOCATION_REASON,
                      encryptedCiphertext: null,
                      encryptionIv: null,
                      authenticationTag: null,
                    },
                  });
                  if (revoked.count !== activeCredentialIds.length) {
                    reject("OPERATION_CONFLICT");
                  }
                }
                // Retire the identity instead of deleting it. The database
                // CHECK allows a JUDGE identity without a Judge only while it
                // is unclaimed and retired, so it can never be claimed later.
                const retired = await tx.tournamentIdentity.updateMany({
                  where: {
                    id: identity.id,
                    tournamentId,
                    type: "JUDGE",
                    judgeId: judge.id,
                    claimedByUserId: null,
                    claimedAt: null,
                    retiredAt: null,
                  },
                  data: {
                    judgeId: null,
                    retiredAt: now,
                    retiredJudgeName: retiredJudgeName(judge.name),
                  },
                });
                if (retired.count !== 1) reject("OPERATION_CONFLICT");
              }

              // Every relation into Judge is ON DELETE RESTRICT, so a
              // concurrently created assignment, conflict, or identity makes
              // this delete fail instead of removing anything else.
              const deleted = await tx.judge.deleteMany({
                where: { id: judge.id, tournamentId },
              });
              if (deleted.count !== 1) reject("OPERATION_CONFLICT");
              return identity?.id ?? null;
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
          );
        } catch (error) {
          if (isConcurrentWriteError(error) || isRestrictedDeleteError(error)) {
            reject("OPERATION_CONFLICT");
          }
          throw error;
        }

        if (retiredIdentityId) {
          // A credential issued by a send that raced this deletion commits
          // before the identity update above can proceed, so it may be
          // invisible to the deletion's snapshot. Revoke anything still ACTIVE
          // on the retired identity now. This is defense in depth: a retired
          // identity already fails every credential, claim, and resend check,
          // and the database CHECK forbids claiming it.
          try {
            await dependencies.database.activationCredential.updateMany({
              where: { tournamentIdentityId: retiredIdentityId, status: "ACTIVE" },
              data: {
                status: "REVOKED",
                revokedAt: now,
                revocationReason: JUDGE_DELETION_REVOCATION_REASON,
                encryptedCiphertext: null,
                encryptionIv: null,
                authenticationTag: null,
              },
            });
          } catch {
            // The deletion has committed; the retired identity stays
            // unclaimable regardless, so report the deletion as completed.
          }
        }
        return jsonResponse({ deleted: true }, 200);
      }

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
