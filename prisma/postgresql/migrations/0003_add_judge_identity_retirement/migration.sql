-- Judge deletion retains audit history. Deleting a never-claimed Judge roster
-- entry detaches (retires) its TournamentIdentity instead of removing it, so
-- the identity's activation credentials, invitation delivery attempts, and
-- provider events stay intact. A retired identity keeps the deleted Judge's
-- name, has no Judge target, and can never be claimed.
--
-- Existing rows are unchanged: both new columns are NULL, which satisfies the
-- first two branches of the replacement CHECK exactly as before.
ALTER TABLE "TournamentIdentity"
ADD COLUMN "retiredAt" TIMESTAMP(3),
ADD COLUMN "retiredJudgeName" TEXT;

ALTER TABLE "TournamentIdentity"
DROP CONSTRAINT "TournamentIdentity_type_target_check";

ALTER TABLE "TournamentIdentity"
ADD CONSTRAINT "TournamentIdentity_type_target_check" CHECK ((
    (
        "type" = 'PARTICIPANT'
        AND "teamMemberId" IS NOT NULL
        AND "judgeId" IS NULL
        AND "retiredAt" IS NULL
        AND "retiredJudgeName" IS NULL
    )
    OR (
        "type" = 'JUDGE'
        AND "judgeId" IS NOT NULL
        AND "teamMemberId" IS NULL
        AND "retiredAt" IS NULL
        AND "retiredJudgeName" IS NULL
    )
    OR (
        "type" = 'JUDGE'
        AND "judgeId" IS NULL
        AND "teamMemberId" IS NULL
        AND "claimedByUserId" IS NULL
        AND "claimedAt" IS NULL
        AND "retiredAt" IS NOT NULL
        AND "retiredJudgeName" IS NOT NULL
        AND length(btrim("retiredJudgeName")) > 0
    )
) IS TRUE);
