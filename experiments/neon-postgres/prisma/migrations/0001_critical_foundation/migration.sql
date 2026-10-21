CREATE TYPE "RankingFormulaVersion" AS ENUM ('legacy_v1', 'opponent_adjusted_v2');
CREATE TYPE "TournamentMembershipRole" AS ENUM ('ADMIN', 'JUDGE', 'PARTICIPANT');
CREATE TYPE "TournamentIdentityType" AS ENUM ('PARTICIPANT', 'JUDGE');
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED');
CREATE TYPE "SessionRevokeReason" AS ENUM ('LOGOUT', 'LOGOUT_ALL', 'ACCOUNT_DISABLED', 'SECURITY_ROTATION');
CREATE TYPE "AuthenticationChallengePurpose" AS ENUM ('SIGN_IN', 'ACCOUNT_ESTABLISHMENT', 'ADMIN_BOOTSTRAP');
CREATE TYPE "AuthenticationChallengeStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'INVALIDATED', 'EXPIRED');
CREATE TYPE "AuthenticationChallengeInvalidationReason" AS ENUM ('REPLACED', 'MAX_ATTEMPTS');
CREATE TYPE "AdminBootstrapGrantStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'EXPIRED');
CREATE TYPE "ActivationCredentialStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'REVOKED', 'EXPIRED');
CREATE TYPE "JudgeAssignmentPosition" AS ENUM ('PRESIDING', 'SCORING');
CREATE TYPE "BallotProvenance" AS ENUM ('HISTORICAL_UNATTRIBUTED', 'ADMIN_PAPER', 'JUDGE_ONLINE');
CREATE TYPE "BallotLifecycleStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'REOPENED');
CREATE TYPE "BallotRevisionActorRole" AS ENUM ('ADMIN', 'JUDGE');
CREATE TYPE "BallotRevisionAction" AS ENUM ('DRAFT_SAVED', 'SUBMITTED', 'REOPENED', 'REOPENED_SAVED', 'CORRECTED');

CREATE TABLE "Tournament" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "rounds" INTEGER NOT NULL,
  "format" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "rankingFormulaVersion" "RankingFormulaVersion" NOT NULL DEFAULT 'opponent_adjusted_v2',
  CONSTRAINT "Tournament_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "User" (
  "id" TEXT NOT NULL,
  "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
  "disabledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "User_status_disabledAt_check" CHECK (
    ("status" = 'ACTIVE' AND "disabledAt" IS NULL)
    OR ("status" = 'DISABLED' AND "disabledAt" IS NOT NULL)
  )
);

CREATE TABLE "UserEmail" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "displayEmail" TEXT NOT NULL,
  "normalizedEmail" TEXT NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL,
  "isPrimary" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "UserEmail_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UserEmail_displayEmail_check" CHECK (
    length(btrim("displayEmail", E' \t')) > 0
  ),
  CONSTRAINT "UserEmail_normalizedEmail_check" CHECK (
    length(btrim("normalizedEmail", E' \t')) > 0
    AND "normalizedEmail" = lower("normalizedEmail")
    AND "normalizedEmail" = btrim("normalizedEmail", E' \t')
  ),
  CONSTRAINT "UserEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "UserEmail_normalizedEmail_key" ON "UserEmail"("normalizedEmail");
