-- CreateTable
CREATE TABLE "InvitationDeliveryProviderEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "providerName" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "providerEventType" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "invitationDeliveryAttemptId" TEXT,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" DATETIME NOT NULL,
    "processingOutcome" TEXT NOT NULL,
    CONSTRAINT "InvitationDeliveryProviderEvent_invitationDeliveryAttemptId_fkey" FOREIGN KEY ("invitationDeliveryAttemptId") REFERENCES "InvitationDeliveryAttempt" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "InvitationDeliveryProviderEvent_providerName_check" CHECK (length(trim("providerName")) > 0),
    CONSTRAINT "InvitationDeliveryProviderEvent_providerEventId_check" CHECK (length(trim("providerEventId")) > 0),
    CONSTRAINT "InvitationDeliveryProviderEvent_providerEventType_check" CHECK (length(trim("providerEventType")) > 0),
    CONSTRAINT "InvitationDeliveryProviderEvent_processingOutcome_check" CHECK ("processingOutcome" IN ('APPLIED', 'IGNORED', 'UNMATCHED', 'CONFLICT'))
);

-- CreateIndex
CREATE UNIQUE INDEX "InvitationDeliveryProviderEvent_providerName_providerEventId_key" ON "InvitationDeliveryProviderEvent"("providerName", "providerEventId");

-- CreateIndex
CREATE INDEX "InvitationDeliveryProviderEvent_attempt_history_idx" ON "InvitationDeliveryProviderEvent"("invitationDeliveryAttemptId", "receivedAt", "id");
