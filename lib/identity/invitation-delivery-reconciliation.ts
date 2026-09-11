import { randomUUID } from "node:crypto";

import type {
  InvitationDeliveryAttempt,
  InvitationDeliveryProviderEventOutcome,
  Prisma,
  PrismaClient,
} from "@/app/generated/prisma/client";

export type ProviderDeliveryEffect =
  | "ACCEPTED"
  | "DELIVERED"
  | "FAILED"
  | "IGNORED";

export type ProviderDeliveryEvent = {
  providerName: string;
  providerEventId: string;
  providerEventType: string;
  providerMessageId?: string;
  deliveryAttemptId?: string;
  deliveryEffect: ProviderDeliveryEffect;
  failureCode?: string;
  failureMessage?: string;
  now?: Date;
};

export type ProviderDeliveryReconciliationResult = {
  duplicate: boolean;
  outcome: InvitationDeliveryProviderEventOutcome;
};

export type DeliveryReconciliationErrorCode =
  | "INVALID_PROVIDER_EVENT"
  | "CONCURRENT_RECONCILIATION"
  | "DATA_INTEGRITY_ERROR";

const errorMessages: Record<DeliveryReconciliationErrorCode, string> = {
  INVALID_PROVIDER_EVENT: "Provider delivery event metadata is invalid.",
  CONCURRENT_RECONCILIATION:
    "Another provider delivery reconciliation won the race.",
  DATA_INTEGRITY_ERROR: "Provider delivery reconciliation data is inconsistent.",
};

export class DeliveryReconciliationError extends Error {
  readonly code: DeliveryReconciliationErrorCode;
  readonly cause?: unknown;

  constructor(code: DeliveryReconciliationErrorCode, options?: { cause?: unknown }) {
    super(errorMessages[code]);
    this.name = "DeliveryReconciliationError";
    this.code = code;
    Object.defineProperty(this, "cause", {
      value: options?.cause,
      enumerable: false,
    });
  }
}

type ReconciliationClient = Prisma.TransactionClient;

const limits = {
  providerName: 100,
  providerEventId: 255,
  providerEventType: 100,
  providerMessageId: 255,
  deliveryAttemptId: 255,
  failureCode: 100,
  failureMessage: 1000,
} as const;

function reconciliationError(
  code: DeliveryReconciliationErrorCode,
  cause?: unknown
) {
  return new DeliveryReconciliationError(code, { cause });
}

function normalizeRequired(value: string, field: keyof typeof limits) {
  const normalized = value.trim();
  if (!normalized || normalized.length > limits[field]) {
    throw reconciliationError("INVALID_PROVIDER_EVENT");
  }
  return normalized;
}

function normalizeOptional(
  value: string | undefined,
  field: keyof typeof limits
) {
  return value === undefined ? undefined : normalizeRequired(value, field);
}

function normalizeEvent(input: ProviderDeliveryEvent) {
  return {
    providerName: normalizeRequired(input.providerName, "providerName"),
    providerEventId: normalizeRequired(input.providerEventId, "providerEventId"),
    providerEventType: normalizeRequired(
      input.providerEventType,
      "providerEventType"
    ),
    providerMessageId: normalizeOptional(
      input.providerMessageId,
      "providerMessageId"
    ),
    deliveryAttemptId: normalizeOptional(
      input.deliveryAttemptId,
      "deliveryAttemptId"
    ),
    deliveryEffect: input.deliveryEffect,
    failureCode: normalizeOptional(input.failureCode, "failureCode"),
    failureMessage: normalizeOptional(input.failureMessage, "failureMessage"),
    now: input.now ?? new Date(),
  };
}

function isKnownPrismaError(error: unknown, code: string) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String(error.code) === code
  );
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

type Correlation =
  | { kind: "MATCHED"; attempt: InvitationDeliveryAttempt }
  | { kind: "UNMATCHED" }
  | { kind: "CONFLICT" };

async function correlateAttempt(
  transaction: ReconciliationClient,
  event: ReturnType<typeof normalizeEvent>
): Promise<Correlation> {
  const byAttemptId = event.deliveryAttemptId
    ? await transaction.invitationDeliveryAttempt.findUnique({
        where: { id: event.deliveryAttemptId },
      })
    : null;
  const byProviderMessage = event.providerMessageId
    ? await transaction.invitationDeliveryAttempt.findMany({
        where: {
          providerName: event.providerName,
          providerMessageId: event.providerMessageId,
        },
        take: 2,
      })
    : [];

  if (byProviderMessage.length > 1) return { kind: "CONFLICT" };
  const providerMatch = byProviderMessage[0] ?? null;

  if (event.deliveryAttemptId && event.providerMessageId) {
    if (!byAttemptId && !providerMatch) return { kind: "UNMATCHED" };
    if (!byAttemptId || (providerMatch && providerMatch.id !== byAttemptId.id)) {
      return { kind: "CONFLICT" };
    }
    if (
      (byAttemptId.providerName &&
        byAttemptId.providerName !== event.providerName) ||
      (byAttemptId.providerMessageId &&
        byAttemptId.providerMessageId !== event.providerMessageId)
    ) {
      return { kind: "CONFLICT" };
    }
    return { kind: "MATCHED", attempt: byAttemptId };
  }

  const attempt = byAttemptId ?? providerMatch;
  return attempt ? { kind: "MATCHED", attempt } : { kind: "UNMATCHED" };
}