CREATE INDEX "UserEmail_userId_idx" ON "UserEmail"("userId");
CREATE UNIQUE INDEX "UserEmail_one_primary_per_user_key" ON "UserEmail"("userId") WHERE "isPrimary" = true;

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
  CONSTRAINT "Session_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Session_verifier_check" CHECK (octet_length("tokenVerifier") = 32),
  CONSTRAINT "Session_time_check" CHECK (
    "lastSeenAt" >= "createdAt"
    AND "idleExpiresAt" > "lastSeenAt"
    AND "absoluteExpiresAt" > "createdAt"
    AND "idleExpiresAt" <= "absoluteExpiresAt"
  ),
  CONSTRAINT "Session_revocation_check" CHECK (
    ("revokedAt" IS NULL AND "revokeReason" IS NULL)
    OR ("revokedAt" IS NOT NULL AND "revokedAt" >= "createdAt" AND "revokeReason" IS NOT NULL)
  ),
  CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Session_tokenVerifier_key" ON "Session"("tokenVerifier");
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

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
  CONSTRAINT "AuthenticationChallenge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AuthenticationChallenge_selector_check" CHECK (
    "selector" ~ '^[A-Za-z0-9_-]{22}$'
  ),
  CONSTRAINT "AuthenticationChallenge_normalizedEmail_check" CHECK (
    length(btrim("normalizedEmail", E' \t')) > 0
    AND "normalizedEmail" = lower("normalizedEmail")
    AND "normalizedEmail" = btrim("normalizedEmail", E' \t')
  ),
  CONSTRAINT "AuthenticationChallenge_verifier_check" CHECK (octet_length("verifier") = 32),
  CONSTRAINT "AuthenticationChallenge_verifierKeyVersion_check" CHECK (
    length(btrim("verifierKeyVersion", E' \t')) > 0
  ),
  CONSTRAINT "AuthenticationChallenge_failedAttempts_check" CHECK (
    "failedAttempts" >= 0 AND "failedAttempts" <= 5
  ),
  CONSTRAINT "AuthenticationChallenge_expiry_check" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "AuthenticationChallenge_purpose_user_check" CHECK (
    ("purpose" = 'SIGN_IN' AND "userId" IS NOT NULL)
    OR ("purpose" = 'ACCOUNT_ESTABLISHMENT' AND "userId" IS NULL)
    OR "purpose" = 'ADMIN_BOOTSTRAP'
  ),
  CONSTRAINT "AuthenticationChallenge_lifecycle_check" CHECK (
    (
      "status" = 'ACTIVE' AND "failedAttempts" < 5
      AND "consumedAt" IS NULL AND "invalidatedAt" IS NULL
      AND "invalidationReason" IS NULL
    )
    OR (
      "status" = 'CONSUMED' AND "failedAttempts" < 5
      AND "consumedAt" IS NOT NULL AND "consumedAt" >= "createdAt"
      AND "consumedAt" < "expiresAt" AND "invalidatedAt" IS NULL
      AND "invalidationReason" IS NULL
    )
    OR (
      "status" = 'INVALIDATED' AND "consumedAt" IS NULL
      AND "invalidatedAt" IS NOT NULL AND "invalidatedAt" >= "createdAt"
      AND "invalidationReason" IS NOT NULL
      AND (
        ("invalidationReason" = 'REPLACED' AND "failedAttempts" < 5)
        OR ("invalidationReason" = 'MAX_ATTEMPTS' AND "failedAttempts" = 5)
      )
    )
    OR (
      "status" = 'EXPIRED' AND "failedAttempts" < 5
      AND "consumedAt" IS NULL AND "invalidatedAt" IS NULL
      AND "invalidationReason" IS NULL
    )
  ),
  CONSTRAINT "AuthenticationChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AuthenticationChallenge_selector_key" ON "AuthenticationChallenge"("selector");
CREATE INDEX "AuthenticationChallenge_userId_idx" ON "AuthenticationChallenge"("userId");
CREATE INDEX "AuthenticationChallenge_email_history_idx" ON "AuthenticationChallenge"("normalizedEmail", "createdAt", "id");
CREATE UNIQUE INDEX "AuthenticationChallenge_one_active_per_email_key" ON "AuthenticationChallenge"("normalizedEmail") WHERE "status" = 'ACTIVE';

