import { randomUUID } from "node:crypto";

import type {
  InvitationDeliveryAttempt,
  Prisma,
  PrismaClient,
} from "@/app/generated/prisma/client";

export type DeliveryTrackingErrorCode =
  | "CREDENTIAL_NOT_FOUND"
  | "CREDENTIAL_NOT_DELIVERABLE"
  | "IDENTITY_ALREADY_CLAIMED"
  | "RECIPIENT_MISSING"
  | "ATTEMPT_NOT_FOUND"
  | "INVALID_DELIVERY_TRANSITION"
  | "CONCURRENT_DELIVERY_TRANSITION"
  | "INVALID_DELIVERY_METADATA"
  | "DATA_INTEGRITY_ERROR";

const errorMessages: Record<DeliveryTrackingErrorCode, string> = {
  CREDENTIAL_NOT_FOUND: "Activation credential was not found.",
  CREDENTIAL_NOT_DELIVERABLE: "Activation credential is not deliverable.",
  IDENTITY_ALREADY_CLAIMED: "Tournament identity is already claimed.",
  RECIPIENT_MISSING: "A non-empty recipient email is required.",
  ATTEMPT_NOT_FOUND: "Invitation delivery attempt was not found.",
  INVALID_DELIVERY_TRANSITION: "Invitation delivery transition is not allowed.",
  CONCURRENT_DELIVERY_TRANSITION:
    "Another delivery transition won the race.",
  INVALID_DELIVERY_METADATA: "Invitation delivery metadata is invalid.",
  DATA_INTEGRITY_ERROR: "Invitation delivery data is inconsistent.",
};

export class DeliveryTrackingError extends Error {
  readonly code: DeliveryTrackingErrorCode;
  readonly cause?: unknown;

  constructor(code: DeliveryTrackingErrorCode, options?: { cause?: unknown }) {
    super(errorMessages[code]);
    this.name = "DeliveryTrackingError";
    this.code = code;
    Object.defineProperty(this, "cause", {
      value: options?.cause,
      enumerable: false,
    });
  }
}

export type InvitationDeliveryAttemptMetadata = {
  id: string;
  activationCredentialId: string;
  recipientEmail: string;
  status: InvitationDeliveryAttempt["status"];
  createdAt: Date;
  updatedAt: Date;
  acceptedAt: Date | null;
  deliveredAt: Date | null;
  failedAt: Date | null;
  providerName: string | null;
  providerMessageId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
};

type DeliveryClient = PrismaClient | Prisma.TransactionClient;

type OptionalDeliveryMetadata = {
  providerName?: string;
  providerMessageId?: string;
  failureCode?: string;
  failureMessage?: string;
};

const metadataLimits = {
  providerName: 100,
  providerMessageId: 255,
  failureCode: 100,
  failureMessage: 1000,
} as const;

function deliveryError(
  code: DeliveryTrackingErrorCode,
  cause?: unknown
): DeliveryTrackingError {
  return new DeliveryTrackingError(code, { cause });
}

function metadata(
  attempt: InvitationDeliveryAttempt
): InvitationDeliveryAttemptMetadata {
  return {
    id: attempt.id,
    activationCredentialId: attempt.activationCredentialId,
    recipientEmail: attempt.recipientEmail,
    status: attempt.status,
    createdAt: attempt.createdAt,
    updatedAt: attempt.updatedAt,
    acceptedAt: attempt.acceptedAt,
    deliveredAt: attempt.deliveredAt,
    failedAt: attempt.failedAt,
    providerName: attempt.providerName,
    providerMessageId: attempt.providerMessageId,
    failureCode: attempt.failureCode,
    failureMessage: attempt.failureMessage,
  };
}

function normalizeRecipientEmail(recipientEmail: string) {
  const normalized = recipientEmail.trim();
  if (!normalized) throw deliveryError("RECIPIENT_MISSING");
  return normalized;
}

function normalizeOptionalMetadata(
  value: string | undefined,
  field: keyof typeof metadataLimits
) {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > metadataLimits[field]) {
    throw deliveryError("INVALID_DELIVERY_METADATA");
  }
  return normalized;
}

function normalizedMetadata(input: OptionalDeliveryMetadata) {
  return {
    providerName: normalizeOptionalMetadata(input.providerName, "providerName"),
    providerMessageId: normalizeOptionalMetadata(
      input.providerMessageId,
      "providerMessageId"
    ),
    failureCode: normalizeOptionalMetadata(input.failureCode, "failureCode"),
    failureMessage: normalizeOptionalMetadata(
      input.failureMessage,
      "failureMessage"
    ),
  };
}

function isConcurrentDatabaseError(error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";
  const message = error instanceof Error ? error.message : "";
  return (
    ["P1008", "P2028", "P2034"].includes(code) ||
    /SQLITE_BUSY|database is locked|SQLITE_BUSY_SNAPSHOT/i.test(message)
  );
}

