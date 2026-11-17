// Static regression checks for scripts/postgresql/persistent-beta-readonly-audit.sql.
// No database is contacted. The audit is checked against the committed 0001
// and 0002 migration SQL, the identity marker format, the runtime-role
// contract, and the reviewed ACL-recovery catalog expectations.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPostgresqlDatabaseIdentityComment } from "../lib/database/postgresql-database-identity";
import {
  ACL_RECOVERY_EXPECTED_CATALOG,
  ACL_RECOVERY_MIGRATIONS,
} from "../scripts/postgresql/runtime-acl-recovery";
import { POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002 as POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES } from "./support/postgresql-runtime-role-target";

const AUDIT = readFileSync("scripts/postgresql/persistent-beta-readonly-audit.sql", "utf8");
const RUNBOOK = readFileSync("docs/testing/postgresql-persistent-beta-0002-readiness.md", "utf8");
const MIGRATION_0001 = readFileSync(
  "prisma/postgresql/migrations/0001_complete_foundation/migration.sql",
  "utf8"
);
const MIGRATION_0002 = readFileSync(
  "prisma/postgresql/migrations/0002_add_tournament_role_grants/migration.sql",
  "utf8"
);

const lines = AUDIT.split("\n");
const metaLines = lines.filter((line) => line.startsWith("\\"));
// SQL text with comments removed (the audit uses full-line comments only).
const sqlText = lines
  .filter((line) => !line.startsWith("\\") && !line.trimStart().startsWith("--"))
  .join("\n");
// SQL text with string literals and quoted identifiers blanked out, so keyword
// checks only see SQL syntax.
const sqlSyntax = sqlText.replace(/'(?:[^']|'')*'/gu, "''").replace(/"(?:[^"]|"")*"/gu, '""');
// SQL text without string literals (quoted identifiers kept).
const sqlWithoutStrings = sqlText.replace(/'(?:[^']|'')*'/gu, "''");
// String literals of the generated fingerprint query (section D). They form
// dynamic SQL, so they are checked like SQL.
const fingerprintSection = AUDIT.slice(AUDIT.indexOf("\\echo '== D."), AUDIT.indexOf("\\gexec"))
  .split("\n")
  .filter((line) => !line.startsWith("\\") && !line.trimStart().startsWith("--"))
  .join("\n");
const generatedSqlLiterals = [...fingerprintSection.matchAll(/'((?:[^']|'')*)'/gu)].map(([, value]) =>
  value.replace(/''/gu, "'")
);

function statements() {
  // Statements end with ";" or with the \gexec meta-command.
  const parts: string[] = [];
  let current = "";
  for (const line of lines) {
    if (line.trimStart().startsWith("--")) continue;
    if (line === "\\gexec") {
      parts.push(current.trim());
      current = "";
      continue;
    }
    if (line.startsWith("\\")) continue;
    current += `${line}\n`;
    const blanked = current.replace(/'(?:[^']|'')*'/gu, "''");
    if (/;\s*$/u.test(blanked)) {
      parts.push(current.trim());
      current = "";
    }
  }
  assert.equal(current.trim(), "", "no unterminated statement");
  return parts.filter(Boolean);
}

type MigrationTable = { name: string; columns: Set<string> };

function migrationTables(sql: string): MigrationTable[] {
  return [...sql.matchAll(/^CREATE TABLE "([^"]+)" \(\n([\s\S]*?)\n\);/gmu)].map(([, name, body]) => ({
    name,
    columns: new Set([...body.matchAll(/^\s+"([^"]+)" /gmu)].map(([, column]) => column)),
  }));
}

const TABLES_0001 = migrationTables(MIGRATION_0001);
const TABLE_NAMES_0001 = new Set(TABLES_0001.map(({ name }) => name));
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const count = (sql: string, pattern: RegExp) => (sql.match(pattern) ?? []).length;

test("audit is one explicit READ ONLY transaction that always ends with ROLLBACK", () => {
  const all = statements();
  assert.match(all[0]!, /^BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;$/u);
  assert.equal(all.at(-1), "ROLLBACK;");
  assert.equal(all.filter((statement) => /^(ROLLBACK|COMMIT|END|ABORT)\b/iu.test(statement)).length, 1);
  for (const statement of all.slice(1, -1)) {
    assert.match(statement, /^(SET LOCAL |SELECT\b|WITH\b)/u, statement.slice(0, 60));
  }
  // Only transaction-scoped settings; never a session-level SET or RESET.
  assert.equal(count(sqlSyntax, /\bSET\s+(?!LOCAL\b)/giu), 0);
  assert.equal(count(sqlSyntax, /\bRESET\b/giu), 0);
  // The transaction-ID check runs first and last.
  assert.equal(count(sqlSyntax, /pg_current_xact_id_if_assigned\(\) IS NULL/gu), 2);
});

