-- TrialTab B.6.10 — Persistent Beta read-only migration-readiness audit.
--
-- Target: Neon project broad-water-07781056, branch br-sweet-bonus-b8zw7grz
-- (persistent-beta-20261103), database neondb, connected as neondb_owner.
-- Also usable unchanged on the pre-migration checkpoint branch, where the
-- inherited marker is expected to name br-sweet-bonus-b8zw7grz.
--
-- Read-only by construction: the connection sets
-- default_transaction_read_only=on, this file opens a REPEATABLE READ READ
-- ONLY transaction, and it ends with ROLLBACK. It prints only metadata:
-- names, counts, booleans, ACLs, migration checksums, and md5 fingerprints.
-- It never prints row values, credentials, hosts, or connection strings.
--
-- Run only through docs/testing/postgresql-persistent-beta-0002-readiness.md.

\set ON_ERROR_STOP on
\pset pager off
\pset null '(null)'

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;
-- Transaction-scoped settings only (SET LOCAL ends with the ROLLBACK below).
-- search_path is pinned so every unqualified name resolves to pg_catalog;
-- every application relation below is schema-qualified with public.
SET LOCAL search_path = pg_catalog;
SET LOCAL TimeZone = 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';
SET LOCAL IntervalStyle = 'postgres';
SET LOCAL extra_float_digits = 1;
SET LOCAL bytea_output = 'hex';
SET LOCAL statement_timeout = '30s';

\echo '== A. Session and identity'
SELECT
  current_database() AS database_name,
  current_user AS current_role_name,
  session_user AS session_role,
  current_setting('server_version_num')::int AS server_version_num,
  current_setting('transaction_read_only') AS transaction_read_only,
  pg_current_xact_id_if_assigned() IS NULL AS no_transaction_id;

SELECT
  shobj_description(d.oid, 'pg_database') =
    '{"kind":"trialtab.database.identity","version":1,"databaseName":"neondb","branchId":"br-sweet-bonus-b8zw7grz","dataPartition":"beta"}'
    AS marker_is_persistent_beta,
  shobj_description(d.oid, 'pg_database') AS identity_marker
FROM pg_database AS d
WHERE d.datname = current_database();

\echo '== B. Migration history (logs are never printed)'
SELECT
  migration_name,
  checksum,
  CASE migration_name
    WHEN '0001_complete_foundation'
      THEN checksum = '75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef'
    WHEN '0002_add_tournament_role_grants'
      THEN checksum = '144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e'
    ELSE false
  END AS checksum_matches_repository,
  finished_at IS NOT NULL AS finished,
  rolled_back_at IS NULL AS not_rolled_back,
  applied_steps_count
FROM public._prisma_migrations
ORDER BY started_at, migration_name;

