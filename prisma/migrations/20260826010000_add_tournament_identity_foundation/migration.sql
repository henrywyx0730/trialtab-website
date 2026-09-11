-- CreateTable
CREATE TABLE "TournamentIdentity" (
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
    CONSTRAINT "TournamentIdentity_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_claimedByUserId_fkey" FOREIGN KEY ("claimedByUserId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "Judge" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_teamMemberId_fkey" FOREIGN KEY ("teamMemberId") REFERENCES "TeamMember" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TournamentIdentity_type_target_check" CHECK (
      ("type" = 'PARTICIPANT' AND "teamMemberId" IS NOT NULL AND "judgeId" IS NULL)
      OR
      ("type" = 'JUDGE' AND "judgeId" IS NOT NULL AND "teamMemberId" IS NULL)
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "TournamentIdentity_judgeId_key" ON "TournamentIdentity"("judgeId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentIdentity_teamMemberId_key" ON "TournamentIdentity"("teamMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentIdentity_claimedByUserId_tournamentId_type_key" ON "TournamentIdentity"("claimedByUserId", "tournamentId", "type");
