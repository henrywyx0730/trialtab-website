-- O3.4 read-only verification after migrations (connect as neondb_owner).
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
BEGIN READ ONLY;
SELECT string_agg(migration_name || ':' || checksum || ':' || (finished_at IS NOT NULL) || ':' || (rolled_back_at IS NULL), ',' ORDER BY started_at)
FROM _prisma_migrations;
SELECT concat_ws(' ',
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'),
  (SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'),
  (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.contype = 'f'),
  (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typtype = 'e'),
  (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.contype = 'c'),
  (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND NOT c.convalidated),
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner <> current_user),
  (SELECT count(*) FROM "Tournament"));
SELECT shobj_description(d.oid, 'pg_database') FROM pg_database d WHERE d.datname = current_database();
COMMIT;
