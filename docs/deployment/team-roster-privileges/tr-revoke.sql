-- Team Roster privileges: rollback (connect as neondb_owner). Only if the Team Roster
-- release is withdrawn; the previous application never uses these privileges.
\set ON_ERROR_STOP on
BEGIN;
REVOKE UPDATE, DELETE ON TABLE "public"."TeamMember" FROM trialtab_official_runtime_01;
COMMIT;
\echo 'REVOKED: UPDATE, DELETE on "public"."TeamMember" for trialtab_official_runtime_01.'
