-- Add explicit tournament lifecycle status (UPCOMING, IN_PROGRESS, PAST).
ALTER TABLE "Tournament" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'UPCOMING';

-- Preserve existing tournaments as IN_PROGRESS until an Admin updates them.
UPDATE "Tournament" SET "status" = 'IN_PROGRESS' WHERE "status" = 'UPCOMING';
