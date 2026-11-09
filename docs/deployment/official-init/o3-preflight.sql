-- O3.1 read-only preflight (connect as neondb_owner). Writes nothing.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT current_setting('server_version_num')::int / 10000 AS pg_major,
       current_database() AS database, current_user AS role,
       shobj_description(d.oid, 'pg_database') IS NULL AS no_identity_comment,
       (SELECT count(*) FROM pg_tables WHERE schemaname = 'public') AS public_tables,
       to_regclass('public._prisma_migrations') IS NULL AS no_migration_history,
       has_database_privilege('public', current_database(), 'TEMPORARY') AS public_temporary,
       (SELECT count(*) FROM pg_roles WHERE rolname = 'trialtab_official_runtime_01') AS runtime_role_exists
FROM pg_database AS d WHERE d.datname = current_database();
COMMIT;
