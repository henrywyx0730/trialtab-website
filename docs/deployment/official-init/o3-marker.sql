-- O3.2 identity marker (connect as neondb_owner). Pass the marker with -v marker=...
\set ON_ERROR_STOP on
\if :{?marker}
\else
  \echo 'marker variable missing'
  \quit
\endif
BEGIN;
SELECT 1 / (shobj_description(d.oid, 'pg_database') IS NULL)::int AS guard_no_existing_comment
FROM pg_database AS d WHERE d.datname = current_database();
COMMENT ON DATABASE neondb IS :'marker';
SELECT shobj_description(d.oid, 'pg_database') = :'marker' AS marker_set
FROM pg_database AS d WHERE d.datname = current_database();
COMMIT;
