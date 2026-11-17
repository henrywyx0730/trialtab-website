-- Judge deletion retains audit history. Deleting a never-claimed Judge roster
-- entry detaches (retires) its TournamentIdentity instead of removing it, so
-- the identity's activation credentials, invitation delivery attempts, and
-- provider events stay intact. A retired identity keeps the deleted Judge's
-- name, has no Judge target, and can never be claimed.
--
-- SQLite cannot alter CHECK constraints in place. Rebuild only the identity
-- table, preserving every row, foreign key, and unique index.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_TournamentIdentity" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tournamentId" TEXT NOT NULL,
    "type" TEXT NOT NULL CHECK ("type" IN ('PARTICIPANT', 'JUDGE')),
    "claimedByUserId" TEXT,
    "judgeId" TEXT,
    "teamMemberId" TEXT,
    "contactEmail" TEXT,
    "claimedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "retiredAt" DATETIME,
    "retiredJudgeName" TEXT,
    CONSTRAINT "TournamentIdentity_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_claimedByUserId_fkey" FOREIGN KEY ("claimedByUserId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "Judge" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_teamMemberId_fkey" FOREIGN KEY ("teamMemberId") REFERENCES "TeamMember" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_type_target_check" CHECK (
      (
        "type" = 'PARTICIPANT'
        AND "teamMemberId" IS NOT NULL
        AND "judgeId" IS NULL
        AND "retiredAt" IS NULL
        AND "retiredJudgeName" IS NULL
      )
      OR
      (
        "type" = 'JUDGE'
        AND "judgeId" IS NOT NULL
        AND "teamMemberId" IS NULL
        AND "retiredAt" IS NULL
        AND "retiredJudgeName" IS NULL
      )
      OR
      (
        "type" = 'JUDGE'
        AND "judgeId" IS NULL
        AND "teamMemberId" IS NULL
        AND "claimedByUserId" IS NULL
        AND "claimedAt" IS NULL
        AND "retiredAt" IS NOT NULL
        AND "retiredJudgeName" IS NOT NULL
        AND length(trim("retiredJudgeName")) > 0
      )
    )
);

INSERT INTO "new_TournamentIdentity" (
    "id", "tournamentId", "type", "claimedByUserId", "judgeId",
    "teamMemberId", "contactEmail", "claimedAt", "createdAt", "updatedAt"
)
SELECT
    "id", "tournamentId", "type", "claimedByUserId", "judgeId",
    "teamMemberId", "contactEmail", "claimedAt", "createdAt", "updatedAt"
FROM "TournamentIdentity";

DROP TABLE "TournamentIdentity";
ALTER TABLE "new_TournamentIdentity" RENAME TO "TournamentIdentity";

CREATE UNIQUE INDEX "TournamentIdentity_judgeId_key" ON "TournamentIdentity"("judgeId");

CREATE UNIQUE INDEX "TournamentIdentity_teamMemberId_key" ON "TournamentIdentity"("teamMemberId");

CREATE UNIQUE INDEX "TournamentIdentity_claimedByUserId_tournamentId_type_key" ON "TournamentIdentity"("claimedByUserId", "tournamentId", "type");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
