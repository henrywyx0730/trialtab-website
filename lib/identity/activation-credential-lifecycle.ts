import { randomUUID } from "node:crypto";

import type {
  ActivationCredential,
  Prisma,
  PrismaClient,
} from "@/app/generated/prisma/client";

import {
  ACTIVATION_TOKEN_FORMAT_VERSION,
  computeActivationVerifier,
  decryptActivationCredential,
  encryptActivationCredential,
  generateActivationId,
  type ActivationEncryptionKeyring,
} from "./activation-credential";

export type ActivationCredentialLifecycleErrorCode =
  | "IDENTITY_NOT_FOUND"
  | "IDENTITY_ALREADY_CLAIMED"
  | "ACTIVE_CREDENTIAL_ALREADY_EXISTS"
  | "NO_ACTIVE_CREDENTIAL"
  | "CREDENTIAL_EXPIRED"
  | "CREDENTIAL_NOT_EXPIRED"
  | "CREDENTIAL_TERMINAL"
  | "CREDENTIAL_RECOVERY_FAILED"
  | "INVALID_TOURNAMENT_IDENTITY"
  | "INVALID_EXPIRATION"
  | "INVALID_REVOCATION_REASON"
  | "CONCURRENT_LIFECYCLE_CONFLICT"
  | "DATA_INTEGRITY_ERROR";

const errorMessages: Record<ActivationCredentialLifecycleErrorCode, string> = {
  IDENTITY_NOT_FOUND: "Tournament identity was not found.",
  IDENTITY_ALREADY_CLAIMED: "Tournament identity is already claimed.",
  ACTIVE_CREDENTIAL_ALREADY_EXISTS:
    "Tournament identity already has an active credential.",
  NO_ACTIVE_CREDENTIAL: "No active credential exists.",
  CREDENTIAL_EXPIRED: "The active credential has expired.",
  CREDENTIAL_NOT_EXPIRED: "The active credential has not expired.",
  CREDENTIAL_TERMINAL: "The credential is in a terminal state.",
  CREDENTIAL_RECOVERY_FAILED: "The Activation ID could not be recovered.",
  INVALID_TOURNAMENT_IDENTITY: "Tournament identity is structurally invalid.",
  INVALID_EXPIRATION: "Credential expiration must be a finite future time.",
  INVALID_REVOCATION_REASON: "A non-empty revocation reason is required.",
  CONCURRENT_LIFECYCLE_CONFLICT:
    "Another credential lifecycle operation won the race.",
  DATA_INTEGRITY_ERROR: "Credential lifecycle data is inconsistent.",
};

export class ActivationCredentialLifecycleError extends Error {
  readonly code: ActivationCredentialLifecycleErrorCode;
  readonly cause?: unknown;

  constructor(
    code: ActivationCredentialLifecycleErrorCode,
    options?: { cause?: unknown }
  ) {
    super(errorMessages[code]);
    this.name = "ActivationCredentialLifecycleError";
    this.code = code;
    Object.defineProperty(this, "cause", {
      value: options?.cause,
      enumerable: false,
    });
  }
}

export type ActivationCredentialMetadata = {
  id: string;
  tournamentIdentityId: string;
  tokenFormatVersion: string;
  encryptionKeyVersion: string;
  status: ActivationCredential["status"];
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
  expiredAt: Date | null;
  revocationReason: string | null;
};

export type CurrentActivationCredentialResolution =
  | { kind: "IDENTITY_NOT_FOUND" }
  | { kind: "IDENTITY_ALREADY_CLAIMED" }
  | { kind: "NO_ACTIVE_CREDENTIAL" }
  | { kind: "DATA_INTEGRITY_ERROR" }
  | { kind: "ACTIVE"; credential: ActivationCredentialMetadata }
  | { kind: "EXPIRED"; credential: ActivationCredentialMetadata };

export type IssuedActivationCredential = {
  kind: "CREATED";
  activationId: string;
  credential: ActivationCredentialMetadata;
};

export type RegeneratedActivationCredential =
  | IssuedActivationCredential
  | {
      kind: "REUSE_ACTIVE_CREDENTIAL";
      credential: ActivationCredentialMetadata;
    };

type LifecycleClient = PrismaClient | Prisma.TransactionClient;

export type ClaimableActivationCredential = {
  credential: ActivationCredentialMetadata;
  identity: {
    id: string;
    tournamentId: string;
    type: "PARTICIPANT" | "JUDGE";
  };
};