\echo '== C. Catalog'
SELECT
  (SELECT count(*) FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations') AS application_tables,
  to_regclass('public."TournamentRoleGrant"') IS NULL AS role_grant_table_absent,
  (SELECT count(*) FROM pg_indexes
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations') AS application_indexes,
  (SELECT count(*) FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = '_prisma_migrations') AS migration_indexes,
  (SELECT count(*) FROM pg_constraint AS c JOIN pg_namespace AS n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.contype = 'f') AS foreign_keys,
  (SELECT count(*) FROM pg_constraint AS c JOIN pg_namespace AS n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.contype = 'f' AND NOT c.convalidated) AS unvalidated_foreign_keys,
  (SELECT count(*) FROM pg_type AS t JOIN pg_namespace AS n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typtype = 'e') AS enums,
  (SELECT count(*) FROM pg_constraint AS c JOIN pg_namespace AS n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.contype = 'c') AS checks,
  (SELECT count(*) FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'S') AS sequences,
  (SELECT count(*) FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm', 'f')) AS views_or_foreign_tables,
  (SELECT count(*) FROM pg_trigger AS g JOIN pg_class AS c ON c.oid = g.tgrelid
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND NOT g.tgisinternal) AS user_triggers,
  (SELECT string_agg(DISTINCT pg_get_userbyid(c.relowner), ',')
     FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')) AS table_owners;

SELECT string_agg(tablename::text, ',' ORDER BY tablename COLLATE "C") AS public_tables
FROM pg_tables
WHERE schemaname = 'public';

\echo '== D. Row counts and md5 fingerprints (row values are never printed)'
-- Builds one read-only SELECT over every public table and runs it with
-- psql gexec (no XML support needed). Each fingerprint is the md5 of the table's
-- rows rendered as text under the pinned settings above, sorted with the C
-- collation, so the same data always gives the same value.
SELECT
  'SELECT table_name, row_count, fingerprint FROM ('
  || string_agg(
       format(
         'SELECT %L::text AS table_name, count(*) AS row_count, '
         || 'md5(coalesce(string_agg(trialtab_row::text, chr(10) ORDER BY trialtab_row::text COLLATE "C"), %L)) AS fingerprint '
         || 'FROM public.%I AS trialtab_row',
         tablename, '', tablename),
       ' UNION ALL ' ORDER BY tablename COLLATE "C")
  || ') AS fingerprints ORDER BY table_name COLLATE "C"'
FROM pg_tables
WHERE schemaname = 'public'
\gexec

\echo '== E. Memberships, legacy roles, and the predicted 0002 backfill'
SELECT role::text AS membership_role, count(*) AS memberships
FROM public."TournamentMembership"
GROUP BY role
ORDER BY 1;

SELECT
  count(*) AS memberships,
  count(DISTINCT "tournamentId") AS tournaments_with_memberships,
  count(DISTINCT "userId") AS users_with_memberships,
  count(DISTINCT ('legacy:' || id || ':' || role::text)) AS predicted_distinct_grant_ids,
  sum(CASE WHEN NOT EXISTS (
    SELECT 1 FROM public."User" AS u WHERE u.id = m."userId") THEN 1 ELSE 0 END) AS memberships_without_user,
  sum(CASE WHEN NOT EXISTS (
    SELECT 1 FROM public."Tournament" AS t WHERE t.id = m."tournamentId") THEN 1 ELSE 0 END) AS memberships_without_tournament
FROM public."TournamentMembership" AS m;

SELECT role AS legacy_user_account_role, count(*) AS accounts
FROM public."UserAccount"
GROUP BY role
ORDER BY 1;

\echo '== F. Role attributes and memberships'
SELECT
  rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin,
  rolreplication, rolbypassrls, rolconnlimit, rolvaliduntil IS NULL AS no_expiry
FROM pg_roles
WHERE rolname IN ('neondb_owner', 'trialtab_beta_runtime_01')
ORDER BY rolname;

SELECT
  pg_get_userbyid(m.roleid) AS granted_role,
  pg_get_userbyid(m.member) AS member,
  m.admin_option, m.inherit_option, m.set_option,
  pg_get_userbyid(m.grantor) AS grantor
FROM pg_auth_members AS m
WHERE m.member IN (SELECT oid FROM pg_roles WHERE rolname IN ('neondb_owner', 'trialtab_beta_runtime_01'))
   OR m.roleid IN (SELECT oid FROM pg_roles WHERE rolname IN ('neondb_owner', 'trialtab_beta_runtime_01'))
ORDER BY 1, 2;

\echo '== G. Effective table privileges (owner and runtime)'
SELECT
  r.rolname AS role_name,
  c.relname AS table_name,
  concat_ws(',',
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'SELECT') THEN 'SELECT' END,
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'INSERT') THEN 'INSERT' END,
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'UPDATE') THEN 'UPDATE' END,
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'DELETE') THEN 'DELETE' END,
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'TRUNCATE') THEN 'TRUNCATE' END,
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'REFERENCES') THEN 'REFERENCES' END,
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'TRIGGER') THEN 'TRIGGER' END,
    CASE WHEN has_table_privilege(r.rolname, c.oid, 'MAINTAIN') THEN 'MAINTAIN' END
  ) AS privileges,
  has_any_column_privilege(r.rolname, c.oid, 'UPDATE') AS any_column_update,
  has_any_column_privilege(r.rolname, c.oid, 'REFERENCES') AS any_column_references
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
CROSS JOIN (VALUES ('neondb_owner'), ('trialtab_beta_runtime_01')) AS r(rolname)
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
ORDER BY r.rolname, c.relname COLLATE "C";

