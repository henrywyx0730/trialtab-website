-- TrialTab B.6.10b M4: real-PostgreSQL verification of the Persistent Beta
-- migration tool's new SQL, on the DISPOSABLE branch only:
--   project broad-water-07781056, branch br-small-butterfly-b8p5kh9q, neondb,
--   connected as neondb_owner.
-- Do not run this file against Persistent Beta; the tool itself runs these
-- queries there, read-only.
--
-- Generated from PB_QUERIES and ACL_RECOVERY_QUERIES with parameters inlined;
-- tests/postgresql-persistent-beta-migration.test.ts fails if they drift.
-- Read-only: REPEATABLE READ, READ ONLY, no transaction ID, ends with ROLLBACK.
-- Prints only names, counts, booleans and ACL text. Run only through
-- docs/testing/postgresql-persistent-beta-0002-readiness.md (M4 plan).

\set ON_ERROR_STOP on
\pset pager off

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SELECT pg_catalog.pg_current_xact_id_if_assigned() IS NULL AS no_transaction_id;

\echo '== V1. extras (event triggers, policies, RLS tables, publications, rules, user triggers, extensions)'
SELECT "kind", "name" FROM (
    SELECT 'event_trigger'::text AS "kind", "trigger"."evtname"::text AS "name"
    FROM "pg_catalog"."pg_event_trigger" AS "trigger"
    UNION ALL
    SELECT 'policy'::text, format('%s.%s', "class"."relname", "policy"."polname")
    FROM "pg_catalog"."pg_policy" AS "policy"
    JOIN "pg_catalog"."pg_class" AS "class" ON "class"."oid" = "policy"."polrelid"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public'
    UNION ALL
    SELECT 'row_security'::text, "class"."relname"::text
    FROM "pg_catalog"."pg_class" AS "class"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public' AND ("class"."relrowsecurity" OR "class"."relforcerowsecurity")
    UNION ALL
    SELECT 'publication'::text, "publication"."pubname"::text
    FROM "pg_catalog"."pg_publication" AS "publication"
    UNION ALL
    SELECT 'rule'::text, format('%s.%s', "rule"."tablename", "rule"."rulename")
    FROM "pg_catalog"."pg_rules" AS "rule" WHERE "rule"."schemaname" = 'public'
    UNION ALL
    SELECT 'trigger'::text, format('%s.%s', "class"."relname", "trigger"."tgname")
    FROM "pg_catalog"."pg_trigger" AS "trigger"
    JOIN "pg_catalog"."pg_class" AS "class" ON "class"."oid" = "trigger"."tgrelid"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public' AND NOT "trigger"."tgisinternal"
    UNION ALL
    SELECT 'extension'::text, "extension"."extname"::text
    FROM "pg_catalog"."pg_extension" AS "extension"
  ) AS "objects"
  ORDER BY "kind" COLLATE "C", "name" COLLATE "C";

\echo '== V2. memberships by role'
SELECT "membership"."role"::text AS "role", COUNT(*)::int AS "count"
  FROM "public"."TournamentMembership" AS "membership"
  GROUP BY "membership"."role"
  ORDER BY "membership"."role"::text COLLATE "C";

\echo '== V3. roleGrants backfill facts'
SELECT
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant") AS "grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentMembership") AS "memberships",
    (SELECT COUNT(*)::int
       FROM "public"."TournamentMembership" AS "membership"
       JOIN "public"."TournamentRoleGrant" AS "grant"
         ON "grant"."membershipId" = "membership"."id"
        AND "grant"."role" = "membership"."role"
        AND "grant"."id" = 'legacy:' || "membership"."id" || ':' || "membership"."role"::text
        AND "grant"."createdAt" = "membership"."createdAt") AS "exact_legacy_grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant" AS "grant"
       WHERE NOT EXISTS (SELECT 1 FROM "public"."TournamentMembership" AS "membership"
                         WHERE "membership"."id" = "grant"."membershipId")) AS "orphan_grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentMembership" AS "membership"
       WHERE NOT EXISTS (SELECT 1 FROM "public"."TournamentRoleGrant" AS "grant"
                         WHERE "grant"."membershipId" = "membership"."id")) AS "memberships_without_grant",
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant" WHERE "role"::text = 'ADMIN') AS "admin_grants",
    (SELECT COUNT(*)::int FROM "public"."TournamentRoleGrant" WHERE "role"::text <> 'ADMIN') AS "non_admin_grants",
    (SELECT COUNT(*)::int FROM (
       SELECT 1 FROM "public"."TournamentRoleGrant"
       GROUP BY "membershipId", "role" HAVING COUNT(*) > 1) AS "duplicates") AS "duplicate_grants";

