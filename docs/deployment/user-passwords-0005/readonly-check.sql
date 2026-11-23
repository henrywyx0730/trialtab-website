-- Read-only. Run before the migration, after it, and after the deployment.
-- Account and submitted-Ballot fingerprints must be identical each time
-- (unless an ADMIN correction or a new sign-up happened in between). Prints
-- counts and digests only: no names, emails, Comments, or password hashes.
BEGIN TRANSACTION READ ONLY;

SELECT current_database() AS database_name, current_user AS role_name, now() AS checked_at;

-- Accounts. 0005 must not change any of these.
SELECT count(*) AS users,
       count(*) FILTER (WHERE "disabledAt" IS NOT NULL) AS disabled_users,
       md5(coalesce(string_agg(concat_ws('|', id, status, "disabledAt"), ',' ORDER BY id), '')) AS user_digest
FROM "User";
SELECT count(*) AS user_emails FROM "UserEmail";
SELECT count(*) FILTER (WHERE "revokedAt" IS NULL AND "idleExpiresAt" > now() AND "absoluteExpiresAt" > now()) AS live_sessions FROM "Session";

-- Password rows (count only). Expected 0 until someone sets a password.
SELECT CASE WHEN to_regclass('public."UserPassword"') IS NULL
            THEN 'table absent (before 0005)'
            ELSE 'table present' END AS user_password_table;

-- Recent Ballot activity: confirm no Judge is mid-save before migrating.
SELECT max("createdAt") AS latest_ballot_revision,
       count(*) FILTER (WHERE "createdAt" > now() - interval '15 minutes') AS revisions_last_15_minutes
FROM "BallotRevision";

SELECT "lifecycleStatus", count(*) AS ballots FROM "Ballot" GROUP BY 1 ORDER BY 1;

SELECT count(*) AS submitted_ballots,
       md5(coalesce(string_agg(concat_ws('|', id, "judgeName", "prosecutionTotal", "defenseTotal", "winnerTeamId", margin, "generalComments", submitted), ',' ORDER BY id), '')) AS submitted_ballot_digest
FROM "Ballot"
WHERE "lifecycleStatus" = 'SUBMITTED';

SELECT count(*) AS submitted_score_rows,
       md5(coalesce(string_agg(concat_ws('|', s.id, s."ballotId", s.side, s.category, s.slot, s."value", s.comment), ',' ORDER BY s.id), '')) AS submitted_score_digest
FROM "Score" s JOIN "Ballot" b ON b.id = s."ballotId"
WHERE b."lifecycleStatus" = 'SUBMITTED';

ROLLBACK;
