import type { PrismaClient } from "@/app/generated/prisma/client";

import {
  ActivationCredentialLifecycleError,
  type ActivationCredentialMetadata,
  type createActivationCredentialLifecycleService,
} from "./activation-credential-lifecycle";
import type {
  InvitationEmailSendResult,
  InvitationEmailSender,
} from "./invitation-email";
import {
  renderActivationInvitation,
  type InvitationIdentityProjection,
} from "./invitation-email-renderer";
import {
  DeliveryTrackingError,
  type InvitationDeliveryAttemptMetadata,
  type createInvitationDeliveryTrackingService,
} from "./invitation-delivery-tracking";

export type InvitationSendingErrorCode =
  | "IDENTITY_NOT_FOUND"
  | "IDENTITY_ALREADY_CLAIMED"
  | "CONTACT_EMAIL_MISSING"
  | "INVALID_TOURNAMENT_IDENTITY"
  | "CREDENTIAL_NOT_RESENDABLE"
  | "ACTIVE_CREDENTIAL_REQUIRES_RESEND"
  | "CREDENTIAL_LIFECYCLE_FAILED"
  | "DELIVERY_TRACKING_FAILED"
  | "CONCURRENT_SEND_CONFLICT";

const errorMessages: Record<InvitationSendingErrorCode, string> = {
  IDENTITY_NOT_FOUND: "Tournament identity was not found.",
  IDENTITY_ALREADY_CLAIMED: "Tournament identity is already claimed.",
  CONTACT_EMAIL_MISSING: "Tournament identity has no contact email.",
  INVALID_TOURNAMENT_IDENTITY: "Tournament identity is structurally invalid.",
  CREDENTIAL_NOT_RESENDABLE: "Activation credential cannot be resent.",
  ACTIVE_CREDENTIAL_REQUIRES_RESEND:
    "The active credential should be resent instead of regenerated.",
  CREDENTIAL_LIFECYCLE_FAILED: "Activation credential operation failed.",
  DELIVERY_TRACKING_FAILED: "Invitation delivery tracking failed.",
  CONCURRENT_SEND_CONFLICT: "Another invitation operation won the race.",
};

export class InvitationSendingError extends Error {
  readonly code: InvitationSendingErrorCode;
  readonly cause?: unknown;

  constructor(code: InvitationSendingErrorCode, options?: { cause?: unknown }) {
    super(errorMessages[code]);
    this.name = "InvitationSendingError";
    this.code = code;
    Object.defineProperty(this, "cause", {
      value: options?.cause,
      enumerable: false,
    });
  }
}

export type InvitationSendOutcome = {
  kind: "ACCEPTED" | "FAILED";
  credential: ActivationCredentialMetadata;
  attempt: InvitationDeliveryAttemptMetadata;
};

type ActivationCredentialService = ReturnType<
  typeof createActivationCredentialLifecycleService
>;
type DeliveryTrackingService = ReturnType<
  typeof createInvitationDeliveryTrackingService
>;

type InvitationProjection = {
  recipientEmail: string;
  identity: InvitationIdentityProjection;
};

const identityProjectionSelect = {
  id: true,
  tournamentId: true,
  type: true,
  claimedByUserId: true,
  contactEmail: true,
  tournament: { select: { name: true } },
  judge: { select: { name: true, tournamentId: true } },
  teamMember: {
    select: {
      name: true,
      team: {
        select: { tournamentId: true, teamNumber: true, name: true },
      },
    },
  },
} as const;

function sendingError(code: InvitationSendingErrorCode, cause?: unknown) {
  return new InvitationSendingError(code, { cause });
}

function mapLifecycleError(error: unknown): never {
  if (!(error instanceof ActivationCredentialLifecycleError)) {
    throw sendingError("CREDENTIAL_LIFECYCLE_FAILED", error);
  }

  if (error.code === "IDENTITY_NOT_FOUND") {
    throw sendingError("IDENTITY_NOT_FOUND", error);
  }
  if (error.code === "IDENTITY_ALREADY_CLAIMED") {
    throw sendingError("IDENTITY_ALREADY_CLAIMED", error);
  }
  if (error.code === "INVALID_TOURNAMENT_IDENTITY") {
    throw sendingError("INVALID_TOURNAMENT_IDENTITY", error);
  }
  if (error.code === "CONCURRENT_LIFECYCLE_CONFLICT") {
    throw sendingError("CONCURRENT_SEND_CONFLICT", error);
  }
  if (
    [
      "ACTIVE_CREDENTIAL_ALREADY_EXISTS",
      "NO_ACTIVE_CREDENTIAL",
      "CREDENTIAL_EXPIRED",
      "CREDENTIAL_TERMINAL",
      "CREDENTIAL_RECOVERY_FAILED",
    ].includes(error.code)
  ) {
    throw sendingError("CREDENTIAL_NOT_RESENDABLE", error);
  }
  throw sendingError("CREDENTIAL_LIFECYCLE_FAILED", error);
}

