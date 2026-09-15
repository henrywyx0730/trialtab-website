-- CreateTable
CREATE TABLE "AuthenticationChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "selector" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "userId" TEXT,
    "verifier" BLOB NOT NULL,
    "verifierKeyVersion" TEXT NOT NULL,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "invalidatedAt" DATETIME,
    "invalidationReason" TEXT,
    CONSTRAINT "AuthenticationChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AuthenticationChallenge_selector_check" CHECK (
      length("selector") = 22
      AND "selector" NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    CONSTRAINT "AuthenticationChallenge_normalizedEmail_check" CHECK (
      length(trim("normalizedEmail", char(9) || ' ')) > 0
      AND "normalizedEmail" = trim("normalizedEmail", char(9) || ' ')
      AND "normalizedEmail" = lower("normalizedEmail")
    ),
    CONSTRAINT "AuthenticationChallenge_verifier_check" CHECK (length("verifier") = 32),
    CONSTRAINT "AuthenticationChallenge_verifierKeyVersion_check" CHECK (
      length(trim("verifierKeyVersion", char(9) || ' ')) > 0
    ),
    CONSTRAINT "AuthenticationChallenge_failedAttempts_check" CHECK (
      "failedAttempts" >= 0 AND "failedAttempts" <= 5
    ),
    CONSTRAINT "AuthenticationChallenge_expiry_check" CHECK ("expiresAt" > "createdAt"),
    CONSTRAINT "AuthenticationChallenge_purpose_user_check" CHECK (
      ("purpose" = 'SIGN_IN' AND "userId" IS NOT NULL)
      OR
      ("purpose" = 'ACCOUNT_ESTABLISHMENT' AND "userId" IS NULL)
    ),
    CONSTRAINT "AuthenticationChallenge_lifecycle_check" CHECK (
      (
        "status" = 'ACTIVE'
        AND "failedAttempts" < 5
        AND "consumedAt" IS NULL
        AND "invalidatedAt" IS NULL
        AND "invalidationReason" IS NULL
      )
      OR
      (
        "status" = 'CONSUMED'
        AND "failedAttempts" < 5
        AND "consumedAt" IS NOT NULL
        AND "consumedAt" >= "createdAt"
        AND "consumedAt" < "expiresAt"
        AND "invalidatedAt" IS NULL
        AND "invalidationReason" IS NULL
      )
      OR
      (
        "status" = 'INVALIDATED'
        AND "consumedAt" IS NULL
        AND "invalidatedAt" IS NOT NULL
        AND "invalidatedAt" >= "createdAt"
        AND "invalidationReason" IS NOT NULL
        AND (
          ("invalidationReason" = 'REPLACED' AND "failedAttempts" < 5)
          OR
          ("invalidationReason" = 'MAX_ATTEMPTS' AND "failedAttempts" = 5)
        )
      )
      OR
      (
        "status" = 'EXPIRED'
        AND "failedAttempts" < 5
        AND "consumedAt" IS NULL
        AND "invalidatedAt" IS NULL
        AND "invalidationReason" IS NULL
      )
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "AuthenticationChallenge_selector_key" ON "AuthenticationChallenge"("selector");

-- CreateIndex
CREATE INDEX "AuthenticationChallenge_userId_idx" ON "AuthenticationChallenge"("userId");

-- CreateIndex
CREATE INDEX "AuthenticationChallenge_email_history_idx" ON "AuthenticationChallenge"("normalizedEmail", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuthenticationChallenge_one_active_per_email_key"
ON "AuthenticationChallenge"("normalizedEmail") WHERE "status" = 'ACTIVE';
