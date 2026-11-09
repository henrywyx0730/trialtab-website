-- O4.2 read-only verification (connect as trialtab_official_runtime_01).
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
BEGIN READ ONLY;
SELECT concat_ws(' ', current_user, current_database(), r.rolcanlogin, r.rolinherit, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
  r.rolreplication, r.rolbypassrls,
  COALESCE((SELECT pg_has_role(current_user, a.oid, 'MEMBER') FROM pg_roles a WHERE a.rolname = 'neon_superuser'), false),
  has_database_privilege(current_user, current_database(), 'CONNECT'),
  has_database_privilege(current_user, current_database(), 'TEMPORARY'),
  has_database_privilege(current_user, current_database(), 'CREATE'),
  has_schema_privilege(current_user, 'public', 'USAGE'), has_schema_privilege(current_user, 'public', 'CREATE'))
FROM pg_roles r WHERE r.rolname = current_user;
SELECT string_agg(t.tablename || '=' || concat_ws('',
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'SELECT') THEN 'S' END,
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'INSERT') THEN 'I' END,
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'UPDATE') THEN 'U' END,
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'DELETE') THEN 'D' END,
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'TRUNCATE') THEN 'T' END,
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'REFERENCES') THEN 'R' END,
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'TRIGGER') THEN 'G' END,
  CASE WHEN has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'MAINTAIN') THEN 'M' END), ' '
  ORDER BY t.tablename COLLATE "C")
FROM pg_tables t WHERE t.schemaname = 'public';
COMMIT;
