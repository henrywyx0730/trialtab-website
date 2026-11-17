-- Team Roster privileges: read-only check (connect as neondb_owner). Run before
-- and after tr-grant.sql; both runs must agree on every line except privileges=.
-- Writes nothing: the whole check runs in one READ ONLY transaction.
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
BEGIN READ ONLY;

-- 1. The Official database (a Neon child branch inherits the same marker).
SELECT 'identity=' || CASE WHEN current_database() = 'neondb'
  AND shobj_description(d.oid, 'pg_database') = '{"kind":"trialtab.database.identity","version":1,"databaseName":"neondb","branchId":"br-wispy-thunder-bbzu6f4e","dataPartition":"official"}'
  THEN 'PASS' ELSE 'FAIL' END
FROM pg_database d WHERE d.datname = current_database();

-- 2. Migration history: an approved, finished, in-order prefix with reviewed checksums.
SELECT 'migrations=' || CASE WHEN observed IN (
    '0001_complete_foundation:75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef,0002_add_tournament_role_grants:144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e',
    '0001_complete_foundation:75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef,0002_add_tournament_role_grants:144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e,0003_add_judge_identity_retirement:8c88df226ba468f5b9128e431436b2e0c3798ffaaeac2a4b336639864a01cde1')
  AND unfinished = 0 THEN 'PASS ' ELSE 'FAIL ' END || replace(regexp_replace(observed, ':[0-9a-f]{64}', '', 'g'), ',', ' ')
FROM (SELECT
    string_agg(migration_name || ':' || checksum, ',' ORDER BY started_at, id) AS observed,
    count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL) AS unfinished
  FROM _prisma_migrations) m;

-- 3. The runtime role is still the restricted O4 role.
SELECT 'runtime_role=' || CASE WHEN r.rolcanlogin AND NOT r.rolinherit AND NOT r.rolsuper AND NOT r.rolcreatedb
  AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls
  AND NOT has_schema_privilege(r.rolname, 'public', 'CREATE')
  THEN 'PASS' ELSE 'FAIL' END
FROM pg_roles r WHERE r.rolname = 'trialtab_official_runtime_01';

-- 4. The runtime role's table privileges. PRE_GRANT and POST_GRANT differ only in
--    TeamMember (SI -> SIUD); Judge may be SI or SID depending on the Judge Deletion release.
WITH observed AS (
  SELECT string_agg(t.tablename || '=' || concat_ws('',
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'SELECT') THEN 'S' END,
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'INSERT') THEN 'I' END,
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'UPDATE') THEN 'U' END,
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'DELETE') THEN 'D' END,
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'TRUNCATE') THEN 'T' END,
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'REFERENCES') THEN 'R' END,
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'TRIGGER') THEN 'G' END,
    CASE WHEN has_table_privilege('trialtab_official_runtime_01', format('%I.%I', t.schemaname, t.tablename), 'MAINTAIN') THEN 'M' END), ' '
    ORDER BY t.tablename COLLATE "C") AS matrix
  FROM pg_tables t WHERE t.schemaname = 'public'
), expected AS (
  SELECT 'ActivationCredential=SIU AdminBootstrapGrant=SIU AuthenticationChallenge=SIU AwardNomination=SID Ballot=SIUD BallotRevision=SI InvitationDeliveryAttempt=SIU InvitationDeliveryProviderEvent=SI Judge=@J JudgeAssignment=SIUD JudgeConflict=S Pairing=SIUD RoundRoleAssignment=SID Score=SID Session=SIU Team=SIU TeamMember=@M Tournament=SI TournamentIdentity=SIU TournamentMembership=SID TournamentRoleGrant=SID User=SI UserAccount=S UserEmail=SI _prisma_migrations=' AS template
)
SELECT 'privileges=' || CASE
    WHEN o.matrix IN (replace(replace(e.template, '@J', 'SI'), '@M', 'SI'), replace(replace(e.template, '@J', 'SID'), '@M', 'SI')) THEN 'PRE_GRANT'
    WHEN o.matrix IN (replace(replace(e.template, '@J', 'SI'), '@M', 'SIUD'), replace(replace(e.template, '@J', 'SID'), '@M', 'SIUD')) THEN 'POST_GRANT'
    ELSE 'UNEXPECTED' END
  || ' TeamMember=' || substring(o.matrix from 'TeamMember=([A-Z]*)')
  || ' Judge=' || substring(o.matrix from 'Judge=([A-Z]*)')
  || ' Team=' || substring(o.matrix from ' Team=([A-Z]*)')
FROM observed o, expected e;

-- 5. Column-level grants on TeamMember would bypass the table-level contract; there must be none.
SELECT 'column_grants=' || CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL ' || count(*) END
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND table_name = 'TeamMember' AND grantee = 'trialtab_official_runtime_01'
  AND privilege_type IN ('UPDATE', 'INSERT', 'REFERENCES')
  AND NOT has_table_privilege('trialtab_official_runtime_01', 'public."TeamMember"', privilege_type);

-- 6. Data fingerprints: the grant must not change any row.
SELECT 'teams=' || count(*) || ' ' || md5(coalesce(string_agg(row_to_json(t)::text, '|' ORDER BY t.id), '')) FROM "public"."Team" t;
SELECT 'team_members=' || count(*) || ' ' || md5(coalesce(string_agg(row_to_json(m)::text, '|' ORDER BY m.id), '')) FROM "public"."TeamMember" m;
SELECT 'pairings=' || count(*) || ' ' || md5(coalesce(string_agg(row_to_json(p)::text, '|' ORDER BY p.id), '')) FROM "public"."Pairing" p;
SELECT 'round_roles=' || count(*) || ' ' || md5(coalesce(string_agg(row_to_json(r)::text, '|' ORDER BY r.id), '')) FROM "public"."RoundRoleAssignment" r;
COMMIT;