\echo '== V4. activity (runtime role, owner role, own application_name)'
SELECT
    (COUNT(*) FILTER (WHERE "activity"."usename" = 'trialtab_beta_runtime_01'::name))::int AS "runtime_sessions",
    (COUNT(*) FILTER (WHERE "activity"."usename" = 'neondb_owner'::name
                        AND "activity"."application_name" IS DISTINCT FROM 'trialtab-pb-sql-verification'::text))::int AS "other_owner_sessions",
    (COUNT(*) FILTER (WHERE "activity"."usename" = 'neondb_owner'::name
                        AND "activity"."application_name" = 'trialtab-pb-sql-verification'::text))::int AS "own_tool_sessions",
    (COUNT(*) FILTER (WHERE "activity"."usename" IS DISTINCT FROM 'trialtab_beta_runtime_01'::name
                        AND "activity"."usename" IS DISTINCT FROM 'neondb_owner'::name))::int AS "other_sessions",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_prepared_xacts" AS "prepared"
       WHERE "prepared"."database" = current_database()) AS "prepared_transactions",
    (SELECT COUNT(*)::int FROM "pg_catalog"."pg_locks" AS "lock"
       WHERE "lock"."locktype" = 'advisory'
         AND "lock"."database" = (SELECT "oid" FROM "pg_catalog"."pg_database" WHERE "datname" = current_database())
    ) AS "advisory_locks"
  FROM "pg_catalog"."pg_stat_activity" AS "activity"
  WHERE "activity"."datname" = current_database() AND "activity"."pid" <> pg_catalog.pg_backend_pid();