function mapTrackingError(error: unknown): never {
  if (
    error instanceof DeliveryTrackingError &&
    error.code === "CONCURRENT_DELIVERY_TRANSITION"
  ) {
    throw sendingError("CONCURRENT_SEND_CONFLICT", error);
  }
  throw sendingError("DELIVERY_TRACKING_FAILED", error);
}

function teamDisplay(team: { teamNumber: string; name: string | null }) {
  const number = `Team ${team.teamNumber}`;
  return team.name?.trim() ? `${number} - ${team.name.trim()}` : number;
}

async function resolveInvitationProjection(
  database: PrismaClient,
  tournamentIdentityId: string
): Promise<InvitationProjection> {
  const identity = await database.tournamentIdentity.findUnique({
    where: { id: tournamentIdentityId },
    select: identityProjectionSelect,
  });
  if (!identity) throw sendingError("IDENTITY_NOT_FOUND");
  if (identity.claimedByUserId) throw sendingError("IDENTITY_ALREADY_CLAIMED");

  const recipientEmail = identity.contactEmail?.trim();
  if (!recipientEmail) throw sendingError("CONTACT_EMAIL_MISSING");

  if (identity.type === "JUDGE") {
    if (
      !identity.judge ||
      identity.teamMember !== null ||
      identity.judge.tournamentId !== identity.tournamentId
    ) {
      throw sendingError("INVALID_TOURNAMENT_IDENTITY");
    }
    return {
      recipientEmail,
      identity: {
        type: "JUDGE",
        tournamentName: identity.tournament.name,
        personName: identity.judge.name,
      },
    };
  }

  if (
    identity.type !== "PARTICIPANT" ||
    !identity.teamMember ||
    identity.judge !== null ||
    identity.teamMember.team.tournamentId !== identity.tournamentId
  ) {
    throw sendingError("INVALID_TOURNAMENT_IDENTITY");
  }

  return {
    recipientEmail,
    identity: {
      type: "PARTICIPANT",
      tournamentName: identity.tournament.name,
      personName: identity.teamMember.name,
      teamDisplay: teamDisplay(identity.teamMember.team),
    },
  };
}

function safeSenderFailure(): InvitationEmailSendResult {
  return {
    kind: "FAILED",
    providerName: "email-provider",
    failureCode: "EMAIL_SENDER_FAILED",
    failureMessage: "Invitation email sender failed.",
  };
}

