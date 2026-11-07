import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";

import {
  ActivationCredentialLifecycleError,
  consumeActivationCredentialForClaimInTransaction,
  resolveActivationCredentialForClaimInTransaction,
  type ClaimableActivationCredential,
} from "./activation-credential-lifecycle";
import {
  AuthenticationChallengeError,
  type createAuthenticationChallengeLifecycleService,
} from "./authentication-challenge-lifecycle";
import type {
  SessionMetadata,
  createSessionInTransaction as createSessionInTransactionType,
  revokeSessionInTransaction as revokeSessionInTransactionType,
} from "./session-lifecycle";
import { computeActivationVerifier } from "./activation-credential";
import { sessionInvalidReason } from "./session";
import { normalizeAuthenticationEmail } from "./user-email";

export type ActivationClaimErrorCode =
  | "ACTIVATION_INVALID_OR_UNAVAILABLE"
  | "INVALID_OR_EXPIRED_CHALLENGE"
  | "CLAIM_CONFLICT"
  | "ACCOUNT_CONTEXT_CONFLICT"
  | "CONCURRENT_CLAIM_CONFLICT"
  | "CONFIGURATION_ERROR"
  | "STORE_FAILED";

const messages: Record<ActivationClaimErrorCode, string> = {
  ACTIVATION_INVALID_OR_UNAVAILABLE: "Activation is invalid or unavailable.",
  INVALID_OR_EXPIRED_CHALLENGE: "The authentication challenge is invalid or expired.",
  CLAIM_CONFLICT: "The tournament identity claim conflicts with existing authority.",
  ACCOUNT_CONTEXT_CONFLICT: "The current account context conflicts with this claim.",
  CONCURRENT_CLAIM_CONFLICT: "Another identity claim operation won the race.",
  CONFIGURATION_ERROR: "Activation claim configuration is unavailable.",
  STORE_FAILED: "Activation claim storage is unavailable.",
};

export class ActivationClaimError extends Error {
  constructor(readonly code: ActivationClaimErrorCode) {
    super(messages[code]);
    this.name = "ActivationClaimError";
  }
}

type ChallengeService = Pick<
  ReturnType<typeof createAuthenticationChallengeLifecycleService>,
  "consume"
>;
type SessionCreator = typeof createSessionInTransactionType;
type SessionRevoker = typeof revokeSessionInTransactionType;
type CreatedSession = { token: string; session: SessionMetadata };

type PresentedSession = { id: string; userId: string } | null;

class ActivationClaimChallengeAbort extends AuthenticationChallengeError {
  constructor(readonly claimCode: ActivationClaimErrorCode) {
    super("INVALID_OR_EXPIRED_CHALLENGE");
    this.name = "ActivationClaimChallengeAbort";
  }
}

function claimError(code: ActivationClaimErrorCode): never {
  throw new ActivationClaimError(code);
}

function abortClaim(code: ActivationClaimErrorCode): never {
  throw new ActivationClaimChallengeAbort(code);
}

async function intendedInvitationEmail(
  database: PrismaClient | Prisma.TransactionClient,
  resolved: ClaimableActivationCredential
) {
  const identity = await database.tournamentIdentity.findUnique({
    where: { id: resolved.identity.id },
    select: { type: true, contactEmail: true },
  });
  if (!identity || identity.type !== resolved.identity.type) {
    abortClaim("CLAIM_CONFLICT");
  }
  if (!identity.contactEmail) {
    if (identity.type === "JUDGE") abortClaim("CLAIM_CONFLICT");
    return null;
  }
  try {
    return normalizeAuthenticationEmail(identity.contactEmail).normalizedEmail;
  } catch {
    abortClaim("CLAIM_CONFLICT");
  }
}

async function requireMatchingInvitationEmail(
  database: PrismaClient | Prisma.TransactionClient,
  resolved: ClaimableActivationCredential,
  normalizedEmail: string
) {
  const invitedEmail = await intendedInvitationEmail(database, resolved);
  if (invitedEmail !== null && invitedEmail !== normalizedEmail) {
    abortClaim("CLAIM_CONFLICT");
  }
}

function validNow(value: Date) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    claimError("STORE_FAILED");
  }
}

function databaseErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
}

function isConcurrentDatabaseError(error: unknown) {
  return [
    "P1008",
    "P2002",
    "P2028",
    "P2034",
    "SQLITE_BUSY",
    "SQLITE_BUSY_SNAPSHOT",
  ].includes(databaseErrorCode(error));
}

