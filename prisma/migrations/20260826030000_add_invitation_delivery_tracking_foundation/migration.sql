-- CreateTable
CREATE TABLE "InvitationDeliveryAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "activationCredentialId" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "acceptedAt" DATETIME,
    "deliveredAt" DATETIME,
    "failedAt" DATETIME,
    "providerName" TEXT,
    "providerMessageId" TEXT,
    "failureCode" TEXT,
    "failureMessage" TEXT,
    CONSTRAINT "InvitationDeliveryAttempt_activationCredentialId_fkey" FOREIGN KEY ("activationCredentialId") REFERENCES "ActivationCredential" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "InvitationDeliveryAttempt_recipientEmail_check" CHECK (length(trim("recipientEmail")) > 0),
    CONSTRAINT "InvitationDeliveryAttempt_status_check" CHECK ("status" IN ('PENDING', 'ACCEPTED', 'DELIVERED', 'FAILED')),
    CONSTRAINT "InvitationDeliveryAttempt_lifecycle_check" CHECK (
      (
        "status" = 'PENDING'
        AND "acceptedAt" IS NULL
        AND "deliveredAt" IS NULL
        AND "failedAt" IS NULL
      )
      OR
      (
        "status" = 'ACCEPTED'
        AND "acceptedAt" IS NOT NULL
        AND "deliveredAt" IS NULL
        AND "failedAt" IS NULL
      )
      OR
      (
        "status" = 'DELIVERED'
        AND "acceptedAt" IS NOT NULL
        AND "deliveredAt" IS NOT NULL
        AND "failedAt" IS NULL
      )
      OR
      (
        "status" = 'FAILED'
        AND "deliveredAt" IS NULL
        AND "failedAt" IS NOT NULL
      )
    )
);

-- CreateIndex
CREATE INDEX "InvitationDeliveryAttempt_credential_history_idx" ON "InvitationDeliveryAttempt"("activationCredentialId", "createdAt", "id");