export function createInvitationSendingService(options: {
  database: PrismaClient;
  activationCredentials: ActivationCredentialService;
  deliveryTracking: DeliveryTrackingService;
  emailSender: InvitationEmailSender;
  applicationOrigin: string;
}) {
  const {
    database,
    activationCredentials,
    deliveryTracking,
    emailSender,
    applicationOrigin,
  } = options;

  async function deliver(input: {
    projection: InvitationProjection;
    activationId: string;
    credential: ActivationCredentialMetadata;
    now: Date;
  }): Promise<InvitationSendOutcome> {
    let pending: InvitationDeliveryAttemptMetadata;
    try {
      pending = await deliveryTracking.createAttempt({
        activationCredentialId: input.credential.id,
        recipientEmail: input.projection.recipientEmail,
        now: input.now,
      });
    } catch (error) {
      return mapTrackingError(error);
    }

    const rendered = renderActivationInvitation({
      applicationOrigin,
      activationId: input.activationId,
      expiresAt: input.credential.expiresAt,
      identity: input.projection.identity,
    });
    let providerResult: InvitationEmailSendResult;
    try {
      providerResult = await emailSender.sendInvitation({
        recipientEmail: input.projection.recipientEmail,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        idempotencyKey: pending.id,
      });
    } catch {
      providerResult = safeSenderFailure();
    }

    try {
      const attempt =
        providerResult.kind === "ACCEPTED"
          ? await deliveryTracking.markAccepted({
              attemptId: pending.id,
              providerName: providerResult.providerName,
              ...(providerResult.providerMessageId
                ? { providerMessageId: providerResult.providerMessageId }
                : {}),
              now: input.now,
            })
          : await deliveryTracking.markFailed({
              attemptId: pending.id,
              providerName: providerResult.providerName,
              failureCode: providerResult.failureCode,
              failureMessage: providerResult.failureMessage,
              now: input.now,
            });
      return {
        kind: providerResult.kind,
        credential: input.credential,
        attempt,
      };
    } catch (error) {
      return mapTrackingError(error);
    }
  }

  async function issueForInitialSend(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now: Date;
  }) {
    try {
      return await activationCredentials.createForIdentity(input);
    } catch (error) {
      return mapLifecycleError(error);
    }
  }

  async function recoverActive(input: {
    tournamentIdentityId: string;
    now: Date;
  }) {
    try {
      return await activationCredentials.recoverForResend(input);
    } catch (error) {
      return mapLifecycleError(error);
    }
  }

  async function regenerate(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now: Date;
  }) {
    try {
      const result = await activationCredentials.regenerateForIdentity(input);
      return result.kind === "CREATED"
        ? result
        : await recoverActive({
            tournamentIdentityId: input.tournamentIdentityId,
            now: input.now,
          });
    } catch (error) {
      return mapLifecycleError(error);
    }
  }

  async function sendInitialInvitationForIdentity(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    const projection = await resolveInvitationProjection(
      database,
      input.tournamentIdentityId
    );
    const issued = await issueForInitialSend({ ...input, now: operationNow });
    return deliver({
      projection,
      activationId: issued.activationId,
      credential: issued.credential,
      now: operationNow,
    });
  }

  async function resendInvitationForIdentity(input: {
    tournamentIdentityId: string;
    replacementExpiresAt: Date;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    const projection = await resolveInvitationProjection(
      database,
      input.tournamentIdentityId
    );
    const resolution = await activationCredentials.resolveCurrent({
      tournamentIdentityId: input.tournamentIdentityId,
      now: operationNow,
    });

    if (resolution.kind === "IDENTITY_NOT_FOUND") {
      throw sendingError("IDENTITY_NOT_FOUND");
    }
    if (resolution.kind === "IDENTITY_ALREADY_CLAIMED") {
      throw sendingError("IDENTITY_ALREADY_CLAIMED");
    }
    if (resolution.kind === "DATA_INTEGRITY_ERROR") {
      throw sendingError("CREDENTIAL_LIFECYCLE_FAILED");
    }
    if (resolution.kind === "NO_ACTIVE_CREDENTIAL") {
      throw sendingError("CREDENTIAL_NOT_RESENDABLE");
    }

    const recovered =
      resolution.kind === "ACTIVE"
        ? await recoverActive({
            tournamentIdentityId: input.tournamentIdentityId,
            now: operationNow,
          })
        : await regenerate({
            tournamentIdentityId: input.tournamentIdentityId,
            expiresAt: input.replacementExpiresAt,
            now: operationNow,
          });
    return deliver({
      projection,
      activationId: recovered.activationId,
      credential: recovered.credential,
      now: operationNow,
    });
  }

  async function regenerateAndSendInvitationForIdentity(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    const projection = await resolveInvitationProjection(
      database,
      input.tournamentIdentityId
    );
    const resolution = await activationCredentials.resolveCurrent({
      tournamentIdentityId: input.tournamentIdentityId,
      now: operationNow,
    });
    if (resolution.kind === "ACTIVE") {
      throw sendingError("ACTIVE_CREDENTIAL_REQUIRES_RESEND");
    }
    if (resolution.kind === "IDENTITY_NOT_FOUND") {
      throw sendingError("IDENTITY_NOT_FOUND");
    }
    if (resolution.kind === "IDENTITY_ALREADY_CLAIMED") {
      throw sendingError("IDENTITY_ALREADY_CLAIMED");
    }
    if (resolution.kind === "DATA_INTEGRITY_ERROR") {
      throw sendingError("CREDENTIAL_LIFECYCLE_FAILED");
    }

    const issued = await regenerate({
      tournamentIdentityId: input.tournamentIdentityId,
      expiresAt: input.expiresAt,
      now: operationNow,
    });
    return deliver({
      projection,
      activationId: issued.activationId,
      credential: issued.credential,
      now: operationNow,
    });
  }

  return {
    sendInitialInvitationForIdentity,
    resendInvitationForIdentity,
    regenerateAndSendInvitationForIdentity,
  };
}