function mapLifecycleError(error: unknown): never {
  if (error instanceof ActivationCredentialLifecycleError) {
    if (error.code === "CONCURRENT_LIFECYCLE_CONFLICT") {
      claimError("CONCURRENT_CLAIM_CONFLICT");
    }
    if (error.code === "DATA_INTEGRITY_ERROR") {
      claimError("STORE_FAILED");
    }
    claimError("ACTIVATION_INVALID_OR_UNAVAILABLE");
  }
  throw error;
}

function mapTransactionError(error: unknown): never {
  if (error instanceof ActivationClaimError) throw error;
  if (isConcurrentDatabaseError(error)) {
    claimError("CONCURRENT_CLAIM_CONFLICT");
  }
  claimError("STORE_FAILED");
}

async function revalidatePresentedSession(
  transaction: Prisma.TransactionClient,
  presented: Exclude<PresentedSession, null>,
  now: Date
) {
  const stored = await transaction.session.findUnique({
    where: { id: presented.id },
    include: { user: { select: { id: true, status: true } } },
  });
  if (
    !stored ||
    stored.userId !== presented.userId ||
    stored.user.id !== presented.userId ||
    sessionInvalidReason(stored, stored.user, now)
  ) {
    abortClaim("ACCOUNT_CONTEXT_CONFLICT");
  }
}

async function applyIdentityClaim(
  transaction: Prisma.TransactionClient,
  input: {
    userId: string;
    resolved: ClaimableActivationCredential;
    now: Date;
  }
) {
  const { userId, resolved, now } = input;
  const requiredRole = resolved.identity.type;
  const membership = await transaction.tournamentMembership.findUnique({
    where: {
      userId_tournamentId: {
        userId,
        tournamentId: resolved.identity.tournamentId,
      },
    },
    select: {
      id: true,
      roleGrants: { select: { role: true } },
    },
  });
  const hasRequiredRole =
    membership?.roleGrants.some(({ role }) => role === requiredRole) ?? false;
  if (membership && !hasRequiredRole && requiredRole !== "JUDGE") {
    abortClaim("CLAIM_CONFLICT");
  }

  const existingIdentity = await transaction.tournamentIdentity.findFirst({
    where: {
      tournamentId: resolved.identity.tournamentId,
      claimedByUserId: userId,
      id: { not: resolved.identity.id },
    },
    select: { id: true },
  });
  if (existingIdentity) abortClaim("CLAIM_CONFLICT");

  if (!membership) {
    await transaction.tournamentMembership.create({
      data: {
        userId,
        tournamentId: resolved.identity.tournamentId,
        role: requiredRole,
        createdAt: now,
        updatedAt: now,
        roleGrants: {
          create: { role: requiredRole, createdAt: now },
        },
      },
    });
  } else if (!hasRequiredRole) {
    await transaction.tournamentRoleGrant.create({
      data: {
        membershipId: membership.id,
        role: requiredRole,
        createdAt: now,
      },
    });
  }

  const bound = await transaction.tournamentIdentity.updateMany({
    where: { id: resolved.identity.id, claimedByUserId: null, claimedAt: null },
    data: { claimedByUserId: userId, claimedAt: now, updatedAt: now },
  });
  if (bound.count !== 1) abortClaim("CONCURRENT_CLAIM_CONFLICT");

  try {
    await consumeActivationCredentialForClaimInTransaction(transaction, {
      credentialId: resolved.credential.id,
      tournamentIdentityId: resolved.identity.id,
      now,
    });
  } catch (error) {
    if (
      error instanceof ActivationCredentialLifecycleError &&
      error.code === "CONCURRENT_LIFECYCLE_CONFLICT"
    ) {
      abortClaim("CONCURRENT_CLAIM_CONFLICT");
    }
    throw error;
  }

  return {
    tournamentId: resolved.identity.tournamentId,
    identityType: resolved.identity.type,
  };
}

const previewIdentitySelect = {
  id: true,
  tournamentId: true,
  type: true,
  tournament: { select: { id: true, name: true } },
  judge: { select: { name: true } },
  teamMember: { select: { name: true } },
} as const;

