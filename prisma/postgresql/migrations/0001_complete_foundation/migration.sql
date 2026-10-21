-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "RankingFormulaVersion" AS ENUM ('legacy_v1', 'opponent_adjusted_v2');

-- CreateEnum
CREATE TYPE "TournamentMembershipRole" AS ENUM ('ADMIN', 'JUDGE', 'PARTICIPANT');

-- CreateEnum
CREATE TYPE "TournamentIdentityType" AS ENUM ('PARTICIPANT', 'JUDGE');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "SessionRevokeReason" AS ENUM ('LOGOUT', 'LOGOUT_ALL', 'ACCOUNT_DISABLED', 'SECURITY_ROTATION');

-- CreateEnum
CREATE TYPE "AuthenticationChallengePurpose" AS ENUM ('SIGN_IN', 'ACCOUNT_ESTABLISHMENT', 'ADMIN_BOOTSTRAP');

-- CreateEnum
CREATE TYPE "AuthenticationChallengeStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'INVALIDATED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AuthenticationChallengeInvalidationReason" AS ENUM ('REPLACED', 'MAX_ATTEMPTS');

-- CreateEnum
CREATE TYPE "AdminBootstrapGrantStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ActivationCredentialStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "InvitationDeliveryStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DELIVERED', 'FAILED');

-- CreateEnum
CREATE TYPE "InvitationDeliveryProviderEventOutcome" AS ENUM ('APPLIED', 'IGNORED', 'UNMATCHED', 'CONFLICT');

-- CreateEnum
CREATE TYPE "JudgeAssignmentPosition" AS ENUM ('PRESIDING', 'SCORING');

-- CreateEnum
CREATE TYPE "BallotProvenance" AS ENUM ('HISTORICAL_UNATTRIBUTED', 'ADMIN_PAPER', 'JUDGE_ONLINE');

-- CreateEnum
CREATE TYPE "BallotLifecycleStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'REOPENED');

-- CreateEnum
CREATE TYPE "BallotRevisionActorRole" AS ENUM ('ADMIN', 'JUDGE');

-- CreateEnum
CREATE TYPE "BallotRevisionAction" AS ENUM ('DRAFT_SAVED', 'SUBMITTED', 'REOPENED', 'REOPENED_SAVED', 'CORRECTED');

