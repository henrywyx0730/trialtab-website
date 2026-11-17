-- Team Roster privileges: the single grant (connect as neondb_owner).
-- Adds exactly UPDATE and DELETE on "public"."TeamMember" for the runtime role, in one
-- transaction that refuses anything other than the Official database in the expected
-- pre-grant state and verifies the result before COMMIT. Nothing else changes.
-- Exit status: 0 = GRANTED or ALREADY_GRANTED; non-zero = REFUSED or failed (nothing changed).
\set ON_ERROR_STOP on
BEGIN;
SELECT (current_database() = 'neondb'
  AND shobj_description(d.oid, 'pg_database') = '{"kind":"trialtab.database.identity","version":1,"databaseName":"neondb","branchId":"br-wispy-thunder-bbzu6f4e","dataPartition":"official"}') AS identity_ok
FROM pg_database d WHERE d.datname = current_database() \gset
\if :identity_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'REFUSED: this is not the Official neondb database. Nothing changed.'; END $$;
\endif
SELECT
  has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'UPDATE')
  AND has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'DELETE') AS already_granted,
  has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'SELECT')
  AND has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'INSERT')
  AND NOT has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'UPDATE')
  AND NOT has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'DELETE') AS pre_grant_ok
\gset
\if :already_granted
  ROLLBACK;
  \echo 'ALREADY_GRANTED: TeamMember already has UPDATE and DELETE. Nothing changed.'
  \quit
\endif
\if :pre_grant_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'REFUSED: TeamMember privileges are not the expected SELECT, INSERT. Nothing changed.'; END $$;
\endif
GRANT UPDATE, DELETE ON TABLE "public"."TeamMember" TO trialtab_official_runtime_01;
DO $$
BEGIN
  IF NOT (
    has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'SELECT')
    AND has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'INSERT')
    AND has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'UPDATE')
    AND has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'DELETE')
    AND NOT has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'TRUNCATE')
    AND NOT has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'REFERENCES')
    AND NOT has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', 'TRIGGER')
    AND NOT has_table_privilege('trialtab_official_runtime_01', 'public."Team"', 'DELETE')
  ) THEN
    RAISE EXCEPTION 'REFUSED: TeamMember grant verification failed. Nothing changed.';
  END IF;
END
$$;
COMMIT;
\echo 'GRANTED: UPDATE, DELETE on "public"."TeamMember" for trialtab_official_runtime_01.'