test("audit contains no write, DDL, locking, privilege, or side-effect operation", () => {
  const forbidden =
    /\b(INSERT|UPDATE|DELETE|MERGE|UPSERT|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE|COPY|VACUUM|ANALYZE|REINDEX|CLUSTER|REFRESH|LOCK|COMMENT|SECURITY|DO|CALL|LISTEN|NOTIFY|UNLISTEN|PREPARE|EXECUTE|DEALLOCATE|DISCARD|SAVEPOINT|RELEASE|INTO|TEMP|TEMPORARY|UNLOGGED|nextval|setval|set_config|pg_terminate_backend|pg_cancel_backend|pg_advisory\w*|lo_\w+|dblink\w*|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_reload_conf|pg_switch_wal|pg_create\w*|pg_drop\w*|txid_current|pg_current_xact_id)\b/iu;
  assert.doesNotMatch(sqlSyntax.replace(/pg_current_xact_id_if_assigned/gu, ""), forbidden);
  assert.doesNotMatch(sqlSyntax, /\bFOR\s+(UPDATE|NO\s+KEY|SHARE|KEY)\b/iu);
  // The fingerprint query is generated from string literals; check them too.
  assert.ok(generatedSqlLiterals.some((literal) => literal.includes("FROM public.%I AS trialtab_row")));
  for (const literal of generatedSqlLiterals) {
    assert.doesNotMatch(literal, forbidden, literal);
    assert.doesNotMatch(literal, /;/u, literal);
  }
  // psql meta-commands are limited to output formatting, echo, and \gexec.
  for (const meta of metaLines) {
    assert.match(meta, /^\\(set ON_ERROR_STOP on|pset pager off|pset null '\(null\)'|echo '[^']*'|gexec)$/u, meta);
  }
});

test("audit references only tables and columns that exist in the 0001 schema", () => {
  assert.equal(TABLES_0001.length, 23);
  const referencedTables = new Set(
    [...sqlText.matchAll(/\bpublic\.(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))/gu)].map(([, quoted, bare]) => quoted ?? bare)
  );
  for (const table of referencedTables) {
    if (table === "_prisma_migrations") continue;
    if (table === "TournamentRoleGrant") continue; // only via to_regclass(...) IS NULL
    assert.ok(TABLE_NAMES_0001.has(table), `unknown table ${table}`);
  }
  const columns = (name: string) => TABLES_0001.find((table) => table.name === name)!.columns;
  for (const column of ["id", "userId", "tournamentId", "role"]) {
    assert.ok(columns("TournamentMembership").has(column), column);
  }
  assert.ok(columns("User").has("id"));
  assert.ok(columns("Tournament").has("id"));
  assert.ok(columns("UserAccount").has("role"));
  // Every quoted identifier is a known table, a known 0001 column, or the C collation.
  const allColumns = new Set(TABLES_0001.flatMap(({ columns: set }) => [...set]));
  for (const [, identifier] of sqlWithoutStrings.matchAll(/"([^"]+)"/gu)) {
    assert.ok(
      identifier === "C" || TABLE_NAMES_0001.has(identifier) || identifier === "TournamentRoleGrant" || allColumns.has(identifier),
      `unknown identifier ${identifier}`
    );
  }
  // The fingerprint row alias can never be shadowed by a real column.
  assert.ok(!allColumns.has("trialtab_row"));
});