type IdentityRecord = {
  id: string;
  tournamentId: string;
  type: "PARTICIPANT" | "JUDGE";
  claimedByUserId: string | null;
  judgeId: string | null;
  teamMemberId: string | null;
  judge: { tournamentId: string } | null;
  teamMember: { team: { tournamentId: string } } | null;
};

type PreparedCredential = {
  activationId: string;
  data: Prisma.ActivationCredentialUncheckedCreateInput;
};

const identitySelect = {
  id: true,
  tournamentId: true,
  type: true,
  claimedByUserId: true,
  judgeId: true,
  teamMemberId: true,
  judge: { select: { tournamentId: true } },
  teamMember: { select: { team: { select: { tournamentId: true } } } },
} as const;

function lifecycleError(
  code: ActivationCredentialLifecycleErrorCode,
  cause?: unknown
) {
  return new ActivationCredentialLifecycleError(code, { cause });
}

function isConcurrentDatabaseError(error: unknown) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "";

  return [
    "P1008",
    "P2002",
    "P2028",
    "P2034",
    "SQLITE_BUSY",
    "SQLITE_BUSY_SNAPSHOT",
  ].includes(code);
}

function mapUnexpectedError(error: unknown): never {
  if (error instanceof ActivationCredentialLifecycleError) throw error;
  if (isConcurrentDatabaseError(error)) {
    throw lifecycleError("CONCURRENT_LIFECYCLE_CONFLICT", error);
  }
  throw lifecycleError("DATA_INTEGRITY_ERROR", error);
}

function validateNow(value: Date) {
  if (!Number.isFinite(value.getTime())) {
    throw lifecycleError("DATA_INTEGRITY_ERROR");
  }
}

function validateExpiration(expiresAt: Date, now: Date) {
  validateNow(now);
  if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now) {
    throw lifecycleError("INVALID_EXPIRATION");
  }
}

function credentialMetadata(
  credential: ActivationCredential
): ActivationCredentialMetadata {
  return {
    id: credential.id,
    tournamentIdentityId: credential.tournamentIdentityId,
    tokenFormatVersion: credential.tokenFormatVersion,
    encryptionKeyVersion: credential.encryptionKeyVersion,
    status: credential.status,
    createdAt: credential.createdAt,
    updatedAt: credential.updatedAt,
    expiresAt: credential.expiresAt,
    consumedAt: credential.consumedAt,
    revokedAt: credential.revokedAt,
    expiredAt: credential.expiredAt,
    revocationReason: credential.revocationReason,
  };
}

function hasCompleteRecoveryMaterial(credential: ActivationCredential) {
  return (
    credential.tokenFormatVersion === ACTIVATION_TOKEN_FORMAT_VERSION &&
    credential.verifier.byteLength === 32 &&
    credential.encryptedCiphertext?.byteLength === 28 &&
    credential.encryptionIv?.byteLength === 12 &&
    credential.authenticationTag?.byteLength === 16
  );
}

async function findIdentity(
  client: LifecycleClient,
  tournamentIdentityId: string
): Promise<IdentityRecord | null> {
  return client.tournamentIdentity.findUnique({
    where: { id: tournamentIdentityId },
    select: identitySelect,
  });
}

function validateIdentity(identity: IdentityRecord) {
  if (identity.type === "JUDGE") {
    if (
      !identity.judgeId ||
      identity.teamMemberId !== null ||
      !identity.judge ||
      identity.judge.tournamentId !== identity.tournamentId
    ) {
      throw lifecycleError("INVALID_TOURNAMENT_IDENTITY");
    }
    return;
  }

  if (
    identity.type !== "PARTICIPANT" ||
    !identity.teamMemberId ||
    identity.judgeId !== null ||
    !identity.teamMember ||
    identity.teamMember.team.tournamentId !== identity.tournamentId
  ) {
    throw lifecycleError("INVALID_TOURNAMENT_IDENTITY");
  }
}

function validateUnclaimedIdentity(identity: IdentityRecord | null) {
  if (!identity) throw lifecycleError("IDENTITY_NOT_FOUND");
  if (identity.claimedByUserId) {
    throw lifecycleError("IDENTITY_ALREADY_CLAIMED");
  }
  validateIdentity(identity);
  return identity;
}

