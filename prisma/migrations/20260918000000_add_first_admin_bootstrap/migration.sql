-- Rebuild AuthenticationChallenge so its closed purpose constraint admits the
-- dedicated first-admin flow without weakening any existing lifecycle rule.
CREATE TABLE "new_AuthenticationChallenge" (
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
      OR
      "purpose" = 'ADMIN_BOOTSTRAP'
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

INSERT INTO "new_AuthenticationChallenge" (
    "id", "selector", "purpose", "normalizedEmail", "userId", "verifier",
    "verifierKeyVersion", "failedAttempts", "status", "createdAt", "updatedAt",
    "expiresAt", "consumedAt", "invalidatedAt", "invalidationReason"
)
SELECT
    "id", "selector", "purpose", "normalizedEmail", "userId", "verifier",
    "verifierKeyVersion", "failedAttempts", "status", "createdAt", "updatedAt",
    "expiresAt", "consumedAt", "invalidatedAt", "invalidationReason"
FROM "AuthenticationChallenge";

DROP TABLE "AuthenticationChallenge";
ALTER TABLE "new_AuthenticationChallenge" RENAME TO "AuthenticationChallenge";

CREATE UNIQUE INDEX "AuthenticationChallenge_selector_key" ON "AuthenticationChallenge"("selector");
CREATE INDEX "AuthenticationChallenge_userId_idx" ON "AuthenticationChallenge"("userId");
CREATE INDEX "AuthenticationChallenge_email_history_idx" ON "AuthenticationChallenge"("normalizedEmail", "createdAt", "id");
CREATE UNIQUE INDEX "AuthenticationChallenge_one_active_per_email_key"
ON "AuthenticationChallenge"("normalizedEmail") WHERE "status" = 'ACTIVE';

CREATE TABLE "AdminBootstrapGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tournamentId" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "selectorVerifier" BLOB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "resultingUserId" TEXT,
    CONSTRAINT "AdminBootstrapGrant_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AdminBootstrapGrant_resultingUserId_fkey" FOREIGN KEY ("resultingUserId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AdminBootstrapGrant_normalizedEmail_check" CHECK (
      length(trim("normalizedEmail", char(9) || ' ')) > 0
      AND "normalizedEmail" = trim("normalizedEmail", char(9) || ' ')
      AND "normalizedEmail" = lower("normalizedEmail")
    ),
    CONSTRAINT "AdminBootstrapGrant_selectorVerifier_check" CHECK (
      typeof("selectorVerifier") = 'blob' AND length("selectorVerifier") = 32
    ),
    CONSTRAINT "AdminBootstrapGrant_expiry_check" CHECK ("expiresAt" > "createdAt"),
    CONSTRAINT "AdminBootstrapGrant_lifecycle_check" CHECK (
      (
        "status" = 'ACTIVE'
        AND "consumedAt" IS NULL
        AND "resultingUserId" IS NULL
      )
      OR
      (
        "status" = 'CONSUMED'
        AND "consumedAt" IS NOT NULL
        AND "consumedAt" >= "createdAt"
        AND "consumedAt" < "expiresAt"
        AND "resultingUserId" IS NOT NULL
      )
      OR
      (
        "status" = 'EXPIRED'
        AND "consumedAt" IS NULL
        AND "resultingUserId" IS NULL
      )
    )
);

CREATE UNIQUE INDEX "AdminBootstrapGrant_selectorVerifier_key" ON "AdminBootstrapGrant"("selectorVerifier");
CREATE INDEX "AdminBootstrapGrant_tournament_history_idx" ON "AdminBootstrapGrant"("tournamentId", "createdAt", "id");
CREATE INDEX "AdminBootstrapGrant_resultingUserId_idx" ON "AdminBootstrapGrant"("resultingUserId");
CREATE UNIQUE INDEX "AdminBootstrapGrant_one_active_per_tournament_key"
ON "AdminBootstrapGrant"("tournamentId") WHERE "status" = 'ACTIVE';