-- CreateTable
CREATE TABLE "Tournament" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rounds" INTEGER NOT NULL,
    "format" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rankingFormulaVersion" "RankingFormulaVersion" NOT NULL DEFAULT 'opponent_adjusted_v2',

    CONSTRAINT "Tournament_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenVerifier" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "idleExpiresAt" TIMESTAMP(3) NOT NULL,
    "absoluteExpiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokeReason" "SessionRevokeReason",

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserEmail" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "displayEmail" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthenticationChallenge" (
    "id" TEXT NOT NULL,
    "selector" TEXT NOT NULL,
    "purpose" "AuthenticationChallengePurpose" NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "userId" TEXT,
    "verifier" BYTEA NOT NULL,
    "verifierKeyVersion" TEXT NOT NULL,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "status" "AuthenticationChallengeStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "invalidatedAt" TIMESTAMP(3),
    "invalidationReason" "AuthenticationChallengeInvalidationReason",

    CONSTRAINT "AuthenticationChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminBootstrapGrant" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "selectorVerifier" BYTEA NOT NULL,
    "status" "AdminBootstrapGrantStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "resultingUserId" TEXT,

    CONSTRAINT "AdminBootstrapGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentMembership" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "role" "TournamentMembershipRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentIdentity" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "type" "TournamentIdentityType" NOT NULL,
    "claimedByUserId" TEXT,
    "judgeId" TEXT,
    "teamMemberId" TEXT,
    "contactEmail" TEXT,
    "claimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivationCredential" (
    "id" TEXT NOT NULL,
    "tournamentIdentityId" TEXT NOT NULL,
    "tokenFormatVersion" TEXT NOT NULL DEFAULT 'N1',
    "verifier" BYTEA NOT NULL,
    "encryptedCiphertext" BYTEA,
    "encryptionIv" BYTEA,
    "authenticationTag" BYTEA,
    "encryptionKeyVersion" TEXT NOT NULL,
    "status" "ActivationCredentialStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "expiredAt" TIMESTAMP(3),
    "revocationReason" TEXT,

    CONSTRAINT "ActivationCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvitationDeliveryAttempt" (
    "id" TEXT NOT NULL,
    "activationCredentialId" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "status" "InvitationDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "providerName" TEXT,
    "providerMessageId" TEXT,
    "failureCode" TEXT,
    "failureMessage" TEXT,

    CONSTRAINT "InvitationDeliveryAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvitationDeliveryProviderEvent" (
    "id" TEXT NOT NULL,
    "providerName" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "providerEventType" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "invitationDeliveryAttemptId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3) NOT NULL,
    "processingOutcome" "InvitationDeliveryProviderEventOutcome" NOT NULL,

    CONSTRAINT "InvitationDeliveryProviderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "teamNumber" TEXT NOT NULL,
    "name" TEXT,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pairing" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "roundNumber" INTEGER NOT NULL,
    "prosecutionId" TEXT NOT NULL,
    "defenseId" TEXT NOT NULL,
    "room" TEXT,
    "prosecutionAllLossPenalty" BOOLEAN NOT NULL DEFAULT false,
    "defenseAllLossPenalty" BOOLEAN NOT NULL DEFAULT false,
    "isChampionship" BOOLEAN NOT NULL DEFAULT false,
    "presidingJudgeName" TEXT,
    "scoringJudgeNames" TEXT,

    CONSTRAINT "Pairing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ballot" (
    "id" TEXT NOT NULL,
    "pairingId" TEXT NOT NULL,
    "judgeAssignmentId" TEXT,
    "judgeName" TEXT NOT NULL,
    "prosecutionTotal" INTEGER,
    "defenseTotal" INTEGER,
    "winnerTeamId" TEXT,
    "margin" INTEGER,
    "generalComments" TEXT,
    "provenance" "BallotProvenance" NOT NULL DEFAULT 'ADMIN_PAPER',
    "lifecycleStatus" "BallotLifecycleStatus" NOT NULL DEFAULT 'DRAFT',
    "submitted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Ballot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BallotRevision" (
    "id" TEXT NOT NULL,
    "ballotId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorRole" "BallotRevisionActorRole" NOT NULL,
    "action" "BallotRevisionAction" NOT NULL,
    "lifecycleStatus" "BallotLifecycleStatus" NOT NULL,
    "reason" TEXT,
    "snapshotVersion" INTEGER NOT NULL DEFAULT 1,
    "snapshotJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BallotRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Score" (
    "id" TEXT NOT NULL,
    "ballotId" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "slot" INTEGER,
    "value" INTEGER NOT NULL,
    "comment" TEXT,

    CONSTRAINT "Score_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Judge" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "accessCode" TEXT NOT NULL,
    "experience" TEXT,
    "preferences" TEXT,
    "notes" TEXT,
    "canJudgeFinal" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Judge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JudgeConflict" (
    "id" TEXT NOT NULL,
    "judgeId" TEXT NOT NULL,
    "teamId" TEXT,
    "note" TEXT,

    CONSTRAINT "JudgeConflict_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamMember" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "preferredRole" TEXT,
    "sidePreference" TEXT,
    "characterName" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoundRoleAssignment" (
    "id" TEXT NOT NULL,
    "pairingId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "witnessSlot" INTEGER,

    CONSTRAINT "RoundRoleAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JudgeAssignment" (
    "id" TEXT NOT NULL,
    "pairingId" TEXT NOT NULL,
    "judgeId" TEXT NOT NULL,
    "position" "JudgeAssignmentPosition",
    "status" TEXT NOT NULL DEFAULT 'assigned',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JudgeAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AwardNomination" (
    "id" TEXT NOT NULL,
    "ballotId" TEXT NOT NULL,
    "teamId" TEXT,
    "studentName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,

    CONSTRAINT "AwardNomination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserAccount" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "accessCode" TEXT NOT NULL,
    "teamId" TEXT,
    "judgeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenVerifier_key" ON "Session"("tokenVerifier");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UserEmail_normalizedEmail_key" ON "UserEmail"("normalizedEmail");

-- CreateIndex
CREATE INDEX "UserEmail_userId_idx" ON "UserEmail"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthenticationChallenge_selector_key" ON "AuthenticationChallenge"("selector");

-- CreateIndex
CREATE INDEX "AuthenticationChallenge_userId_idx" ON "AuthenticationChallenge"("userId");

-- CreateIndex
CREATE INDEX "AuthenticationChallenge_email_history_idx" ON "AuthenticationChallenge"("normalizedEmail", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AdminBootstrapGrant_selectorVerifier_key" ON "AdminBootstrapGrant"("selectorVerifier");

-- CreateIndex
CREATE INDEX "AdminBootstrapGrant_tournament_history_idx" ON "AdminBootstrapGrant"("tournamentId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "AdminBootstrapGrant_resultingUserId_idx" ON "AdminBootstrapGrant"("resultingUserId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentMembership_userId_tournamentId_key" ON "TournamentMembership"("userId", "tournamentId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentIdentity_judgeId_key" ON "TournamentIdentity"("judgeId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentIdentity_teamMemberId_key" ON "TournamentIdentity"("teamMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentIdentity_claimedByUserId_tournamentId_type_key" ON "TournamentIdentity"("claimedByUserId", "tournamentId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "ActivationCredential_verifier_key" ON "ActivationCredential"("verifier");

-- CreateIndex
CREATE INDEX "ActivationCredential_tournamentIdentityId_idx" ON "ActivationCredential"("tournamentIdentityId");

-- CreateIndex
CREATE INDEX "InvitationDeliveryAttempt_credential_history_idx" ON "InvitationDeliveryAttempt"("activationCredentialId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "InvitationDeliveryProviderEvent_attempt_history_idx" ON "InvitationDeliveryProviderEvent"("invitationDeliveryAttemptId", "receivedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InvitationDeliveryProviderEvent_providerName_providerEventI_key" ON "InvitationDeliveryProviderEvent"("providerName", "providerEventId");

-- CreateIndex
CREATE UNIQUE INDEX "Ballot_judgeAssignmentId_pairingId_key" ON "Ballot"("judgeAssignmentId", "pairingId");

-- CreateIndex
CREATE INDEX "BallotRevision_actorUserId_createdAt_id_idx" ON "BallotRevision"("actorUserId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BallotRevision_ballotId_revisionNumber_key" ON "BallotRevision"("ballotId", "revisionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "JudgeAssignment_judgeId_pairingId_key" ON "JudgeAssignment"("judgeId", "pairingId");

-- CreateIndex
CREATE UNIQUE INDEX "JudgeAssignment_id_pairingId_key" ON "JudgeAssignment"("id", "pairingId");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserEmail" ADD CONSTRAINT "UserEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthenticationChallenge" ADD CONSTRAINT "AuthenticationChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminBootstrapGrant" ADD CONSTRAINT "AdminBootstrapGrant_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminBootstrapGrant" ADD CONSTRAINT "AdminBootstrapGrant_resultingUserId_fkey" FOREIGN KEY ("resultingUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMembership" ADD CONSTRAINT "TournamentMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMembership" ADD CONSTRAINT "TournamentMembership_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentIdentity" ADD CONSTRAINT "TournamentIdentity_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentIdentity" ADD CONSTRAINT "TournamentIdentity_claimedByUserId_fkey" FOREIGN KEY ("claimedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentIdentity" ADD CONSTRAINT "TournamentIdentity_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "Judge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentIdentity" ADD CONSTRAINT "TournamentIdentity_teamMemberId_fkey" FOREIGN KEY ("teamMemberId") REFERENCES "TeamMember"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivationCredential" ADD CONSTRAINT "ActivationCredential_tournamentIdentityId_fkey" FOREIGN KEY ("tournamentIdentityId") REFERENCES "TournamentIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvitationDeliveryAttempt" ADD CONSTRAINT "InvitationDeliveryAttempt_activationCredentialId_fkey" FOREIGN KEY ("activationCredentialId") REFERENCES "ActivationCredential"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvitationDeliveryProviderEvent" ADD CONSTRAINT "InvitationDeliveryProviderEvent_invitationDeliveryAttemptI_fkey" FOREIGN KEY ("invitationDeliveryAttemptId") REFERENCES "InvitationDeliveryAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pairing" ADD CONSTRAINT "Pairing_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ballot" ADD CONSTRAINT "Ballot_pairingId_fkey" FOREIGN KEY ("pairingId") REFERENCES "Pairing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ballot" ADD CONSTRAINT "Ballot_judgeAssignmentId_pairingId_fkey" FOREIGN KEY ("judgeAssignmentId", "pairingId") REFERENCES "JudgeAssignment"("id", "pairingId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BallotRevision" ADD CONSTRAINT "BallotRevision_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BallotRevision" ADD CONSTRAINT "BallotRevision_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Score" ADD CONSTRAINT "Score_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Judge" ADD CONSTRAINT "Judge_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JudgeConflict" ADD CONSTRAINT "JudgeConflict_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "Judge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoundRoleAssignment" ADD CONSTRAINT "RoundRoleAssignment_pairingId_fkey" FOREIGN KEY ("pairingId") REFERENCES "Pairing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoundRoleAssignment" ADD CONSTRAINT "RoundRoleAssignment_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "TeamMember"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JudgeAssignment" ADD CONSTRAINT "JudgeAssignment_pairingId_fkey" FOREIGN KEY ("pairingId") REFERENCES "Pairing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JudgeAssignment" ADD CONSTRAINT "JudgeAssignment_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "Judge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AwardNomination" ADD CONSTRAINT "AwardNomination_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAccount" ADD CONSTRAINT "UserAccount_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Custom integrity constraints translated from the authoritative SQLite
-- history. Complex predicates use IS TRUE so PostgreSQL UNKNOWN cannot pass.
ALTER TABLE "User"
ADD CONSTRAINT "User_status_disabledAt_check" CHECK ((
    ("status" = 'ACTIVE' AND "disabledAt" IS NULL)
    OR ("status" = 'DISABLED' AND "disabledAt" IS NOT NULL)
) IS TRUE);

ALTER TABLE "UserEmail"
ADD CONSTRAINT "UserEmail_displayEmail_check" CHECK ((
    length(btrim("displayEmail", E' \t')) > 0
) IS TRUE),
ADD CONSTRAINT "UserEmail_normalizedEmail_check" CHECK ((
    length(btrim("normalizedEmail", E' \t')) > 0
    AND "normalizedEmail" = btrim("normalizedEmail", E' \t')
    AND "normalizedEmail" = lower("normalizedEmail")
) IS TRUE);

ALTER TABLE "Session"
ADD CONSTRAINT "Session_verifier_check" CHECK ((
    octet_length("tokenVerifier") = 32
) IS TRUE),
ADD CONSTRAINT "Session_time_check" CHECK ((
    "lastSeenAt" >= "createdAt"
    AND "idleExpiresAt" > "lastSeenAt"
    AND "absoluteExpiresAt" > "createdAt"
    AND "idleExpiresAt" <= "absoluteExpiresAt"
) IS TRUE),
ADD CONSTRAINT "Session_revocation_check" CHECK ((
    ("revokedAt" IS NULL AND "revokeReason" IS NULL)
    OR (
        "revokedAt" IS NOT NULL
        AND "revokedAt" >= "createdAt"
        AND "revokeReason" IS NOT NULL
    )
) IS TRUE);

ALTER TABLE "AuthenticationChallenge"
ADD CONSTRAINT "AuthenticationChallenge_selector_check" CHECK ((
    "selector" ~ '^[A-Za-z0-9_-]{22}$'
) IS TRUE),
ADD CONSTRAINT "AuthenticationChallenge_normalizedEmail_check" CHECK ((
    length(btrim("normalizedEmail", E' \t')) > 0
    AND "normalizedEmail" = btrim("normalizedEmail", E' \t')
    AND "normalizedEmail" = lower("normalizedEmail")
) IS TRUE),
ADD CONSTRAINT "AuthenticationChallenge_verifier_check" CHECK ((
    octet_length("verifier") = 32
) IS TRUE),
ADD CONSTRAINT "AuthenticationChallenge_verifierKeyVersion_check" CHECK ((
    length(btrim("verifierKeyVersion", E' \t')) > 0
) IS TRUE),
ADD CONSTRAINT "AuthenticationChallenge_failedAttempts_check" CHECK ((
    "failedAttempts" >= 0 AND "failedAttempts" <= 5
) IS TRUE),
ADD CONSTRAINT "AuthenticationChallenge_expiry_check" CHECK ((
    "expiresAt" > "createdAt"
) IS TRUE),
ADD CONSTRAINT "AuthenticationChallenge_purpose_user_check" CHECK ((
    ("purpose" = 'SIGN_IN' AND "userId" IS NOT NULL)
    OR ("purpose" = 'ACCOUNT_ESTABLISHMENT' AND "userId" IS NULL)
    OR "purpose" = 'ADMIN_BOOTSTRAP'
) IS TRUE),
ADD CONSTRAINT "AuthenticationChallenge_lifecycle_check" CHECK ((
    (
        "status" = 'ACTIVE'
        AND "failedAttempts" < 5
        AND "consumedAt" IS NULL
        AND "invalidatedAt" IS NULL
        AND "invalidationReason" IS NULL
    )
    OR (
        "status" = 'CONSUMED'
        AND "failedAttempts" < 5
        AND "consumedAt" IS NOT NULL
        AND "consumedAt" >= "createdAt"
        AND "consumedAt" < "expiresAt"
        AND "invalidatedAt" IS NULL
        AND "invalidationReason" IS NULL
    )
    OR (
        "status" = 'INVALIDATED'
        AND "consumedAt" IS NULL
        AND "invalidatedAt" IS NOT NULL
        AND "invalidatedAt" >= "createdAt"
        AND "invalidationReason" IS NOT NULL
        AND (
            ("invalidationReason" = 'REPLACED' AND "failedAttempts" < 5)
            OR ("invalidationReason" = 'MAX_ATTEMPTS' AND "failedAttempts" = 5)
        )
    )
    OR (
        "status" = 'EXPIRED'
        AND "failedAttempts" < 5
        AND "consumedAt" IS NULL
        AND "invalidatedAt" IS NULL
        AND "invalidationReason" IS NULL
    )
) IS TRUE);

ALTER TABLE "AdminBootstrapGrant"
ADD CONSTRAINT "AdminBootstrapGrant_normalizedEmail_check" CHECK ((
    length(btrim("normalizedEmail", E' \t')) > 0
    AND "normalizedEmail" = btrim("normalizedEmail", E' \t')
    AND "normalizedEmail" = lower("normalizedEmail")
) IS TRUE),
ADD CONSTRAINT "AdminBootstrapGrant_selectorVerifier_check" CHECK ((
    octet_length("selectorVerifier") = 32
) IS TRUE),
ADD CONSTRAINT "AdminBootstrapGrant_expiry_check" CHECK ((
    "expiresAt" > "createdAt"
) IS TRUE),
ADD CONSTRAINT "AdminBootstrapGrant_lifecycle_check" CHECK ((
    (
        "status" = 'ACTIVE'
        AND "consumedAt" IS NULL
        AND "resultingUserId" IS NULL
    )
    OR (
        "status" = 'CONSUMED'
        AND "consumedAt" IS NOT NULL
        AND "consumedAt" >= "createdAt"
        AND "consumedAt" < "expiresAt"
        AND "resultingUserId" IS NOT NULL
    )
    OR (
        "status" = 'EXPIRED'
        AND "consumedAt" IS NULL
        AND "resultingUserId" IS NULL
    )
) IS TRUE);

ALTER TABLE "TournamentIdentity"
ADD CONSTRAINT "TournamentIdentity_type_target_check" CHECK ((
    ("type" = 'PARTICIPANT' AND "teamMemberId" IS NOT NULL AND "judgeId" IS NULL)
    OR ("type" = 'JUDGE' AND "judgeId" IS NOT NULL AND "teamMemberId" IS NULL)
) IS TRUE);

ALTER TABLE "ActivationCredential"
ADD CONSTRAINT "ActivationCredential_tokenFormatVersion_check" CHECK ((
    "tokenFormatVersion" = 'N1'
) IS TRUE),
ADD CONSTRAINT "ActivationCredential_verifier_check" CHECK ((
    octet_length("verifier") = 32
) IS TRUE),
ADD CONSTRAINT "ActivationCredential_keyVersion_check" CHECK ((
    length(btrim("encryptionKeyVersion")) > 0
) IS TRUE),
ADD CONSTRAINT "ActivationCredential_expiry_check" CHECK ((
    "expiresAt" > "createdAt"
) IS TRUE),
ADD CONSTRAINT "ActivationCredential_recovery_material_check" CHECK ((
    (
        "status" = 'ACTIVE'
        AND "encryptedCiphertext" IS NOT NULL
        AND octet_length("encryptedCiphertext") = 28
        AND "encryptionIv" IS NOT NULL
        AND octet_length("encryptionIv") = 12
        AND "authenticationTag" IS NOT NULL
        AND octet_length("authenticationTag") = 16
    )
    OR (
        "status" IN ('CONSUMED', 'REVOKED', 'EXPIRED')
        AND "encryptedCiphertext" IS NULL
        AND "encryptionIv" IS NULL
        AND "authenticationTag" IS NULL
    )
) IS TRUE),
ADD CONSTRAINT "ActivationCredential_lifecycle_check" CHECK ((
    (
        "status" = 'ACTIVE'
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
        AND "expiredAt" IS NULL
        AND "revocationReason" IS NULL
    )
    OR (
        "status" = 'CONSUMED'
        AND "consumedAt" IS NOT NULL
        AND "revokedAt" IS NULL
        AND "expiredAt" IS NULL
        AND "revocationReason" IS NULL
    )
    OR (
        "status" = 'REVOKED'
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NOT NULL
        AND "expiredAt" IS NULL
        AND "revocationReason" IS NOT NULL
        AND length(btrim("revocationReason")) > 0
    )
    OR (
        "status" = 'EXPIRED'
        AND "consumedAt" IS NULL
        AND "revokedAt" IS NULL
        AND "expiredAt" IS NOT NULL
        AND "revocationReason" IS NULL
    )
) IS TRUE);

ALTER TABLE "InvitationDeliveryAttempt"
ADD CONSTRAINT "InvitationDeliveryAttempt_recipientEmail_check" CHECK ((
    length(btrim("recipientEmail")) > 0
) IS TRUE),
ADD CONSTRAINT "InvitationDeliveryAttempt_lifecycle_check" CHECK ((
    (
        "status" = 'PENDING'
        AND "acceptedAt" IS NULL
        AND "deliveredAt" IS NULL
        AND "failedAt" IS NULL
    )
    OR (
        "status" = 'ACCEPTED'
        AND "acceptedAt" IS NOT NULL
        AND "deliveredAt" IS NULL
        AND "failedAt" IS NULL
    )
    OR (
        "status" = 'DELIVERED'
        AND "acceptedAt" IS NOT NULL
        AND "deliveredAt" IS NOT NULL
        AND "failedAt" IS NULL
    )
    OR (
        "status" = 'FAILED'
        AND "deliveredAt" IS NULL
        AND "failedAt" IS NOT NULL
    )
) IS TRUE);

ALTER TABLE "InvitationDeliveryProviderEvent"
ADD CONSTRAINT "InvitationDeliveryProviderEvent_providerName_check" CHECK ((
    length(btrim("providerName")) > 0
) IS TRUE),
ADD CONSTRAINT "InvitationDeliveryProviderEvent_providerEventId_check" CHECK ((
    length(btrim("providerEventId")) > 0
) IS TRUE),
ADD CONSTRAINT "InvitationDeliveryProviderEvent_providerEventType_check" CHECK ((
    length(btrim("providerEventType")) > 0
) IS TRUE);

ALTER TABLE "JudgeAssignment"
ADD CONSTRAINT "JudgeAssignment_position_check" CHECK ((
    "position" IS NULL OR "position" IN ('PRESIDING', 'SCORING')
) IS TRUE);

ALTER TABLE "Ballot"
ADD CONSTRAINT "Ballot_lifecycle_submitted_check" CHECK ((
    ("lifecycleStatus" = 'SUBMITTED' AND "submitted" = true)
    OR ("lifecycleStatus" IN ('DRAFT', 'REOPENED') AND "submitted" = false)
) IS TRUE),
ADD CONSTRAINT "Ballot_online_owner_check" CHECK ((
    ("provenance" = 'JUDGE_ONLINE' AND "judgeAssignmentId" IS NOT NULL)
    OR (
        "provenance" IN ('HISTORICAL_UNATTRIBUTED', 'ADMIN_PAPER')
        AND "judgeAssignmentId" IS NULL
    )
) IS TRUE);

ALTER TABLE "BallotRevision"
ADD CONSTRAINT "BallotRevision_revisionNumber_check" CHECK ((
    "revisionNumber" > 0
) IS TRUE),
ADD CONSTRAINT "BallotRevision_action_lifecycle_check" CHECK ((
    ("action" = 'DRAFT_SAVED' AND "lifecycleStatus" = 'DRAFT')
    OR ("action" = 'SUBMITTED' AND "lifecycleStatus" = 'SUBMITTED')
    OR ("action" = 'REOPENED' AND "lifecycleStatus" = 'REOPENED')
    OR ("action" = 'REOPENED_SAVED' AND "lifecycleStatus" = 'REOPENED')
    OR "action" = 'CORRECTED'
) IS TRUE),
ADD CONSTRAINT "BallotRevision_actor_reason_check" CHECK ((
    (
        "action" IN ('REOPENED', 'CORRECTED')
        AND "actorRole" = 'ADMIN'
        AND "reason" IS NOT NULL
        AND length(btrim("reason", E' \t')) > 0
    )
    OR ("action" = 'REOPENED_SAVED' AND "actorRole" = 'JUDGE')
    OR "action" IN ('DRAFT_SAVED', 'SUBMITTED')
) IS TRUE),
ADD CONSTRAINT "BallotRevision_snapshotVersion_check" CHECK ((
    "snapshotVersion" = 1
) IS TRUE),
ADD CONSTRAINT "BallotRevision_snapshotJson_check" CHECK ((
    jsonb_typeof("snapshotJson"::jsonb) = 'object'
    AND (
        "action" <> 'REOPENED_SAVED'
        OR (
            jsonb_typeof("snapshotJson"::jsonb -> 'ballot') = 'object'
            AND jsonb_typeof("snapshotJson"::jsonb -> 'scores') = 'array'
            AND jsonb_typeof("snapshotJson"::jsonb -> 'awardNominations') = 'array'
        )
    )
) IS TRUE);

-- Prisma cannot express partial unique indexes in its schema. These preserve
-- the authoritative SQLite invariants without changing the application model.
CREATE UNIQUE INDEX "UserEmail_one_primary_per_user_key"
ON "UserEmail"("userId") WHERE "isPrimary" = true;

CREATE UNIQUE INDEX "AuthenticationChallenge_one_active_per_email_key"
ON "AuthenticationChallenge"("normalizedEmail") WHERE "status" = 'ACTIVE';

CREATE UNIQUE INDEX "AdminBootstrapGrant_one_active_per_tournament_key"
ON "AdminBootstrapGrant"("tournamentId") WHERE "status" = 'ACTIVE';

CREATE UNIQUE INDEX "ActivationCredential_one_active_per_identity_key"
ON "ActivationCredential"("tournamentIdentityId") WHERE "status" = 'ACTIVE';