\echo '== V5. otherAcls with the owner role (first use of this parameter value)'
SELECT "scope", "object", "acl" FROM (
    SELECT 'namespace'::text AS "scope", "namespace"."nspname"::text AS "object",
      COALESCE((
      SELECT string_agg("entry"."value", ',' ORDER BY "entry"."value" COLLATE "C")
      FROM (
        SELECT format('%s|%s|%s|%s',
          CASE WHEN "item"."grantee" = 0 THEN 'PUBLIC'
               ELSE pg_catalog.pg_get_userbyid("item"."grantee")::text END,
          pg_catalog.pg_get_userbyid("item"."grantor")::text,
          "item"."privilege_type",
          CASE WHEN "item"."is_grantable" THEN 'grantable' ELSE 'plain' END) AS "value"
        FROM pg_catalog.aclexplode(
          COALESCE("namespace"."nspacl", pg_catalog.acldefault('n'::"char", "namespace"."nspowner"))
        ) AS "item"
      ) AS "entry"
    ), '') AS "acl"
    FROM "pg_catalog"."pg_namespace" AS "namespace" WHERE "namespace"."nspname" = 'public'
    UNION ALL
    SELECT 'database'::text, "database"."datname"::text,
      COALESCE((
      SELECT string_agg("entry"."value", ',' ORDER BY "entry"."value" COLLATE "C")
      FROM (
        SELECT format('%s|%s|%s|%s',
          CASE WHEN "item"."grantee" = 0 THEN 'PUBLIC'
               ELSE pg_catalog.pg_get_userbyid("item"."grantee")::text END,
          pg_catalog.pg_get_userbyid("item"."grantor")::text,
          "item"."privilege_type",
          CASE WHEN "item"."is_grantable" THEN 'grantable' ELSE 'plain' END) AS "value"
        FROM pg_catalog.aclexplode(
          COALESCE("database"."datacl", pg_catalog.acldefault('d'::"char", "database"."datdba"))
        ) AS "item"
      ) AS "entry"
    ), '')
    FROM "pg_catalog"."pg_database" AS "database" WHERE "database"."datname" = current_database()
    UNION ALL
    SELECT 'default'::text,
      format('%s|%s|%s', pg_catalog.pg_get_userbyid("default"."defaclrole"),
        COALESCE("defaultNamespace"."nspname"::text, '*'), "default"."defaclobjtype"),
      COALESCE("default"."defaclacl"::text, '')
    FROM "pg_catalog"."pg_default_acl" AS "default"
    LEFT JOIN "pg_catalog"."pg_namespace" AS "defaultNamespace"
      ON "defaultNamespace"."oid" = "default"."defaclnamespace"
    UNION ALL
    SELECT 'column'::text, format('%s.%s', "class"."relname", "attribute"."attname"),
      "attribute"."attacl"::text
    FROM "pg_catalog"."pg_attribute" AS "attribute"
    JOIN "pg_catalog"."pg_class" AS "class" ON "class"."oid" = "attribute"."attrelid"
    JOIN "pg_catalog"."pg_namespace" AS "namespace" ON "namespace"."oid" = "class"."relnamespace"
    WHERE "namespace"."nspname" = 'public' AND "attribute"."attacl" IS NOT NULL
      AND "attribute"."attnum" > 0 AND NOT "attribute"."attisdropped"
    UNION ALL
    SELECT 'membership'::text,
      format('%s>%s', pg_catalog.pg_get_userbyid("member"."roleid"), pg_catalog.pg_get_userbyid("member"."member")),
      format('admin=%s,inherit=%s,set=%s,grantor=%s', "member"."admin_option", "member"."inherit_option",
        "member"."set_option", pg_catalog.pg_get_userbyid("member"."grantor"))
    FROM "pg_catalog"."pg_auth_members" AS "member"
    WHERE "member"."member" = (SELECT "oid" FROM "pg_catalog"."pg_roles" WHERE "rolname" = 'neondb_owner'::name)
       OR "member"."roleid" = (SELECT "oid" FROM "pg_catalog"."pg_roles" WHERE "rolname" = 'neondb_owner'::name)
  ) AS "entries"
  ORDER BY "scope" COLLATE "C", "object" COLLATE "C", "acl" COLLATE "C";

\echo '== V6. attributes with the owner role (first use of this parameter value)'
SELECT
    "role"."rolname"::text AS "role_name",
    "role"."rolcanlogin" AS "can_login",
    "role"."rolinherit" AS "inherit",
    "role"."rolsuper" AS "superuser",
    "role"."rolcreatedb" AS "create_database",
    "role"."rolcreaterole" AS "create_role",
    "role"."rolreplication" AS "replication",
    "role"."rolbypassrls" AS "bypass_rls",
    COALESCE((
      SELECT pg_catalog.pg_has_role("role"."oid", "admin"."oid", 'MEMBER')
      FROM "pg_catalog"."pg_roles" AS "admin" WHERE "admin"."rolname" = 'neon_superuser'
    ), FALSE) AS "neon_superuser_member",
    pg_catalog.has_database_privilege("role"."oid", current_database()::text, 'CONNECT') AS "database_connect",
    pg_catalog.has_database_privilege("role"."oid", current_database()::text, 'TEMPORARY') AS "database_temporary",
    pg_catalog.has_database_privilege("role"."oid", current_database()::text, 'CREATE') AS "database_create",
    pg_catalog.has_schema_privilege("role"."oid", 'public', 'USAGE') AS "schema_usage",
    pg_catalog.has_schema_privilege("role"."oid", 'public', 'CREATE') AS "schema_create"
  FROM "pg_catalog"."pg_roles" AS "role"
  WHERE "role"."rolname" = 'neondb_owner'::name;

\echo '== Z. still read-only and no transaction ID'
SELECT current_setting('transaction_read_only') AS transaction_read_only,
  pg_catalog.pg_current_xact_id_if_assigned() IS NULL AS no_transaction_id;

ROLLBACK;
\echo 'pb-sql-verification: END (read-only transaction rolled back)'
