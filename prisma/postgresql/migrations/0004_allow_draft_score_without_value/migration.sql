-- A Judge's draft may hold a Comment for an item before its score is entered.
-- Score.value becomes nullable for those draft rows only; submission still
-- requires every score (enforced by the Ballot lifecycle).
--
-- Metadata-only change: no row is rewritten, every existing value is kept,
-- and no table, index, foreign key, enum, or CHECK is added or removed.
-- Existing runtime grants on "Score" are unaffected.
ALTER TABLE "Score" ALTER COLUMN "value" DROP NOT NULL;
