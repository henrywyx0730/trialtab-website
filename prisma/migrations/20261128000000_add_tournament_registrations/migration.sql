-- Native tournament registration form and participant submissions.
-- Additive only: no existing table or row changes.
CREATE TABLE "RegistrationForm" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tournamentId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "minTeamSize" INTEGER NOT NULL DEFAULT 4,
    "maxTeamSize" INTEGER NOT NULL DEFAULT 8,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RegistrationForm_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RegistrationForm_status_check" CHECK ("status" IN ('OPEN', 'CLOSED', 'LOCKED')),
    CONSTRAINT "RegistrationForm_teamSize_check" CHECK (
        "minTeamSize" >= 1 AND "maxTeamSize" >= "minTeamSize" AND "maxTeamSize" <= 20
    )
);

CREATE UNIQUE INDEX "RegistrationForm_tournamentId_key" ON "RegistrationForm"("tournamentId");
CREATE UNIQUE INDEX "RegistrationForm_slug_key" ON "RegistrationForm"("slug");

CREATE TABLE "RegistrationSubmission" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "registrationFormId" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "displayEmail" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "chineseName" TEXT NOT NULL,
    "englishName" TEXT NOT NULL,
    "preferredRole" TEXT,
    "school" TEXT,
    "wechatId" TEXT,
    "registrationType" TEXT NOT NULL,
    "teamJoinCode" TEXT,
    "teamName" TEXT,
    "englishScoreType" TEXT,
    "englishScoreRaw" TEXT,
    "englishScoreNormalized" INTEGER,
    "englishScoreOverride" INTEGER,
    "assignedTeamId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "RegistrationSubmission_registrationFormId_fkey" FOREIGN KEY ("registrationFormId") REFERENCES "RegistrationForm" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RegistrationSubmission_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RegistrationSubmission_registrationType_check" CHECK ("registrationType" IN ('FULL_TEAM', 'FREE_AGENT')),
    CONSTRAINT "RegistrationSubmission_teamJoinCode_check" CHECK (
        ("registrationType" = 'FULL_TEAM' AND "teamJoinCode" IS NOT NULL AND length("teamJoinCode") BETWEEN 4 AND 16)
        OR ("registrationType" = 'FREE_AGENT' AND "teamJoinCode" IS NULL)
    ),
    CONSTRAINT "RegistrationSubmission_scores_range_check" CHECK (
        ("englishScoreNormalized" IS NULL OR ("englishScoreNormalized" BETWEEN 0 AND 100))
        AND ("englishScoreOverride" IS NULL OR ("englishScoreOverride" BETWEEN 0 AND 100))
    )
);

CREATE UNIQUE INDEX "RegistrationSubmission_tournamentId_normalizedEmail_key" ON "RegistrationSubmission"("tournamentId", "normalizedEmail");
CREATE INDEX "RegistrationSubmission_tournament_type_idx" ON "RegistrationSubmission"("tournamentId", "registrationType", "createdAt");
CREATE INDEX "RegistrationSubmission_tournament_teamCode_idx" ON "RegistrationSubmission"("tournamentId", "teamJoinCode");