\echo '== G2. Runtime privileges versus the repository contract (pre-0002: 23 tables + _prisma_migrations)'
WITH contract(table_name, privileges) AS (VALUES
  ('ActivationCredential', 'SELECT,INSERT,UPDATE'),
  ('AdminBootstrapGrant', 'SELECT,INSERT,UPDATE'),
  ('AuthenticationChallenge', 'SELECT,INSERT,UPDATE'),
  ('AwardNomination', 'SELECT,INSERT,DELETE'),
  ('Ballot', 'SELECT,INSERT,UPDATE,DELETE'),
  ('BallotRevision', 'SELECT,INSERT'),
  ('InvitationDeliveryAttempt', 'SELECT,INSERT,UPDATE'),
  ('InvitationDeliveryProviderEvent', 'SELECT,INSERT'),
  ('Judge', 'SELECT,INSERT'),
  ('JudgeAssignment', 'SELECT,INSERT,UPDATE,DELETE'),
  ('JudgeConflict', 'SELECT'),
  ('Pairing', 'SELECT,INSERT,UPDATE,DELETE'),
  ('RoundRoleAssignment', 'SELECT,INSERT,DELETE'),
  ('Score', 'SELECT,INSERT,DELETE'),
  ('Session', 'SELECT,INSERT,UPDATE'),
  ('Team', 'SELECT,INSERT,UPDATE'),
  ('TeamMember', 'SELECT,INSERT'),
  ('Tournament', 'SELECT,INSERT'),
  ('TournamentIdentity', 'SELECT,INSERT,UPDATE'),
  ('TournamentMembership', 'SELECT,INSERT,DELETE'),
  ('TournamentRoleGrant', 'SELECT,INSERT,DELETE'),
  ('User', 'SELECT,INSERT'),
  ('UserAccount', 'SELECT'),
  ('UserEmail', 'SELECT,INSERT'),
  ('_prisma_migrations', '')
),
actual AS (
  SELECT
    c.relname::text AS table_name,
    concat_ws(',',
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'SELECT') THEN 'SELECT' END,
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'INSERT') THEN 'INSERT' END,
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'UPDATE') THEN 'UPDATE' END,
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'DELETE') THEN 'DELETE' END,
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'TRUNCATE') THEN 'TRUNCATE' END,
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'REFERENCES') THEN 'REFERENCES' END,
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'TRIGGER') THEN 'TRIGGER' END,
      CASE WHEN has_table_privilege('trialtab_beta_runtime_01', c.oid, 'MAINTAIN') THEN 'MAINTAIN' END
    ) AS privileges
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
)
SELECT
  count(*) FILTER (WHERE a.table_name IS NOT NULL AND k.table_name IS NOT NULL
                     AND a.privileges = k.privileges) AS tables_matching_contract,
  count(*) FILTER (WHERE a.table_name IS NOT NULL AND k.table_name IS NOT NULL
                     AND a.privileges <> k.privileges) AS tables_differing_from_contract,
  count(*) FILTER (WHERE a.table_name IS NULL) AS contract_tables_absent,
  count(*) FILTER (WHERE k.table_name IS NULL) AS tables_not_in_contract,
  string_agg(a.table_name, ',' ORDER BY a.table_name)
    FILTER (WHERE a.table_name IS NOT NULL AND k.table_name IS NOT NULL
              AND a.privileges <> k.privileges) AS differing_tables,
  string_agg(k.table_name, ',' ORDER BY k.table_name)
    FILTER (WHERE a.table_name IS NULL) AS absent_tables
FROM actual AS a
FULL JOIN contract AS k ON k.table_name = a.table_name;

\echo '== H. Database, schema, default, relation, and column ACLs'
SELECT
  has_database_privilege('trialtab_beta_runtime_01', current_database(), 'CONNECT') AS runtime_connect,
  has_database_privilege('trialtab_beta_runtime_01', current_database(), 'TEMPORARY') AS runtime_temporary,
  has_database_privilege('trialtab_beta_runtime_01', current_database(), 'CREATE') AS runtime_create_schema,
  has_schema_privilege('trialtab_beta_runtime_01', 'public', 'USAGE') AS runtime_schema_usage,
  has_schema_privilege('trialtab_beta_runtime_01', 'public', 'CREATE') AS runtime_schema_create;

SELECT scope, object_name, acl FROM (
  SELECT 'database' AS scope, datname::text AS object_name, coalesce(datacl::text, '(default)') AS acl
  FROM pg_database WHERE datname = current_database()
  UNION ALL
  SELECT 'schema', nspname::text, coalesce(nspacl::text, '(default)')
  FROM pg_namespace WHERE nspname = 'public'
  UNION ALL
  SELECT 'default:' || d.defaclobjtype::text,
         coalesce(n.nspname::text, '(all schemas)') || ' by ' || pg_get_userbyid(d.defaclrole),
         d.defaclacl::text
  FROM pg_default_acl AS d LEFT JOIN pg_namespace AS n ON n.oid = d.defaclnamespace
  UNION ALL
  SELECT 'relation', c.relname::text, coalesce(c.relacl::text, '(default)')
  FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
  UNION ALL
  SELECT 'column', c.relname::text || '.' || a.attname::text, a.attacl::text
  FROM pg_attribute AS a
  JOIN pg_class AS c ON c.oid = a.attrelid
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND a.attacl IS NOT NULL AND a.attnum > 0 AND NOT a.attisdropped
) AS acls
ORDER BY scope COLLATE "C", object_name COLLATE "C";

\echo '== I. Other sessions on this database (no addresses or query text)'
SELECT
  coalesce(usename::text, '(not visible)') AS role_name,
  coalesce(state, '(not visible)') AS state,
  count(*) AS sessions
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid()
GROUP BY 1, 2
ORDER BY 1, 2;

SELECT count(*) AS prepared_transactions
FROM pg_prepared_xacts
WHERE database = current_database();

\echo '== Z. Still read-only and no transaction ID'
SELECT
  current_setting('transaction_read_only') AS transaction_read_only,
  pg_current_xact_id_if_assigned() IS NULL AS no_transaction_id;

ROLLBACK;
\echo 'persistent-beta-audit: END (read-only transaction rolled back)'
