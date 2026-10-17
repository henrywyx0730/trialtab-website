-- SQLite cannot alter CHECK constraints in place. Rebuild only the revision
-- table, preserving its complete append-only history and relational shape.
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_BallotRevision" (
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
      "action" IN (
        'DRAFT_SAVED',
        'SUBMITTED',
        'REOPENED',
        'REOPENED_SAVED',
        'CORRECTED'
      )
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
      ("action" = 'REOPENED_SAVED' AND "lifecycleStatus" = 'REOPENED')
      OR
      "action" = 'CORRECTED'
    ),
    CONSTRAINT "BallotRevision_actor_reason_check" CHECK (
      (
        "action" IN ('REOPENED', 'CORRECTED')
        AND "actorRole" = 'ADMIN'
        AND "reason" IS NOT NULL
        AND length(trim("reason", char(9) || ' ')) > 0
      )
      OR
      (
        "action" = 'REOPENED_SAVED'
        AND "actorRole" = 'JUDGE'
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
      AND (
        "action" <> 'REOPENED_SAVED'
        OR (
          json_type("snapshotJson", '$.ballot') IS 'object'
          AND json_type("snapshotJson", '$.scores') IS 'array'
          AND json_type("snapshotJson", '$.awardNominations') IS 'array'
        )
      )
    )
);

INSERT INTO "new_BallotRevision" (
    "id", "ballotId", "revisionNumber", "actorUserId", "actorRole",
    "action", "lifecycleStatus", "reason", "snapshotVersion",
    "snapshotJson", "createdAt"
)
SELECT
    "id", "ballotId", "revisionNumber", "actorUserId", "actorRole",
    "action", "lifecycleStatus", "reason", "snapshotVersion",
    "snapshotJson", "createdAt"
FROM "BallotRevision";

DROP TABLE "BallotRevision";
ALTER TABLE "new_BallotRevision" RENAME TO "BallotRevision";

CREATE UNIQUE INDEX "BallotRevision_ballotId_revisionNumber_key"
ON "BallotRevision"("ballotId", "revisionNumber");

CREATE INDEX "BallotRevision_actorUserId_createdAt_id_idx"
ON "BallotRevision"("actorUserId", "createdAt", "id");

PRAGMA foreign_keys=ON;
