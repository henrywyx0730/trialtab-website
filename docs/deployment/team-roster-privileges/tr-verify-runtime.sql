-- Team Roster privileges: read-only verification (connect as trialtab_official_runtime_01).
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
BEGIN READ ONLY;
SELECT current_user || ' TeamMember=' || concat_ws('',
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'SELECT') THEN 'S' END,
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'INSERT') THEN 'I' END,
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'UPDATE') THEN 'U' END,
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'DELETE') THEN 'D' END,
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'TRUNCATE') THEN 'T' END,
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'REFERENCES') THEN 'R' END,
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'TRIGGER') THEN 'G' END,
  CASE WHEN has_table_privilege(current_user, 'public."TeamMember"', 'MAINTAIN') THEN 'M' END)
  || ' Team=' || concat_ws('',
  CASE WHEN has_table_privilege(current_user, 'public."Team"', 'SELECT') THEN 'S' END,
  CASE WHEN has_table_privilege(current_user, 'public."Team"', 'INSERT') THEN 'I' END,
  CASE WHEN has_table_privilege(current_user, 'public."Team"', 'UPDATE') THEN 'U' END,
  CASE WHEN has_table_privilege(current_user, 'public."Team"', 'DELETE') THEN 'D' END);
COMMIT;
