-- CreateTable
CREATE TABLE "ActivationCredential" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tournamentIdentityId" TEXT NOT NULL,
    "tokenFormatVersion" TEXT NOT NULL DEFAULT 'N1',
    "verifier" BLOB NOT NULL,
    "encryptedCiphertext" BLOB,
    "encryptionIv" BLOB,
    "authenticationTag" BLOB,
    "encryptionKeyVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "revokedAt" DATETIME,
    "expiredAt" DATETIME,
    "revocationReason" TEXT,
    CONSTRAINT "ActivationCredential_tournamentIdentityId_fkey" FOREIGN KEY ("tournamentIdentityId") REFERENCES "TournamentIdentity" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ActivationCredential_tokenFormatVersion_check" CHECK ("tokenFormatVersion" = 'N1'),
    CONSTRAINT "ActivationCredential_verifier_check" CHECK (length("verifier") = 32),
    CONSTRAINT "ActivationCredential_keyVersion_check" CHECK (length(trim("encryptionKeyVersion")) > 0),
    CONSTRAINT "ActivationCredential_status_check" CHECK ("status" IN ('ACTIVE', 'CONSUMED', 'REVOKED', 'EXPIRED')),
    CONSTRAINT "ActivationCredential_expiry_check" CHECK (
      julianday("createdAt") IS NOT NULL
      AND julianday("expiresAt") IS NOT NULL
      AND julianday("expiresAt") > julianday("createdAt")
    ),
    CONSTRAINT "ActivationCredential_recovery_material_check" CHECK (
      (
        "status" = 'ACTIVE'
        AND "encryptedCiphertext" IS NOT NULL
        AND length("encryptedCiphertext") = 28
        AND "encryptionIv" IS NOT NULL
        AND length("encryptionIv") = 12
        AND "authenticationTag" IS NOT NULL
        AND length("authenticationTag") = 16
      )
      OR
      (
        "status" IN ('CONSUMED', 'REVOKED', 'EXPIRED')
        AND "encryptedCiphertext" IS NULL
        AND "encryptionIv" IS NULL
        AND "authenticationTag" IS NULL
      )
    ),
    CONSTRAINT "ActivationCredential_lifecycle_check" CHECK (
      (
        "status" = 'ACTIVE'
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
        AND "expiredAt" IS NULL
        AND "revocationReason" IS NULL
      )
      OR
      (
        "status" = 'CONSUMED'
        AND "consumedAt" IS NOT NULL
        AND "revokedAt" IS NULL
        AND "expiredAt" IS NULL
        AND "revocationReason" IS NULL
      )
      OR
      (
        "status" = 'REVOKED'
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NOT NULL
        AND "expiredAt" IS NULL
        AND "revocationReason" IS NOT NULL
        AND length(trim("revocationReason")) > 0
      )
      OR
      (
        "status" = 'EXPIRED'
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
        AND "expiredAt" IS NOT NULL
        AND "revocationReason" IS NULL
      )
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "ActivationCredential_verifier_key" ON "ActivationCredential"("verifier");

-- CreateIndex
CREATE INDEX "ActivationCredential_tournamentIdentityId_idx" ON "ActivationCredential"("tournamentIdentityId");

-- CreateIndex
CREATE UNIQUE INDEX "ActivationCredential_one_active_per_identity_key" ON "ActivationCredential"("tournamentIdentityId") WHERE "status" = 'ACTIVE';
