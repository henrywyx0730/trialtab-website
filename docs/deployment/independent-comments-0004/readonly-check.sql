-- Read-only. Run before the migration, after the migration, and after the
-- deployment; submitted-Ballot results must be identical each time (unless an
-- ADMIN correction was made in between). Prints counts and digests only: no
-- names, Comments, or other participant data.
BEGIN TRANSACTION READ ONLY;

SELECT current_database() AS database_name, current_user AS role_name, now() AS checked_at;

SELECT migration_name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at
FROM "_prisma_migrations"
ORDER BY started_at;

SELECT is_nullable AS score_value_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'Score' AND column_name = 'value';

-- Rows with no score (expected 0 before the new code is deployed).
SELECT count(*) AS score_rows_without_value FROM "Score" WHERE "value" IS NULL;

-- Recent Ballot activity: confirm no Judge is mid-save before migrating.
SELECT max("createdAt") AS latest_ballot_revision,
       count(*) FILTER (WHERE "createdAt" > now() - interval '15 minutes') AS revisions_last_15_minutes
FROM "BallotRevision";

SELECT "lifecycleStatus", count(*) AS ballots FROM "Ballot" GROUP BY 1 ORDER BY 1;

-- Submitted-Ballot fingerprints.
SELECT count(*) AS submitted_score_rows,
       md5(coalesce(string_agg(concat_ws('|', s.id, s."ballotId", s.side, s.category, s.slot, s."value", s.comment), ',' ORDER BY s.id), '')) AS submitted_score_digest
FROM "Score" s JOIN "Ballot" b ON b.id = s."ballotId"
WHERE b."lifecycleStatus" = 'SUBMITTED';

SELECT count(*) AS submitted_ballots,
       md5(coalesce(string_agg(concat_ws('|', id, "judgeName", "prosecutionTotal", "defenseTotal", "winnerTeamId", margin, "generalComments", submitted), ',' ORDER BY id), '')) AS submitted_ballot_digest
FROM "Ballot"
WHERE "lifecycleStatus" = 'SUBMITTED';

SELECT count(*) AS submitted_award_rows,
       md5(coalesce(string_agg(concat_ws('|', a.id, a."ballotId", a."teamId", a."studentName", a.category, a.side, a.rank, a.points), ',' ORDER BY a.id), '')) AS submitted_award_digest
FROM "AwardNomination" a JOIN "Ballot" b ON b.id = a."ballotId"
WHERE b."lifecycleStatus" = 'SUBMITTED';

SELECT count(*) AS ballot_revisions FROM "BallotRevision";

ROLLBACK;
