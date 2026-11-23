-- Optional password credential for an existing User. Additive only: no existing row changes,
-- and accounts without a password keep signing in with email codes.
CREATE TABLE "UserPassword" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "passwordHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UserPassword_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    -- Only Argon2id PHC strings are stored; a plaintext value can never be written.
    CONSTRAINT "UserPassword_passwordHash_format_check" CHECK (
        length("passwordHash") BETWEEN 11 AND 512
        AND substr("passwordHash", 1, 10) = '$argon2id$'
    )
);
