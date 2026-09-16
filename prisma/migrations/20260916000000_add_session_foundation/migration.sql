CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "tokenVerifier" BLOB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL,
    "idleExpiresAt" DATETIME NOT NULL,
    "absoluteExpiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "revokeReason" TEXT,
    CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Session_verifier_check" CHECK (typeof("tokenVerifier") = 'blob' AND length("tokenVerifier") = 32),
    CONSTRAINT "Session_time_check" CHECK (
        "lastSeenAt" >= "createdAt" AND
        "idleExpiresAt" > "lastSeenAt" AND
        "absoluteExpiresAt" > "createdAt" AND
        "idleExpiresAt" <= "absoluteExpiresAt"
    ),
    CONSTRAINT "Session_revocation_check" CHECK (
        ("revokedAt" IS NULL AND "revokeReason" IS NULL) OR
        ("revokedAt" IS NOT NULL AND "revokedAt" >= "createdAt" AND
         "revokeReason" IS NOT NULL AND "revokeReason" IN ('LOGOUT', 'LOGOUT_ALL', 'ACCOUNT_DISABLED', 'SECURITY_ROTATION'))
    )
);

CREATE UNIQUE INDEX "Session_tokenVerifier_key" ON "Session"("tokenVerifier");
CREATE INDEX "Session_userId_idx" ON "Session"("userId");
