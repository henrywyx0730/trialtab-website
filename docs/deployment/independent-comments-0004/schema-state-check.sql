-- Read-only. Shows which schema a database is really at, independent of what
-- _prisma_migrations records. Run it on each database (or Neon branch) before
-- any migration. It prints metadata and counts only; no participant data.
--
-- Connect with the branch's DIRECT (non-pooler) host and note that host: a
-- child branch inherits its parent's identity marker, so the host (endpoint)
-- is what tells branches apart.
--   Official:        project odd-cell-70703269,    branch br-wispy-thunder-bbzu6f4e, endpoint ep-sweet-sun-bboxi6jj
--   Persistent Beta: project broad-water-07781056, branch br-sweet-bonus-b8zw7grz,   endpoint ep-hidden-glade-b85kc0qk
--   (broad-water's DEFAULT branch is "main", br-steep-violet-b83z6msb: it is
--    Persistent Beta's parent, not Persistent Beta.)
BEGIN TRANSACTION READ ONLY;

SELECT current_database()::text AS database_name,
       current_user::text AS role_name,
       shobj_description(d.oid, 'pg_database')::text AS identity_marker,
       current_setting('server_version') AS server_version
FROM pg_database d
WHERE d.datname = current_database();

-- Recorded history (what Prisma believes).
SELECT migration_name, left(checksum, 12) AS checksum_prefix,
       finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back,
       applied_steps_count
FROM "_prisma_migrations"
ORDER BY started_at;

-- Actual schema (what is really there).
SELECT
  to_regclass('public."TournamentRoleGrant"') IS NOT NULL AS has_0002_tournament_role_grant,
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'TournamentIdentity'
            AND column_name = 'retiredAt') AS has_0003_retired_at,
  (SELECT is_nullable FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'Score' AND column_name = 'value') AS score_value_nullable_0004;

-- Catalog: 0001 = 23 / 51 / 30 / 17 / 38; 0002 and 0003 = 24 / 54 / 31 / 17 / 38.
SELECT
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations') AS tables,
  (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relname <> '_prisma_migrations') AS application_indexes,
  (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
   WHERE n.nspname = 'public' AND c.contype = 'f') AS foreign_keys,
  (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
   WHERE n.nspname = 'public' AND t.typtype = 'e') AS enums,
  (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
   WHERE n.nspname = 'public' AND c.contype = 'c') AS checks;

-- Runtime-role privileges on the tables these migrations and this release touch.
SELECT r.rolname AS runtime_role, t.table_name,
       has_table_privilege(r.oid, format('public.%I', t.table_name), 'SELECT') AS sel,
       has_table_privilege(r.oid, format('public.%I', t.table_name), 'INSERT') AS ins,
       has_table_privilege(r.oid, format('public.%I', t.table_name), 'UPDATE') AS upd,
       has_table_privilege(r.oid, format('public.%I', t.table_name), 'DELETE') AS del
FROM pg_roles r
CROSS JOIN (VALUES ('Score'), ('Judge'), ('TeamMember'), ('TournamentMembership'), ('TournamentRoleGrant')) t(table_name)
WHERE r.rolname LIKE 'trialtab\_%\_runtime\_%'
  AND to_regclass(format('public.%I', t.table_name)) IS NOT NULL
ORDER BY 1, 2;

-- Data volume (counts only).
SELECT
  (SELECT count(*) FROM "Tournament") AS tournaments,
  (SELECT count(*) FROM "Team") AS teams,
  (SELECT count(*) FROM "Pairing") AS pairings,
  (SELECT count(*) FROM "TournamentMembership") AS memberships,
  (SELECT count(*) FROM "TournamentIdentity") AS identities,
  (SELECT count(*) FROM "Ballot") AS ballots,
  (SELECT count(*) FROM "Score") AS scores;

ROLLBACK;
