-- Optional password credential for an existing User. Additive only: no existing row changes,
-- and accounts without a password keep signing in with email codes.
CREATE TABLE "UserPassword" (
    "userId" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserPassword_pkey" PRIMARY KEY ("userId"),
    -- Only Argon2id PHC strings are stored; a plaintext value can never be written.
    CONSTRAINT "UserPassword_passwordHash_format_check" CHECK (
        char_length("passwordHash") BETWEEN 11 AND 512
        AND left("passwordHash", 10) = '$argon2id$'
    )
);

ALTER TABLE "UserPassword"
ADD CONSTRAINT "UserPassword_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