function metadataUpdate(
  attempt: InvitationDeliveryAttempt,
  event: ReturnType<typeof normalizeEvent>
): Prisma.InvitationDeliveryAttemptUpdateManyMutationInput | null {
  if (!event.providerMessageId) return null;
  if (
    (attempt.providerName && attempt.providerName !== event.providerName) ||
    (attempt.providerMessageId &&
      attempt.providerMessageId !== event.providerMessageId)
  ) {
    return null;
  }
  return {
    providerName: attempt.providerName ?? event.providerName,
    providerMessageId: attempt.providerMessageId ?? event.providerMessageId,
  };
}

async function updateAttempt(
  transaction: ReconciliationClient,
  attempt: InvitationDeliveryAttempt,
  event: ReturnType<typeof normalizeEvent>
): Promise<InvitationDeliveryProviderEventOutcome> {
  if (event.deliveryEffect === "IGNORED") return "IGNORED";

  const providerData = metadataUpdate(attempt, event);
  if (event.providerMessageId && !providerData) return "CONFLICT";

  let outcome: InvitationDeliveryProviderEventOutcome;
  let data: Prisma.InvitationDeliveryAttemptUpdateManyMutationInput | null = null;

  if (event.deliveryEffect === "ACCEPTED") {
    if (attempt.status === "PENDING") {
      outcome = "APPLIED";
      data = {
        ...providerData,
        status: "ACCEPTED",
        acceptedAt: event.now,
      };
    } else if (attempt.status === "ACCEPTED") {
      outcome = "APPLIED";
      data = providerData;
    } else {
      outcome = "IGNORED";
    }
  } else if (event.deliveryEffect === "DELIVERED") {
    if (attempt.status === "PENDING") {
      outcome = "APPLIED";
      data = {
        ...providerData,
        status: "DELIVERED",
        acceptedAt: event.now,
        deliveredAt: event.now,
      };
    } else if (attempt.status === "ACCEPTED") {
      outcome = "APPLIED";
      data = {
        ...providerData,
        status: "DELIVERED",
        deliveredAt: event.now,
      };
    } else if (attempt.status === "DELIVERED") {
      outcome = "APPLIED";
      data = providerData;
    } else {
      outcome = "CONFLICT";
    }
  } else {
    if (attempt.status === "PENDING" || attempt.status === "ACCEPTED") {
      outcome = "APPLIED";
      data = {
        ...providerData,
        status: "FAILED",
        failedAt: event.now,
        failureCode: event.failureCode,
        failureMessage: event.failureMessage,
      };
    } else if (attempt.status === "FAILED") {
      outcome = "APPLIED";
      data = providerData;
    } else {
      outcome = "CONFLICT";
    }
  }

  if (!data) return outcome;

  const updated = await transaction.invitationDeliveryAttempt.updateMany({
    where: { id: attempt.id, status: attempt.status },
    data,
  });
  if (updated.count !== 1) {
    throw reconciliationError("CONCURRENT_RECONCILIATION");
  }
  return outcome;
}

export function createInvitationDeliveryReconciliationService(options: {
  database: PrismaClient;
}) {
  const { database } = options;

  async function reconcile(
    input: ProviderDeliveryEvent
  ): Promise<ProviderDeliveryReconciliationResult> {
    const event = normalizeEvent(input);

    try {
      return await database.$transaction(async (transaction) => {
        const existing =
          await transaction.invitationDeliveryProviderEvent.findUnique({
            where: {
              providerName_providerEventId: {
                providerName: event.providerName,
                providerEventId: event.providerEventId,
              },
            },
          });
        if (existing) {
          return {
            duplicate: true,
            outcome: existing.processingOutcome,
          };
        }

        const skipCorrelation =
          event.deliveryEffect === "IGNORED" &&
          !event.deliveryAttemptId &&
          !event.providerMessageId;
        const correlation = skipCorrelation
          ? ({ kind: "UNMATCHED" } as const)
          : await correlateAttempt(transaction, event);
        const outcome = skipCorrelation
          ? "IGNORED"
          : correlation.kind === "UNMATCHED"
            ? "UNMATCHED"
            : correlation.kind === "CONFLICT"
              ? "CONFLICT"
              : await updateAttempt(transaction, correlation.attempt, event);

        await transaction.invitationDeliveryProviderEvent.create({
          data: {
            id: randomUUID(),
            providerName: event.providerName,
            providerEventId: event.providerEventId,
            providerEventType: event.providerEventType,
            providerMessageId: event.providerMessageId,
            invitationDeliveryAttemptId:
              correlation.kind === "MATCHED" ? correlation.attempt.id : null,
            receivedAt: event.now,
            processedAt: event.now,
            processingOutcome: outcome,
          },
        });

        return { duplicate: false, outcome };
      });
    } catch (error) {
      if (error instanceof DeliveryReconciliationError) throw error;
      if (isKnownPrismaError(error, "P2002")) {
        const existing =
          await database.invitationDeliveryProviderEvent.findUnique({
            where: {
              providerName_providerEventId: {
                providerName: event.providerName,
                providerEventId: event.providerEventId,
              },
            },
          });
        if (existing) {
          return { duplicate: true, outcome: existing.processingOutcome };
        }
      }
      if (isConcurrentDatabaseError(error)) {
        throw reconciliationError("CONCURRENT_RECONCILIATION", error);
      }
      throw reconciliationError("DATA_INTEGRITY_ERROR", error);
    }
  }

  return { reconcile };
}