test("audit never selects a sensitive application column", () => {
  // Application columns may appear only in this allowlist. Everything else is
  // catalog metadata, counts, ACLs, or md5 fingerprints.
  const allowed = new Map([
    ["id", "membership/user/tournament keys, used only inside count(DISTINCT ...) and EXISTS"],
    ["role", "membership and legacy account role names, grouped and counted"],
    ["userId", "membership foreign key, counted only"],
    ["tournamentId", "membership foreign key, counted only"],
  ]);
  const catalogWords = new Set(["state", "database", "name"]);
  const applicationColumns = new Set(TABLES_0001.flatMap(({ columns }) => [...columns]));
  // Bare words that are not function calls (format(...), count(...) are functions).
  const words = new Set(
    [...sqlSyntax.matchAll(/([A-Za-z_][A-Za-z0-9_]*)(?!\s*\()/gu)].map(([, word]) => word)
  );
  const quoted = new Set([...sqlWithoutStrings.matchAll(/"([^"]+)"/gu)].map(([, identifier]) => identifier));
  for (const column of applicationColumns) {
    if (allowed.has(column)) continue;
    if (catalogWords.has(column) && !quoted.has(column)) continue; // pg_stat_activity.state etc.
    assert.ok(!words.has(column) && !quoted.has(column), `audit references application column ${column}`);
  }
  // The Prisma migration log text is never printed.
  assert.ok(!words.has("logs"));
});

test("migration checksums in the audit match the committed files and the reviewed pins", () => {
  const expected0001 = sha256(MIGRATION_0001);
  const expected0002 = sha256(MIGRATION_0002);
  assert.equal(expected0001, ACL_RECOVERY_MIGRATIONS[0]!.checksum);
  assert.equal(expected0002, ACL_RECOVERY_MIGRATIONS[1]!.checksum);
  assert.ok(AUDIT.includes(`WHEN '0001_complete_foundation'\n      THEN checksum = '${expected0001}'`));
  assert.ok(AUDIT.includes(`WHEN '0002_add_tournament_role_grants'\n      THEN checksum = '${expected0002}'`));
  assert.ok(RUNBOOK.includes(expected0001) && RUNBOOK.includes(expected0002));
});

test("the identity marker literal is exactly the canonical Persistent Beta marker", () => {
  const marker = createPostgresqlDatabaseIdentityComment({
    databaseName: "neondb",
    branchId: "br-sweet-bonus-b8zw7grz",
    dataPartition: "beta",
  });
  assert.ok(AUDIT.includes(`'${marker}'\n    AS marker_is_persistent_beta`));
  assert.ok(RUNBOOK.includes(marker));
});

test("expected catalog counts are derived from the 0001 and 0002 SQL", () => {
  const tables = (sql: string) => count(sql, /^CREATE TABLE /gmu);
  const indexes = (sql: string) => count(sql, /PRIMARY KEY/gu) + count(sql, /^CREATE (UNIQUE )?INDEX/gmu);
  const foreignKeys = (sql: string) => count(sql, /FOREIGN KEY/gu);
  const enums = (sql: string) => count(sql, /^CREATE TYPE .* AS ENUM/gmu);
  const checks = (sql: string) => count(sql, /\bCHECK\s*\(/gu);
  assert.equal(count(MIGRATION_0001, /CREATE DOMAIN|ADD CONSTRAINT [^\n]* UNIQUE/gu), 0);

  const before = {
    tables: tables(MIGRATION_0001),
    indexes: indexes(MIGRATION_0001),
    foreignKeys: foreignKeys(MIGRATION_0001),
    enums: enums(MIGRATION_0001),
    checks: checks(MIGRATION_0001),
  };
  assert.deepEqual(before, { tables: 23, indexes: 51, foreignKeys: 30, enums: 17, checks: 38 });

  // After 0002 the totals equal the counts verified on the disposable branch.
  assert.equal(before.indexes + indexes(MIGRATION_0002), ACL_RECOVERY_EXPECTED_CATALOG.application_index_count);
  assert.equal(before.foreignKeys + foreignKeys(MIGRATION_0002), ACL_RECOVERY_EXPECTED_CATALOG.foreign_key_count);
  assert.equal(before.enums + enums(MIGRATION_0002), ACL_RECOVERY_EXPECTED_CATALOG.enum_count);
  assert.equal(before.checks + checks(MIGRATION_0002), ACL_RECOVERY_EXPECTED_CATALOG.check_count);
  assert.equal(before.tables + tables(MIGRATION_0002), 24);
  assert.equal(count(MIGRATION_0002, /\b(GRANT|REVOKE)\b/gu), 0, "0002 itself grants nothing");

  // The audit counts exactly what the reviewed recovery tool counts.
  assert.match(AUDIT, /FROM pg_indexes\n\s+WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'\) AS application_indexes/u);
  assert.match(AUDIT, /c\.contype = 'f'\) AS foreign_keys/u);
  assert.match(AUDIT, /t\.typtype = 'e'\) AS enums/u);
  assert.match(AUDIT, /c\.contype = 'c'\) AS checks/u);
  for (const row of [
    "| Application tables | 23 | 24",
    "| Application indexes (incl. primary keys) | 51 | 54",
    "| Foreign keys | 30 | 31 |",
    "| Enums / CHECK constraints | 17 / 38 | 17 / 38 |",
  ]) {
    assert.ok(RUNBOOK.includes(row), row);
  }
});

test("runtime contract in the audit equals the repository runtime-role contract", () => {
  const values = new Map(
    [...AUDIT.matchAll(/^\s+\('([A-Za-z_]+)', '([A-Z,]*)'\),?$/gmu)].map(([, table, privileges]) => [table, privileges])
  );
  const expected = new Map<string, string>(
    Object.entries(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES).map(([table, privileges]) => [table, privileges.join(",")])
  );
  expected.set("_prisma_migrations", "");
  assert.deepEqual(values, expected);
  // The privilege string is built in contract order.
  assert.match(
    AUDIT,
    /'SELECT' END,\n\s+CASE WHEN has_table_privilege\('trialtab_beta_runtime_01', c\.oid, 'INSERT'\) THEN 'INSERT' END,\n\s+CASE WHEN has_table_privilege\('trialtab_beta_runtime_01', c\.oid, 'UPDATE'\) THEN 'UPDATE' END,\n\s+CASE WHEN has_table_privilege\('trialtab_beta_runtime_01', c\.oid, 'DELETE'\)/u
  );
  for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"]) {
    assert.ok(AUDIT.includes(`has_table_privilege(r.rolname, c.oid, '${privilege}')`), privilege);
  }
});

