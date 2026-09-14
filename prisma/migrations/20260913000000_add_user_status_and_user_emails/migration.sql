-- AlterTable
ALTER TABLE "User" ADD COLUMN "disabledAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ACTIVE'
    CONSTRAINT "User_status_disabledAt_check" CHECK (
      ("status" = 'ACTIVE' AND "disabledAt" IS NULL)
      OR
      ("status" = 'DISABLED' AND "disabledAt" IS NOT NULL)
    );

-- CreateTable
CREATE TABLE "UserEmail" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "displayEmail" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "verifiedAt" DATETIME NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UserEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "UserEmail_displayEmail_check" CHECK (
      length(trim("displayEmail", char(9) || ' ')) > 0
    ),
    CONSTRAINT "UserEmail_normalizedEmail_check" CHECK (
      length(trim("normalizedEmail", char(9) || ' ')) > 0
      AND "normalizedEmail" = lower("normalizedEmail")
    ),
    CONSTRAINT "UserEmail_isPrimary_check" CHECK ("isPrimary" IN (0, 1))
);

-- CreateIndex
CREATE UNIQUE INDEX "UserEmail_normalizedEmail_key" ON "UserEmail"("normalizedEmail");

-- CreateIndex
CREATE INDEX "UserEmail_userId_idx" ON "UserEmail"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UserEmail_one_primary_per_user_key" ON "UserEmail"("userId") WHERE "isPrimary" = 1;
