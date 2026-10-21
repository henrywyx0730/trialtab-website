-- PostgreSQL CHECK constraints accept NULL results. Make the translated
-- REOPENED_SAVED snapshot predicate explicitly false when a required key is
-- missing, while preserving every other revision action contract.
ALTER TABLE "BallotRevision"
DROP CONSTRAINT IF EXISTS "BallotRevision_snapshotJson_check";

ALTER TABLE "BallotRevision"
ADD CONSTRAINT "BallotRevision_snapshotJson_check" CHECK (
  (
    jsonb_typeof("snapshotJson"::jsonb) = 'object'
    AND (
      "action" <> 'REOPENED_SAVED'
      OR (
        jsonb_typeof("snapshotJson"::jsonb -> 'ballot') = 'object'
        AND jsonb_typeof("snapshotJson"::jsonb -> 'scores') = 'array'
        AND jsonb_typeof("snapshotJson"::jsonb -> 'awardNominations') = 'array'
      )
    )
  ) IS TRUE
);
