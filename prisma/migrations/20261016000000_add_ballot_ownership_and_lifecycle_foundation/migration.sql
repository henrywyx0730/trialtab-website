-- Historical assignments have no reliable relational position source. Keep
-- them unclassified rather than inferring PRESIDING or SCORING from names.
ALTER TABLE "JudgeAssignment"
ADD COLUMN "position" TEXT
CONSTRAINT "JudgeAssignment_position_check" CHECK (
  "position" IS NULL OR "position" IN ('PRESIDING', 'SCORING')
);

-- Supports the composite Ballot ownership foreign key, which proves that the
-- referenced assignment belongs to the same Pairing as the Ballot.
CREATE UNIQUE INDEX "JudgeAssignment_id_pairingId_key"
ON "JudgeAssignment"("id", "pairingId");

-- Rebuild Ballot once so ownership, provenance, and lifecycle consistency are
-- enforced together. Existing rows remain unattributed and are never matched
-- to a JudgeAssignment by their free-text judgeName.
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_Ballot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "pairingId" TEXT NOT NULL,
    "judgeAssignmentId" TEXT,
    "judgeName" TEXT NOT NULL,
    "prosecutionTotal" INTEGER,
    "defenseTotal" INTEGER,
    "winnerTeamId" TEXT,
    "margin" INTEGER,
    "generalComments" TEXT,
    "provenance" TEXT NOT NULL DEFAULT 'ADMIN_PAPER',
    "lifecycleStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "submitted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Ballot_pairingId_fkey" FOREIGN KEY ("pairingId") REFERENCES "Pairing" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ballot_judgeAssignmentId_pairingId_fkey" FOREIGN KEY ("judgeAssignmentId", "pairingId") REFERENCES "JudgeAssignment" ("id", "pairingId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Ballot_provenance_check" CHECK (
      "provenance" IN ('HISTORICAL_UNATTRIBUTED', 'ADMIN_PAPER', 'JUDGE_ONLINE')
    ),
    CONSTRAINT "Ballot_lifecycleStatus_check" CHECK (
      "lifecycleStatus" IN ('DRAFT', 'SUBMITTED', 'REOPENED')
    ),
    CONSTRAINT "Ballot_submitted_check" CHECK ("submitted" IN (0, 1)),
    CONSTRAINT "Ballot_lifecycle_submitted_check" CHECK (
      ("lifecycleStatus" = 'SUBMITTED' AND "submitted" = 1)
      OR
      ("lifecycleStatus" IN ('DRAFT', 'REOPENED') AND "submitted" = 0)
    ),
    CONSTRAINT "Ballot_online_owner_check" CHECK (
      ("provenance" = 'JUDGE_ONLINE' AND "judgeAssignmentId" IS NOT NULL)
      OR
      ("provenance" IN ('HISTORICAL_UNATTRIBUTED', 'ADMIN_PAPER') AND "judgeAssignmentId" IS NULL)
    )
);

INSERT INTO "new_Ballot" (
    "id", "pairingId", "judgeAssignmentId", "judgeName",
    "prosecutionTotal", "defenseTotal", "winnerTeamId", "margin",
    "generalComments", "provenance", "lifecycleStatus", "submitted",
    "createdAt"
)
SELECT
    "id", "pairingId", NULL, "judgeName",
    "prosecutionTotal", "defenseTotal", "winnerTeamId", "margin",
    "generalComments", 'HISTORICAL_UNATTRIBUTED',
    CASE WHEN "submitted" = 1 THEN 'SUBMITTED' ELSE 'DRAFT' END,
    "submitted", "createdAt"
FROM "Ballot";

DROP TABLE "Ballot";
ALTER TABLE "new_Ballot" RENAME TO "Ballot";

CREATE UNIQUE INDEX "Ballot_judgeAssignmentId_pairingId_key"
ON "Ballot"("judgeAssignmentId", "pairingId");

PRAGMA foreign_keys=ON;

-- Revision rows are created only by future trusted Ballot lifecycle services.
-- No historical revisions are synthesized by this migration.
CREATE TABLE "BallotRevision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ballotId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "lifecycleStatus" TEXT NOT NULL,
    "reason" TEXT,
    "snapshotVersion" INTEGER NOT NULL DEFAULT 1,
    "snapshotJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BallotRevision_ballotId_fkey" FOREIGN KEY ("ballotId") REFERENCES "Ballot" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BallotRevision_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BallotRevision_revisionNumber_check" CHECK ("revisionNumber" > 0),
    CONSTRAINT "BallotRevision_actorRole_check" CHECK (
      "actorRole" IN ('ADMIN', 'JUDGE')
    ),
    CONSTRAINT "BallotRevision_action_check" CHECK (
      "action" IN ('DRAFT_SAVED', 'SUBMITTED', 'REOPENED', 'CORRECTED')
    ),
    CONSTRAINT "BallotRevision_lifecycleStatus_check" CHECK (
      "lifecycleStatus" IN ('DRAFT', 'SUBMITTED', 'REOPENED')
    ),
    CONSTRAINT "BallotRevision_action_lifecycle_check" CHECK (
      ("action" = 'DRAFT_SAVED' AND "lifecycleStatus" = 'DRAFT')
      OR
      ("action" = 'SUBMITTED' AND "lifecycleStatus" = 'SUBMITTED')
      OR
      ("action" = 'REOPENED' AND "lifecycleStatus" = 'REOPENED')
      OR
      "action" = 'CORRECTED'
    ),
    CONSTRAINT "BallotRevision_admin_reason_check" CHECK (
      (
        "action" IN ('REOPENED', 'CORRECTED')
        AND "actorRole" = 'ADMIN'
        AND "reason" IS NOT NULL
        AND length(trim("reason", char(9) || ' ')) > 0
      )
      OR
      "action" IN ('DRAFT_SAVED', 'SUBMITTED')
    ),
    CONSTRAINT "BallotRevision_snapshotVersion_check" CHECK (
      "snapshotVersion" = 1
    ),
    CONSTRAINT "BallotRevision_snapshotJson_check" CHECK (
      json_valid("snapshotJson") = 1
      AND json_type("snapshotJson") = 'object'
    )
);

CREATE UNIQUE INDEX "BallotRevision_ballotId_revisionNumber_key"
ON "BallotRevision"("ballotId", "revisionNumber");

CREATE INDEX "BallotRevision_actorUserId_createdAt_id_idx"
ON "BallotRevision"("actorUserId", "createdAt", "id");