CREATE TABLE "TournamentMembership" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "tournamentId" TEXT NOT NULL,
  "role" "TournamentMembershipRole" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TournamentMembership_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TournamentMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TournamentMembership_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TournamentMembership_userId_tournamentId_key" UNIQUE ("userId", "tournamentId")
);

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
  CONSTRAINT "AdminBootstrapGrant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AdminBootstrapGrant_normalizedEmail_check" CHECK (
    length(btrim("normalizedEmail", E' \t')) > 0
    AND "normalizedEmail" = lower("normalizedEmail")
    AND "normalizedEmail" = btrim("normalizedEmail", E' \t')
  ),
  CONSTRAINT "AdminBootstrapGrant_selectorVerifier_check" CHECK (octet_length("selectorVerifier") = 32),
  CONSTRAINT "AdminBootstrapGrant_expiry_check" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "AdminBootstrapGrant_lifecycle_check" CHECK (
    ("status" = 'ACTIVE' AND "consumedAt" IS NULL AND "resultingUserId" IS NULL)
    OR (
      "status" = 'CONSUMED' AND "consumedAt" IS NOT NULL
      AND "consumedAt" >= "createdAt" AND "consumedAt" < "expiresAt"
      AND "resultingUserId" IS NOT NULL
    )
    OR ("status" = 'EXPIRED' AND "consumedAt" IS NULL AND "resultingUserId" IS NULL)
  ),
  CONSTRAINT "AdminBootstrapGrant_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AdminBootstrapGrant_resultingUserId_fkey" FOREIGN KEY ("resultingUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AdminBootstrapGrant_selectorVerifier_key" ON "AdminBootstrapGrant"("selectorVerifier");
CREATE INDEX "AdminBootstrapGrant_tournament_history_idx" ON "AdminBootstrapGrant"("tournamentId", "createdAt", "id");
CREATE INDEX "AdminBootstrapGrant_resultingUserId_idx" ON "AdminBootstrapGrant"("resultingUserId");
CREATE UNIQUE INDEX "AdminBootstrapGrant_one_active_per_tournament_key" ON "AdminBootstrapGrant"("tournamentId") WHERE "status" = 'ACTIVE';

CREATE TABLE "Team" (
  "id" TEXT NOT NULL,
  "tournamentId" TEXT NOT NULL,
  "teamNumber" INTEGER NOT NULL,
  "name" TEXT,
  CONSTRAINT "Team_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Team_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "Judge" (
  "id" TEXT NOT NULL,
  "tournamentId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  CONSTRAINT "Judge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Judge_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "TournamentIdentity" (
  "id" TEXT NOT NULL,
  "tournamentId" TEXT NOT NULL,
  "type" "TournamentIdentityType" NOT NULL,
  "claimedByUserId" TEXT,
  "judgeId" TEXT,
  "claimedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TournamentIdentity_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TournamentIdentity_judge_target_check" CHECK (
    ("type" = 'JUDGE' AND "judgeId" IS NOT NULL)
    OR ("type" = 'PARTICIPANT' AND "judgeId" IS NULL)
  ),
  CONSTRAINT "TournamentIdentity_claim_check" CHECK (
    ("claimedByUserId" IS NULL AND "claimedAt" IS NULL)
    OR ("claimedByUserId" IS NOT NULL AND "claimedAt" IS NOT NULL)
  ),
  CONSTRAINT "TournamentIdentity_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TournamentIdentity_claimedByUserId_fkey" FOREIGN KEY ("claimedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TournamentIdentity_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "Judge"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TournamentIdentity_judgeId_key" UNIQUE ("judgeId"),
  CONSTRAINT "TournamentIdentity_claimedByUserId_tournamentId_type_key" UNIQUE ("claimedByUserId", "tournamentId", "type")
);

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
  CONSTRAINT "ActivationCredential_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ActivationCredential_tokenFormatVersion_check" CHECK ("tokenFormatVersion" = 'N1'),
  CONSTRAINT "ActivationCredential_verifier_check" CHECK (octet_length("verifier") = 32),
  CONSTRAINT "ActivationCredential_keyVersion_check" CHECK (length(btrim("encryptionKeyVersion")) > 0),
  CONSTRAINT "ActivationCredential_expiry_check" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "ActivationCredential_recovery_material_check" CHECK (
    (
      "status" = 'ACTIVE'
      AND octet_length("encryptedCiphertext") = 28
      AND octet_length("encryptionIv") = 12
      AND octet_length("authenticationTag") = 16
    )
    OR (
      "status" IN ('CONSUMED', 'REVOKED', 'EXPIRED')
      AND "encryptedCiphertext" IS NULL AND "encryptionIv" IS NULL
      AND "authenticationTag" IS NULL
    )
  ),
  CONSTRAINT "ActivationCredential_lifecycle_check" CHECK (
    (
      "status" = 'ACTIVE' AND "consumedAt" IS NULL AND "revokedAt" IS NULL
      AND "expiredAt" IS NULL AND "revocationReason" IS NULL
    )
    OR (
      "status" = 'CONSUMED' AND "consumedAt" IS NOT NULL AND "revokedAt" IS NULL
      AND "expiredAt" IS NULL AND "revocationReason" IS NULL
    )
    OR (
      "status" = 'REVOKED' AND "consumedAt" IS NULL AND "revokedAt" IS NOT NULL
      AND "expiredAt" IS NULL AND "revocationReason" IS NOT NULL
      AND length(btrim("revocationReason")) > 0
    )
    OR (
      "status" = 'EXPIRED' AND "consumedAt" IS NULL AND "revokedAt" IS NULL
      AND "expiredAt" IS NOT NULL AND "revocationReason" IS NULL
    )
  ),
  CONSTRAINT "ActivationCredential_tournamentIdentityId_fkey" FOREIGN KEY ("tournamentIdentityId") REFERENCES "TournamentIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ActivationCredential_verifier_key" ON "ActivationCredential"("verifier");
CREATE INDEX "ActivationCredential_tournamentIdentityId_idx" ON "ActivationCredential"("tournamentIdentityId");
CREATE UNIQUE INDEX "ActivationCredential_one_active_per_identity_key" ON "ActivationCredential"("tournamentIdentityId") WHERE "status" = 'ACTIVE';

CREATE TABLE "Pairing" (
  "id" TEXT NOT NULL,
  "tournamentId" TEXT NOT NULL,
  "roundNumber" INTEGER NOT NULL,
  "prosecutionId" TEXT NOT NULL,
  "defenseId" TEXT NOT NULL,
  "room" TEXT,
  CONSTRAINT "Pairing_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Pairing_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Pairing_prosecutionId_fkey" FOREIGN KEY ("prosecutionId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Pairing_defenseId_fkey" FOREIGN KEY ("defenseId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "JudgeAssignment" (
  "id" TEXT NOT NULL,
  "pairingId" TEXT NOT NULL,
  "judgeId" TEXT NOT NULL,
  "position" "JudgeAssignmentPosition",
  "status" TEXT NOT NULL DEFAULT 'assigned',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JudgeAssignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "JudgeAssignment_pairingId_fkey" FOREIGN KEY ("pairingId") REFERENCES "Pairing"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "JudgeAssignment_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "Judge"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "JudgeAssignment_judgeId_pairingId_key" UNIQUE ("judgeId", "pairingId"),
  CONSTRAINT "JudgeAssignment_id_pairingId_key" UNIQUE ("id", "pairingId")
);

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
  CONSTRAINT "Ballot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Ballot_lifecycle_submitted_check" CHECK (
    ("lifecycleStatus" = 'SUBMITTED' AND "submitted" = true)
    OR ("lifecycleStatus" IN ('DRAFT', 'REOPENED') AND "submitted" = false)
  ),
  CONSTRAINT "Ballot_online_owner_check" CHECK (
    ("provenance" = 'JUDGE_ONLINE' AND "judgeAssignmentId" IS NOT NULL)
    OR ("provenance" IN ('HISTORICAL_UNATTRIBUTED', 'ADMIN_PAPER') AND "judgeAssignmentId" IS NULL)
  ),
  CONSTRAINT "Ballot_pairingId_fkey" FOREIGN KEY ("pairingId") REFERENCES "Pairing"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Ballot_judgeAssignmentId_pairingId_fkey" FOREIGN KEY ("judgeAssignmentId", "pairingId") REFERENCES "JudgeAssignment"("id", "pairingId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Ballot_judgeAssignmentId_pairingId_key" UNIQUE ("judgeAssignmentId", "pairingId")
);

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
  CONSTRAINT "BallotRevision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BallotRevision_revisionNumber_check" CHECK ("revisionNumber" > 0),
  CONSTRAINT "BallotRevision_action_lifecycle_check" CHECK (
    ("action" = 'DRAFT_SAVED' AND "lifecycleStatus" = 'DRAFT')
    OR ("action" = 'SUBMITTED' AND "lifecycleStatus" = 'SUBMITTED')
    OR ("action" = 'REOPENED' AND "lifecycleStatus" = 'REOPENED')
    OR ("action" = 'REOPENED_SAVED' AND "lifecycleStatus" = 'REOPENED')
    OR "action" = 'CORRECTED'
  ),
  CONSTRAINT "BallotRevision_actor_reason_check" CHECK (
    (
      "action" IN ('REOPENED', 'CORRECTED') AND "actorRole" = 'ADMIN'
      AND "reason" IS NOT NULL AND length(btrim("reason", E' \t')) > 0
    )
    OR ("action" = 'REOPENED_SAVED' AND "actorRole" = 'JUDGE')
    OR "action" IN ('DRAFT_SAVED', 'SUBMITTED')
  ),
  CONSTRAINT "BallotRevision_snapshotVersion_check" CHECK ("snapshotVersion" = 1),
  CONSTRAINT "BallotRevision_snapshotJson_check" CHECK (
    jsonb_typeof("snapshotJson"::jsonb) = 'object'
    AND (
      "action" <> 'REOPENED_SAVED'
      OR (
        jsonb_typeof("snapshotJson"::jsonb -> 'ballot') = 'object'
        AND jsonb_typeof("snapshotJson"::jsonb -> 'scores') = 'array'
        AND jsonb_typeof("snapshotJson"::jsonb -> 'awardNominations') = 'array'
      )
    )
  ),
  CONSTRAINT "BallotRevision_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BallotRevision_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BallotRevision_ballotId_revisionNumber_key" UNIQUE ("ballotId", "revisionNumber")
);

CREATE INDEX "BallotRevision_actorUserId_createdAt_id_idx" ON "BallotRevision"("actorUserId", "createdAt", "id");

CREATE TABLE "Score" (
  "id" TEXT NOT NULL,
  "ballotId" TEXT NOT NULL,
  "side" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "slot" INTEGER,
  "value" INTEGER NOT NULL,
  "comment" TEXT,
  CONSTRAINT "Score_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Score_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "AwardNomination" (
  "id" TEXT NOT NULL,
  "ballotId" TEXT NOT NULL,
  "teamId" TEXT,
  "studentName" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "side" TEXT NOT NULL,
  "rank" INTEGER NOT NULL,
  "points" INTEGER NOT NULL,
  CONSTRAINT "AwardNomination_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AwardNomination_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