async function activeCredentials(
  client: LifecycleClient,
  tournamentIdentityId: string
) {
  return client.activationCredential.findMany({
    where: { tournamentIdentityId, status: "ACTIVE" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 2,
  });
}

async function latestCredential(
  client: LifecycleClient,
  tournamentIdentityId: string
) {
  return client.activationCredential.findFirst({
    where: { tournamentIdentityId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

async function assertNoCredentialHistory(
  client: LifecycleClient,
  tournamentIdentityId: string,
  excludedCredentialId?: string
) {
  const existing = await client.activationCredential.findFirst({
    where: {
      tournamentIdentityId,
      ...(excludedCredentialId ? { id: { not: excludedCredentialId } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!existing) return;
  if (existing.status === "ACTIVE") {
    throw lifecycleError("ACTIVE_CREDENTIAL_ALREADY_EXISTS");
  }
  throw lifecycleError("CREDENTIAL_TERMINAL");
}

function prepareCredential(
  tournamentIdentityId: string,
  expiresAt: Date,
  keyring: ActivationEncryptionKeyring
): PreparedCredential {
  const id = randomUUID();
  const activationId = generateActivationId();
  const verifier = computeActivationVerifier(activationId);
  const context = {
    credentialId: id,
    tournamentIdentityId,
    tokenFormatVersion: ACTIVATION_TOKEN_FORMAT_VERSION,
    verifier,
    expiresAt,
  } as const;
  const encrypted = encryptActivationCredential(activationId, context, keyring);

  return {
    activationId,
    data: {
      id,
      tournamentIdentityId,
      tokenFormatVersion: ACTIVATION_TOKEN_FORMAT_VERSION,
      verifier: Uint8Array.from(verifier),
      encryptedCiphertext: Uint8Array.from(encrypted.encryptedCiphertext),
      encryptionIv: Uint8Array.from(encrypted.encryptionIv),
      authenticationTag: Uint8Array.from(encrypted.authenticationTag),
      encryptionKeyVersion: encrypted.encryptionKeyVersion,
      expiresAt,
    },
  };
}

export async function resolveActivationCredentialForClaimInTransaction(
  transaction: Prisma.TransactionClient,
  input: { activationId: string; now: Date }
): Promise<ClaimableActivationCredential> {
  validateNow(input.now);
  let verifier: Buffer;
  try {
    verifier = computeActivationVerifier(input.activationId);
  } catch {
    throw lifecycleError("NO_ACTIVE_CREDENTIAL");
  }

  const credential = await transaction.activationCredential.findUnique({
    where: { verifier: Uint8Array.from(verifier) },
  });
  if (!credential) throw lifecycleError("NO_ACTIVE_CREDENTIAL");
  if (credential.status !== "ACTIVE") {
    throw lifecycleError("CREDENTIAL_TERMINAL");
  }
  if (credential.expiresAt <= input.now) {
    throw lifecycleError("CREDENTIAL_EXPIRED");
  }
  if (!hasCompleteRecoveryMaterial(credential)) {
    throw lifecycleError("DATA_INTEGRITY_ERROR");
  }

  const identity = validateUnclaimedIdentity(
    await findIdentity(transaction, credential.tournamentIdentityId)
  );
  return {
    credential: credentialMetadata(credential),
    identity: {
      id: identity.id,
      tournamentId: identity.tournamentId,
      type: identity.type,
    },
  };
}

export async function consumeActivationCredentialForClaimInTransaction(
  transaction: Prisma.TransactionClient,
  input: {
    credentialId: string;
    tournamentIdentityId: string;
    now: Date;
  }
) {
  validateNow(input.now);
  const consumed = await transaction.activationCredential.updateMany({
    where: {
      id: input.credentialId,
      tournamentIdentityId: input.tournamentIdentityId,
      status: "ACTIVE",
      consumedAt: null,
      expiresAt: { gt: input.now },
    },
    data: {
      status: "CONSUMED",
      consumedAt: input.now,
      encryptedCiphertext: null,
      encryptionIv: null,
      authenticationTag: null,
    },
  });
  if (consumed.count !== 1) {
    throw lifecycleError("CONCURRENT_LIFECYCLE_CONFLICT");
  }

  const credential = await transaction.activationCredential.findUniqueOrThrow({
    where: { id: input.credentialId },
  });
  return credentialMetadata(credential);
}

export function createActivationCredentialLifecycleService(options: {
  database: PrismaClient;
  getKeyring: () => ActivationEncryptionKeyring;
}) {
  const { database, getKeyring } = options;

  async function createForIdentity(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now?: Date;
  }): Promise<IssuedActivationCredential> {
    const operationNow = input.now ?? new Date();
    validateExpiration(input.expiresAt, operationNow);

    try {
      validateUnclaimedIdentity(
        await findIdentity(database, input.tournamentIdentityId)
      );
      await assertNoCredentialHistory(database, input.tournamentIdentityId);
      const prepared = prepareCredential(
        input.tournamentIdentityId,
        input.expiresAt,
        getKeyring()
      );

      const credential = await database.$transaction(async (transaction) => {
        const created = await transaction.activationCredential.create({
          data: prepared.data,
        });
        validateUnclaimedIdentity(
          await findIdentity(transaction, input.tournamentIdentityId)
        );
        await assertNoCredentialHistory(
          transaction,
          input.tournamentIdentityId,
          prepared.data.id
        );
        return created;
      });

      return {
        kind: "CREATED",
        activationId: prepared.activationId,
        credential: credentialMetadata(credential),
      };
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  async function resolveCurrent(input: {
    tournamentIdentityId: string;
    now?: Date;
  }): Promise<CurrentActivationCredentialResolution> {
    const operationNow = input.now ?? new Date();
    validateNow(operationNow);

    try {
      const identity = await findIdentity(database, input.tournamentIdentityId);
      if (!identity) return { kind: "IDENTITY_NOT_FOUND" };
      if (identity.claimedByUserId) return { kind: "IDENTITY_ALREADY_CLAIMED" };

      try {
        validateIdentity(identity);
      } catch {
        return { kind: "DATA_INTEGRITY_ERROR" };
      }

      const active = await activeCredentials(database, input.tournamentIdentityId);
      if (active.length === 0) return { kind: "NO_ACTIVE_CREDENTIAL" };
      if (active.length > 1 || !hasCompleteRecoveryMaterial(active[0])) {
        return { kind: "DATA_INTEGRITY_ERROR" };
      }

      const credential = credentialMetadata(active[0]);
      return active[0].expiresAt <= operationNow
        ? { kind: "EXPIRED", credential }
        : { kind: "ACTIVE", credential };
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  async function recoverForResend(input: {
    tournamentIdentityId: string;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    const resolution = await resolveCurrent({ ...input, now: operationNow });

    if (resolution.kind === "IDENTITY_NOT_FOUND") {
      throw lifecycleError("IDENTITY_NOT_FOUND");
    }
    if (resolution.kind === "IDENTITY_ALREADY_CLAIMED") {
      throw lifecycleError("IDENTITY_ALREADY_CLAIMED");
    }
    if (resolution.kind === "DATA_INTEGRITY_ERROR") {
      throw lifecycleError("DATA_INTEGRITY_ERROR");
    }
    if (resolution.kind === "EXPIRED") {
      throw lifecycleError("CREDENTIAL_EXPIRED");
    }
    if (resolution.kind === "NO_ACTIVE_CREDENTIAL") {
      const latest = await latestCredential(database, input.tournamentIdentityId);
      throw lifecycleError(latest ? "CREDENTIAL_TERMINAL" : "NO_ACTIVE_CREDENTIAL");
    }

    const credential = await database.activationCredential.findUnique({
      where: { id: resolution.credential.id },
    });
    if (
      !credential ||
      credential.status !== "ACTIVE" ||
      credential.expiresAt <= operationNow ||
      !hasCompleteRecoveryMaterial(credential)
    ) {
      throw lifecycleError("CREDENTIAL_RECOVERY_FAILED");
    }

    try {
      const activationId = decryptActivationCredential(
        {
          encryptedCiphertext: Buffer.from(credential.encryptedCiphertext!),
          encryptionIv: Buffer.from(credential.encryptionIv!),
          authenticationTag: Buffer.from(credential.authenticationTag!),
          encryptionKeyVersion: credential.encryptionKeyVersion,
        },
        {
          credentialId: credential.id,
          tournamentIdentityId: credential.tournamentIdentityId,
          tokenFormatVersion: ACTIVATION_TOKEN_FORMAT_VERSION,
          verifier: credential.verifier,
          expiresAt: credential.expiresAt,
        },
        getKeyring()
      );

      return {
        kind: "RECOVERED" as const,
        activationId,
        credential: credentialMetadata(credential),
      };
    } catch (error) {
      throw lifecycleError("CREDENTIAL_RECOVERY_FAILED", error);
    }
  }

  async function expire(input: { credentialId: string; now?: Date }) {
    const operationNow = input.now ?? new Date();
    validateNow(operationNow);

    try {
      return await database.$transaction(async (transaction) => {
        const updated = await transaction.activationCredential.updateMany({
          where: {
            id: input.credentialId,
            status: "ACTIVE",
            expiresAt: { lte: operationNow },
          },
          data: {
            status: "EXPIRED",
            expiredAt: operationNow,
            encryptedCiphertext: null,
            encryptionIv: null,
            authenticationTag: null,
          },
        });

        if (updated.count === 0) {
          const current = await transaction.activationCredential.findUnique({
            where: { id: input.credentialId },
          });
          if (!current) throw lifecycleError("NO_ACTIVE_CREDENTIAL");
          if (current.status !== "ACTIVE") {
            throw lifecycleError("CREDENTIAL_TERMINAL");
          }
          if (current.expiresAt > operationNow) {
            throw lifecycleError("CREDENTIAL_NOT_EXPIRED");
          }
          throw lifecycleError("CONCURRENT_LIFECYCLE_CONFLICT");
        }

        const credential = await transaction.activationCredential.findUniqueOrThrow({
          where: { id: input.credentialId },
        });
        return credentialMetadata(credential);
      });
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  async function revoke(input: {
    credentialId: string;
    reason: string;
    now?: Date;
  }) {
    const operationNow = input.now ?? new Date();
    validateNow(operationNow);
    const reason = input.reason.trim();
    if (!reason) throw lifecycleError("INVALID_REVOCATION_REASON");

    try {
      return await database.$transaction(async (transaction) => {
        const updated = await transaction.activationCredential.updateMany({
          where: { id: input.credentialId, status: "ACTIVE" },
          data: {
            status: "REVOKED",
            revokedAt: operationNow,
            revocationReason: reason,
            encryptedCiphertext: null,
            encryptionIv: null,
            authenticationTag: null,
          },
        });

        if (updated.count === 0) {
          const current = await transaction.activationCredential.findUnique({
            where: { id: input.credentialId },
          });
          if (!current) throw lifecycleError("NO_ACTIVE_CREDENTIAL");
          if (current.status !== "ACTIVE") {
            throw lifecycleError("CREDENTIAL_TERMINAL");
          }
          throw lifecycleError("CONCURRENT_LIFECYCLE_CONFLICT");
        }

        const credential = await transaction.activationCredential.findUniqueOrThrow({
          where: { id: input.credentialId },
        });
        return credentialMetadata(credential);
      });
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  async function regenerateForIdentity(input: {
    tournamentIdentityId: string;
    expiresAt: Date;
    now?: Date;
  }): Promise<RegeneratedActivationCredential> {
    const operationNow = input.now ?? new Date();
    validateExpiration(input.expiresAt, operationNow);

    try {
      validateUnclaimedIdentity(
        await findIdentity(database, input.tournamentIdentityId)
      );

      return await database.$transaction(async (transaction) => {
        const expired = await transaction.activationCredential.updateMany({
          where: {
            tournamentIdentityId: input.tournamentIdentityId,
            status: "ACTIVE",
            expiresAt: { lte: operationNow },
          },
          data: {
            status: "EXPIRED",
            expiredAt: operationNow,
            encryptedCiphertext: null,
            encryptionIv: null,
            authenticationTag: null,
          },
        });
        if (expired.count > 1) {
          throw lifecycleError("DATA_INTEGRITY_ERROR");
        }

        validateUnclaimedIdentity(
          await findIdentity(transaction, input.tournamentIdentityId)
        );

        const consumed = await transaction.activationCredential.findFirst({
          where: {
            tournamentIdentityId: input.tournamentIdentityId,
            status: "CONSUMED",
          },
        });
        if (consumed) throw lifecycleError("CREDENTIAL_TERMINAL");

        const active = await activeCredentials(
          transaction,
          input.tournamentIdentityId
        );
        if (active.length > 1) throw lifecycleError("DATA_INTEGRITY_ERROR");
        if (active.length === 1) {
          if (!hasCompleteRecoveryMaterial(active[0])) {
            throw lifecycleError("DATA_INTEGRITY_ERROR");
          }
          if (active[0].expiresAt <= operationNow) {
            throw lifecycleError("CONCURRENT_LIFECYCLE_CONFLICT");
          }
          return {
            kind: "REUSE_ACTIVE_CREDENTIAL" as const,
            credential: credentialMetadata(active[0]),
          };
        }

        const prepared = prepareCredential(
          input.tournamentIdentityId,
          input.expiresAt,
          getKeyring()
        );
        const credential = await transaction.activationCredential.create({
          data: prepared.data,
        });
        return {
          kind: "CREATED" as const,
          activationId: prepared.activationId,
          credential: credentialMetadata(credential),
        };
      });
    } catch (error) {
      return mapUnexpectedError(error);
    }
  }

  return {
    createForIdentity,
    resolveCurrent,
    recoverForResend,
    expire,
    revoke,
    regenerateForIdentity,
  };
}
