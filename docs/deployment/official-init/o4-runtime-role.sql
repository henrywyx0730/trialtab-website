-- O4.1 runtime role (connect as neondb_owner). Password comes only from the
-- TT_RUNTIME_PW environment variable; it never appears in arguments or files.
\set ON_ERROR_STOP on
\getenv rtpw TT_RUNTIME_PW
\if :{?rtpw}
\else
  \echo 'TT_RUNTIME_PW is not set'
  \quit
\endif
BEGIN;
CREATE ROLE trialtab_official_runtime_01 LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'rtpw';
\unset rtpw
GRANT CONNECT ON DATABASE neondb TO trialtab_official_runtime_01;
GRANT USAGE ON SCHEMA public TO trialtab_official_runtime_01;
\ir o4-grants.sql
COMMIT;