function mapUnexpectedError(error: unknown): never {
  if (error instanceof DeliveryTrackingError) throw error;
  if (isConcurrentDatabaseError(error)) {
    throw deliveryError("CONCURRENT_DELIVERY_TRANSITION", error);
  }
  throw deliveryError("DATA_INTEGRITY_ERROR", error);
}

async function findCredential(
  client: DeliveryClient,
  activationCredentialId: string
) {
  return client.activationCredential.findUnique({
    where: { id: activationCredentialId },
    include: {
      tournamentIdentity: {
        select: { claimedByUserId: true },
      },
    },
  });
}

function validateDeliverableCredential(
  credential: Awaited<ReturnType<typeof findCredential>>,
  now: Date
) {
  if (!credential) throw deliveryError("CREDENTIAL_NOT_FOUND");
  if (credential.tournamentIdentity.claimedByUserId) {
    throw deliveryError("IDENTITY_ALREADY_CLAIMED");
  }
  if (credential.status !== "ACTIVE" || credential.expiresAt <= now) {
    throw deliveryError("CREDENTIAL_NOT_DELIVERABLE");
  }
  return credential;
}

async function transitionAttempt(
  database: PrismaClient,
  input: {
    attemptId: string;
    allowedStatuses: InvitationDeliveryAttempt["status"][];
    data: Prisma.InvitationDeliveryAttemptUpdateManyMutationInput;
  }
) {
  try {
    return await database.$transaction(async (transaction) => {
      const updated = await transaction.invitationDeliveryAttempt.updateMany({
        where: {
          id: input.attemptId,
          status: { in: input.allowedStatuses },
        },
        data: input.data,
      });
      if (updated.count === 1) {
        return metadata(
          await transaction.invitationDeliveryAttempt.findUniqueOrThrow({
            where: { id: input.attemptId },
          })
        );
      }

      const current = await transaction.invitationDeliveryAttempt.findUnique({
        where: { id: input.attemptId },
      });
      if (!current) throw deliveryError("ATTEMPT_NOT_FOUND");
      if (!input.allowedStatuses.includes(current.status)) {
        throw deliveryError("INVALID_DELIVERY_TRANSITION");
      }
      throw deliveryError("CONCURRENT_DELIVERY_TRANSITION");
    });
  } catch (error) {
    return mapUnexpectedError(error);
  }
}

export function createInvitationDeliveryTrackingService(options: {
  database: PrismaClient;
}) {
  const { database } = options;

  async function createAttempt(input: {
    activationCredentialId: string;
    recipientEmail: string;
    now?: Date;
  }) {
    const recipientEmail = normalizeRecipientEmail(input.recipientEmail);
    const operationNow = input.now ?? new Date();

    try {
      return await database.$transaction(async (transaction) => {
        validateDeliverableCredential(
          await findCredential(transaction, input.activationCredentialId),
          operationNow
        );
        return metadata(
          await transaction.invitationDeliveryAttempt.create({
            data: {
              id: randomUUID(),
              activationCredentialId: input.activationCredentialId,
              recipientEmail,
            },
          })
        );
      });
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  async function markAccepted(input: {
    attemptId: string;
    providerName?: string;
    providerMessageId?: string;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    const values = normalizedMetadata(input);
    return transitionAttempt(database, {
      attemptId: input.attemptId,
      allowedStatuses: ["PENDING"],
      data: {
        status: "ACCEPTED",
        acceptedAt: operationNow,
        providerName: values.providerName,
        providerMessageId: values.providerMessageId,
      },
    });
  }

  async function markDelivered(input: {
    attemptId: string;
    providerName?: string;
    providerMessageId?: string;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    const values = normalizedMetadata(input);
    return transitionAttempt(database, {
      attemptId: input.attemptId,
      allowedStatuses: ["ACCEPTED"],
      data: {
        status: "DELIVERED",
        deliveredAt: operationNow,
        providerName: values.providerName,
        providerMessageId: values.providerMessageId,
      },
    });
  }

  async function markFailed(input: {
    attemptId: string;
    providerName?: string;
    providerMessageId?: string;
    failureCode?: string;
    failureMessage?: string;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    const values = normalizedMetadata(input);
    return transitionAttempt(database, {
      attemptId: input.attemptId,
      allowedStatuses: ["PENDING", "ACCEPTED"],
      data: {
        status: "FAILED",
        failedAt: operationNow,
        providerName: values.providerName,
        providerMessageId: values.providerMessageId,
        failureCode: values.failureCode,
        failureMessage: values.failureMessage,
      },
    });
  }

  async function getDeliveryHistory(input:
    | { activationCredentialId: string; tournamentIdentityId?: never }
    | { tournamentIdentityId: string; activationCredentialId?: never }) {
    const where =
      "activationCredentialId" in input
        ? { activationCredentialId: input.activationCredentialId }
        : {
            activationCredential: {
              tournamentIdentityId: input.tournamentIdentityId,
            },
          };
    return (
      await database.invitationDeliveryAttempt.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    ).map(metadata);
  }

  return {
    createAttempt,
    markAccepted,
    markDelivered,
    markFailed,
    getDeliveryHistory,
  };
}