test("row fingerprints are deterministic and never print row values", () => {
  const settingsEnd = AUDIT.indexOf("\\echo '== A.");
  for (const setting of [
    "SET LOCAL search_path = pg_catalog;",
    "SET LOCAL TimeZone = 'UTC';",
    "SET LOCAL DateStyle = 'ISO, YMD';",
    "SET LOCAL IntervalStyle = 'postgres';",
    "SET LOCAL extra_float_digits = 1;",
    "SET LOCAL bytea_output = 'hex';",
  ]) {
    const index = AUDIT.indexOf(setting);
    assert.ok(index >= 0 && index < settingsEnd, setting);
  }
  const fingerprint = AUDIT.slice(AUDIT.indexOf("\\echo '== D."), AUDIT.indexOf("\\gexec"));
  assert.match(fingerprint, /string_agg\(trialtab_row::text, chr\(10\) ORDER BY trialtab_row::text COLLATE "C"\)/u);
  assert.match(fingerprint, /' UNION ALL ' ORDER BY tablename COLLATE "C"/u);
  assert.match(fingerprint, /FROM public\.%I AS trialtab_row/u);
  // Output columns are only the table name, the count, and the md5.
  assert.match(fingerprint, /'SELECT table_name, row_count, fingerprint FROM \('/u);
  assert.doesNotMatch(AUDIT, /query_to_xml|xpath/u);
});

test("runbook audit command is read-only, hidden-input, and never carries a secret", () => {
  assert.match(
    RUNBOOK,
    /psql "host=\S+ dbname=neondb user=neondb_owner sslmode=require options='-c default_transaction_read_only=on'" -X -W -v ON_ERROR_STOP=1 -f scripts\/postgresql\/persistent-beta-readonly-audit\.sql/u
  );
  assert.doesNotMatch(RUNBOOK, /password=|PGPASSWORD=|postgres(?:ql)?:\/\/[^\s`]*@/iu);
  // Commands the operator runs (fenced bash blocks) never use forbidden Vercel
  // subcommands and never pass a secret.
  const commands = [...RUNBOOK.matchAll(/```bash\n([\s\S]*?)```/gu)].map(([, body]) => body);
  assert.ok(commands.length > 0);
  for (const command of commands) {
    assert.doesNotMatch(command, /vercel\S*\s+(env\s+(run|pull)|deploy\b|--prod\b(?!.*\bls\b))/u, command);
    assert.doesNotMatch(command, /--secrets\b|PGPASSWORD|password=|-W\s*\S*@/u, command);
    if (command.includes("neon branches create")) assert.match(command, /--no-secrets/u);
    if (command.includes("vercel")) assert.match(command, /vercel@65\.11\.0 api "\/v\d+\//u);
  }
});