export function createActivationClaimService(options: {
  database: PrismaClient;
  challenges: ChallengeService;
  createSessionInTransaction: SessionCreator;
  revokeSessionInTransaction: SessionRevoker;
}) {
  const { database } = options;

  async function resolveInTransaction(
    transaction: Prisma.TransactionClient,
    activationId: string,
    now: Date
  ) {
    try {
      return await resolveActivationCredentialForClaimInTransaction(transaction, {
        activationId,
        now,
      });
    } catch (error) {
      return mapLifecycleError(error);
    }
  }

  async function preview(input: { activationId: string; now?: Date }) {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    try {
      return await database.$transaction(async (transaction) => {
        let resolved: ClaimableActivationCredential;
        try {
          resolved = await resolveActivationCredentialForClaimInTransaction(
            transaction,
            { activationId: input.activationId, now: operationNow }
          );
        } catch (error) {
          if (error instanceof ActivationCredentialLifecycleError) {
            return { kind: "UNAVAILABLE" as const };
          }
          throw error;
        }

        const identity = await transaction.tournamentIdentity.findUnique({
          where: { id: resolved.identity.id },
          select: previewIdentitySelect,
        });
        if (!identity) return { kind: "UNAVAILABLE" as const };
        const displayName =
          identity.type === "JUDGE"
            ? identity.judge?.name
            : identity.teamMember?.name;
        if (!displayName) return { kind: "UNAVAILABLE" as const };
        return {
          kind: "AVAILABLE" as const,
          identity: {
            type: identity.type,
            displayName,
            tournament: identity.tournament,
          },
        };
      });
    } catch (error) {
      return mapTransactionError(error);
    }
  }

  async function prepareAccountEstablishment(input: {
    activationId: string;
    email: string;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    let normalized;
    try {
      normalized = normalizeAuthenticationEmail(input.email);
    } catch {
      return { kind: "GENERIC_NOOP" as const };
    }

    try {
      return await database.$transaction(async (transaction) => {
        try {
          const resolved = await resolveActivationCredentialForClaimInTransaction(transaction, {
            activationId: input.activationId,
            now: operationNow,
          });
          await requireMatchingInvitationEmail(
            transaction,
            resolved,
            normalized.normalizedEmail
          );
        } catch (error) {
          if (
            error instanceof ActivationCredentialLifecycleError ||
            error instanceof ActivationClaimChallengeAbort
          ) {
            return { kind: "GENERIC_NOOP" as const };
          }
          throw error;
        }
        return {
          kind: "ELIGIBLE" as const,
          email: normalized.displayEmail,
          normalizedEmail: normalized.normalizedEmail,
        };
      });
    } catch (error) {
      return mapTransactionError(error);
    }
  }

  async function completeAccountEstablishment(input: {
    activationId: string;
    challengeSelector: string;
    otp: string;
    presentedSession: PresentedSession;
    now?: Date;
  }): Promise<{ user: { id: string }; session: CreatedSession }> {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    try {
      await database.$transaction((transaction) =>
        resolveInTransaction(transaction, input.activationId, operationNow)
      );
      const consumed = await options.challenges.consume({
        selector: input.challengeSelector,
        otp: input.otp,
        expectedPurpose: "ACCOUNT_ESTABLISHMENT",
        now: operationNow,
        onConsumed: async ({ transaction, challenge }) => {
          const resolved = await resolveInTransaction(
            transaction,
            input.activationId,
            operationNow
          ).catch((error) => {
            if (error instanceof ActivationClaimError) {
              abortClaim(error.code);
            }
            throw error;
          });

          await requireMatchingInvitationEmail(
            transaction,
            resolved,
            challenge.normalizedEmail
          );

          if (input.presentedSession) {
            await revalidatePresentedSession(
              transaction,
              input.presentedSession,
              operationNow
            );
          }

          const ownedEmail = await transaction.userEmail.findUnique({
            where: { normalizedEmail: challenge.normalizedEmail },
            include: { user: true },
          });
          let userId: string;
          if (ownedEmail) {
            if (
              ownedEmail.user.status !== "ACTIVE" ||
              (challenge.userId !== null &&
                challenge.userId !== ownedEmail.userId)
            ) {
              abortClaim("CLAIM_CONFLICT");
            }
            userId = ownedEmail.userId;
          } else {
            if (challenge.userId !== null || input.presentedSession) {
              abortClaim("ACCOUNT_CONTEXT_CONFLICT");
            }
            const user = await transaction.user.create({
              data: {
                status: "ACTIVE",
                createdAt: operationNow,
                updatedAt: operationNow,
              },
              select: { id: true },
            });
            userId = user.id;
            await transaction.userEmail.create({
              data: {
                userId,
                displayEmail: challenge.normalizedEmail,
                normalizedEmail: challenge.normalizedEmail,
                verifiedAt: operationNow,
                isPrimary: true,
                createdAt: operationNow,
                updatedAt: operationNow,
              },
            });
          }

          if (
            input.presentedSession &&
            input.presentedSession.userId !== userId
          ) {
            abortClaim("ACCOUNT_CONTEXT_CONFLICT");
          }

          await applyIdentityClaim(transaction, {
            userId,
            resolved,
            now: operationNow,
          });
          if (input.presentedSession) {
            await options.revokeSessionInTransaction(transaction, {
              sessionId: input.presentedSession.id,
              reason: "SECURITY_ROTATION",
              now: operationNow,
            });
          }
          const session = await options.createSessionInTransaction(transaction, {
            userId,
            now: operationNow,
          });
          return { user: { id: userId }, session };
        },
      });
      return consumed.result;
    } catch (error) {
      if (error instanceof ActivationClaimChallengeAbort) {
        claimError(error.claimCode);
      }
      if (error instanceof AuthenticationChallengeError) {
        if (error.code === "CONFIGURATION_ERROR") {
          claimError("CONFIGURATION_ERROR");
        }
        if (error.code === "DATA_INTEGRITY_ERROR") {
          claimError("STORE_FAILED");
        }
        if (error.code === "CONCURRENT_CHALLENGE_CONFLICT") {
          claimError("CONCURRENT_CLAIM_CONFLICT");
        }
        claimError("INVALID_OR_EXPIRED_CHALLENGE");
      }
      return mapTransactionError(error);
    }
  }

  async function claimAuthenticated(input: {
    activationId: string;
    userId: string;
    sessionId: string;
    now?: Date;
  }): Promise<{
    claim: { tournamentId: string; identityType: "JUDGE" | "PARTICIPANT" };
    session: CreatedSession;
  }> {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    try {
      return await database.$transaction(async (transaction) => {
        const storedSession = await transaction.session.findUnique({
          where: { id: input.sessionId },
          include: { user: { select: { id: true, status: true } } },
        });
        if (
          !storedSession ||
          storedSession.userId !== input.userId ||
          storedSession.user.id !== input.userId ||
          sessionInvalidReason(storedSession, storedSession.user, operationNow)
        ) {
          abortClaim("ACCOUNT_CONTEXT_CONFLICT");
        }

        const resolved = await resolveInTransaction(
          transaction,
          input.activationId,
          operationNow
        );
        const invitedEmail = await intendedInvitationEmail(transaction, resolved);
        if (invitedEmail !== null) {
          const ownsInvitedEmail = await transaction.userEmail.findFirst({
            where: {
              userId: input.userId,
              normalizedEmail: invitedEmail,
            },
            select: { id: true },
          });
          if (!ownsInvitedEmail) abortClaim("CLAIM_CONFLICT");
        }
        const claim = await applyIdentityClaim(transaction, {
          userId: input.userId,
          resolved,
          now: operationNow,
        });
        await options.revokeSessionInTransaction(transaction, {
          sessionId: input.sessionId,
          reason: "SECURITY_ROTATION",
          now: operationNow,
        });
        const session = await options.createSessionInTransaction(transaction, {
          userId: input.userId,
          now: operationNow,
        });
        return { claim, session };
      });
    } catch (error) {
      if (error instanceof ActivationClaimChallengeAbort) {
        claimError(error.claimCode);
      }
      return mapTransactionError(error);
    }
  }

  // One-click Judge acceptance. The invitation credential is a single-use,
  // high-entropy secret delivered only to the Judge's contact email. Holding it
  // may create a brand-new account whose only authority is this invitation, but
  // it never opens a session for an account that already exists: sessions are
  // not tournament-scoped, so such a session would reach every tournament,
  // profile, and session operation of that account. Existing accounts must be
  // signed in (normal email-code sign-in) as the invited email first.
  // Authority comes only from the server-side identity and credential records.
  // Activation still requires an explicit POST from the page (never a GET or a
  // page-load request), so email link scanners cannot consume it.
  async function acceptJudgeInvitation(input: {
    activationId: string;
    presentedSession: PresentedSession;
    now?: Date;
  }): Promise<
    | {
        kind: "ACTIVATED";
        claim: { tournamentId: string; identityType: "JUDGE" | "PARTICIPANT" };
        user: { id: string };
        session: CreatedSession;
      }
    | { kind: "SIGN_IN_REQUIRED" }
    | { kind: "ACCOUNT_STEP_REQUIRED" }
  > {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    try {
      return await database.$transaction(async (transaction) => {
        const resolved = await resolveInTransaction(
          transaction,
          input.activationId,
          operationNow
        );
        // Participant invitations keep the account flow; only Judge
        // invitations, which always name a contact email, qualify.
        if (resolved.identity.type !== "JUDGE") {
          return { kind: "ACCOUNT_STEP_REQUIRED" as const };
        }
        const invitedEmail = await intendedInvitationEmail(transaction, resolved);
        if (invitedEmail === null) abortClaim("CLAIM_CONFLICT");

        const presented = input.presentedSession;
        if (presented) {
          await revalidatePresentedSession(transaction, presented, operationNow);
        }

        const ownedEmail = await transaction.userEmail.findUnique({
          where: { normalizedEmail: invitedEmail },
          include: { user: { select: { id: true, status: true } } },
        });
        let userId: string;
        if (ownedEmail) {
          if (ownedEmail.user.status !== "ACTIVE") abortClaim("CLAIM_CONFLICT");
          if (presented && presented.userId !== ownedEmail.userId) {
            abortClaim("ACCOUNT_CONTEXT_CONFLICT");
          }
          // The link alone never authenticates an existing account.
          if (!presented) return { kind: "SIGN_IN_REQUIRED" as const };
          userId = ownedEmail.userId;
        } else {
          // Never attach a new account's invitation to whoever is signed in.
          if (presented) abortClaim("ACCOUNT_CONTEXT_CONFLICT");
          const user = await transaction.user.create({
            data: {
              status: "ACTIVE",
              createdAt: operationNow,
              updatedAt: operationNow,
            },
            select: { id: true },
          });
          userId = user.id;
          await transaction.userEmail.create({
            data: {
              userId,
              displayEmail: invitedEmail,
              normalizedEmail: invitedEmail,
              verifiedAt: operationNow,
              isPrimary: true,
              createdAt: operationNow,
              updatedAt: operationNow,
            },
          });
        }

        const claim = await applyIdentityClaim(transaction, {
          userId,
          resolved,
          now: operationNow,
        });
        if (presented) {
          await options.revokeSessionInTransaction(transaction, {
            sessionId: presented.id,
            reason: "SECURITY_ROTATION",
            now: operationNow,
          });
        }
        const session = await options.createSessionInTransaction(transaction, {
          userId,
          now: operationNow,
        });
        return {
          kind: "ACTIVATED" as const,
          claim,
          user: { id: userId },
          session,
        };
      });
    } catch (error) {
      if (error instanceof ActivationClaimChallengeAbort) {
        claimError(error.claimCode);
      }
      return mapTransactionError(error);
    }
  }

  // Explains an unavailable invitation to the holder of its secret. A value
  // that matches no credential is reported only as INVALID.
  async function unavailableReason(input: {
    activationId: string;
    now?: Date;
  }): Promise<"EXPIRED" | "USED" | "REVOKED" | "INVALID"> {
    const operationNow = input.now ?? new Date();
    validNow(operationNow);
    let verifier: Buffer;
    try {
      verifier = computeActivationVerifier(input.activationId);
    } catch {
      return "INVALID";
    }
    try {
      const credential = await database.activationCredential.findUnique({
        where: { verifier: Uint8Array.from(verifier) },
        select: {
          status: true,
          expiresAt: true,
          tournamentIdentity: { select: { claimedByUserId: true } },
        },
      });
      if (!credential) return "INVALID";
      if (credential.status === "CONSUMED") return "USED";
      if (credential.status === "REVOKED") return "REVOKED";
      if (credential.status === "EXPIRED" || credential.expiresAt <= operationNow) {
        return "EXPIRED";
      }
      if (credential.tournamentIdentity.claimedByUserId) return "USED";
      return "INVALID";
    } catch {
      claimError("STORE_FAILED");
    }
  }

  return {
    preview,
    prepareAccountEstablishment,
    completeAccountEstablishment,
    claimAuthenticated,
    acceptJudgeInvitation,
    unavailableReason,
  };
}
