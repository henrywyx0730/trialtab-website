BEGIN TRANSACTION;

ALTER TABLE "Tournament"
ADD COLUMN "rankingFormulaVersion" TEXT NOT NULL
DEFAULT 'opponent_adjusted_v2';

UPDATE "Tournament"
SET "rankingFormulaVersion" = 'legacy_v1';

COMMIT;
