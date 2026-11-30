-- Add explicit tournament lifecycle status (UPCOMING, IN_PROGRESS, PAST).
-- Additive only: preserves all existing tournament rows as IN_PROGRESS.
CREATE TYPE "TournamentStatus" AS ENUM ('UPCOMING', 'IN_PROGRESS', 'PAST');

ALTER TABLE "Tournament"
ADD COLUMN "status" "TournamentStatus" NOT NULL DEFAULT 'UPCOMING';

UPDATE "Tournament"
SET "status" = 'IN_PROGRESS'
WHERE "status" = 'UPCOMING';
