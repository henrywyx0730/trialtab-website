import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  APPLIED_POSTGRESQL_MIGRATIONS_QUERY,
  APPROVED_POSTGRESQL_MIGRATIONS,
  LATEST_APPROVED_POSTGRESQL_MIGRATION,
  POSTGRESQL_MIGRATIONS_DIRECTORY,
  PostgresqlMigrationRegistryError,
  approvedPostgresqlApplicationTablesThrough,
  approvedPostgresqlMigration,
  approvedPostgresqlMigrationsThrough,
  assertAppliedPostgresqlMigrations,
  assertLocalPostgresqlMigrationsApproved,
  assertPostgresqlMigrationRegistry,
  inspectLocalPostgresqlMigrations,
  type ApprovedPostgresqlMigration,
  type AppliedPostgresqlMigration,
  type PostgresqlMigrationRegistryErrorCode,
} from "../scripts/postgresql/migration-registry";
import {
  ACL_RECOVERY_EXPECTED_CATALOG,
  ACL_RECOVERY_MIGRATIONS,
  ACL_RECOVERY_TARGET,
} from "../scripts/postgresql/runtime-acl-recovery";
import {
  PB_MIGRATION_ENTRIES,
  PB_MIGRATION_NAME,
  PB_POST_CATALOG,
  PB_PRE_CATALOG,
  PB_TARGET,
} from "../scripts/postgresql/persistent-beta-migration";
import {
  EXPECTED_POST_MIGRATION_TABLES,
  EXPECTED_PRE_MIGRATION_TABLES,
  NEW_MIGRATION_TABLE,
} from "../scripts/postgresql/migration-acceptance";
import { POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES } from "./support/postgresql-runtime-role-target";
import {
  POSTGRESQL_APPLICATION_TABLES,
  expectedPostgresqlMigrationChecksums,
} from "./support/postgresql-test-baseline";

const CHECKSUM_0001 = "75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef";
const CHECKSUM_0002 = "144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e";
const CHECKSUM_0003 = "8c88df226ba468f5b9128e431436b2e0c3798ffaaeac2a4b336639864a01cde1";
const CHECKSUM_0004 = "1a808604370912fd360ed5cd88919a2b715bb851cb2d90b9ed68aa7a1265e79b";
const CHECKSUM_0005 = "eab6bad61128d66faae7b24b521a66015a59132209f5b05529b7c6d58aa731d9";
const CHECKSUM_0006 = "b5828d856f6ddaabf2b1ae6a7db64fb4d1516f8fe83e20dcc875ebd5fdb1a478";
const CHECKSUM_0007 = "921599fb98f3a5a3f31f9e7ab44dc9b170404a655ff424bfd3fef8bd47309616";
const CHECKSUM_0008 = "40f7b6e1c575d8f6a2e8531ba7b2668aa381f42bdf225f9be3fbd2a9e195a49e";
const TABLES_0001 = [
  "Tournament", "User", "Session", "UserEmail", "AuthenticationChallenge",
  "AdminBootstrapGrant", "TournamentMembership", "TournamentIdentity",
  "ActivationCredential", "InvitationDeliveryAttempt", "InvitationDeliveryProviderEvent",
  "Team", "Pairing", "Ballot", "BallotRevision", "Score", "Judge", "JudgeConflict",
  "TeamMember", "RoundRoleAssignment", "JudgeAssignment", "AwardNomination", "UserAccount",
];

const sql = (name: string) =>
  readFileSync(join(POSTGRESQL_MIGRATIONS_DIRECTORY, name, "migration.sql"), "utf8");
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

function expectRegistryError(code: PostgresqlMigrationRegistryErrorCode, action: () => unknown, detail?: string) {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof PostgresqlMigrationRegistryError, String(error));
    assert.equal(error.code, code);
    if (detail !== undefined) assert.equal(error.detail, detail);
    return true;
  });
}

// ---------------------------------------------------------------------------
// The reviewed history is exactly 0001, 0002, and the alter-only 0003 and 0004
// ---------------------------------------------------------------------------

test("the registry is exactly the reviewed 0001 through 0006 history", () => {
  assert.deepEqual(
    APPROVED_POSTGRESQL_MIGRATIONS.map((migration) => ({ ...migration, introducedTables: [...migration.introducedTables], catalogAfter: { ...migration.catalogAfter } })),
    [
      {
        name: "0001_complete_foundation",
        checksum: CHECKSUM_0001,
        introducedTables: TABLES_0001,
        catalogAfter: { tables: 23, application_index_count: 51, foreign_key_count: 30, enum_count: 17, check_count: 38 },
      },
      {
        name: "0002_add_tournament_role_grants",
        checksum: CHECKSUM_0002,
        introducedTables: ["TournamentRoleGrant"],
        catalogAfter: { tables: 24, application_index_count: 54, foreign_key_count: 31, enum_count: 17, check_count: 38 },
      },
      {
        // Two nullable TournamentIdentity columns and a replacement of the
        // existing type/target CHECK: the catalog totals are unchanged.
        name: "0003_add_judge_identity_retirement",
        checksum: CHECKSUM_0003,
        introducedTables: [],
        catalogAfter: { tables: 24, application_index_count: 54, foreign_key_count: 31, enum_count: 17, check_count: 38 },
      },
      {
        // Drops NOT NULL on Score.value: the catalog totals are unchanged.
        name: "0004_allow_draft_score_without_value",
        checksum: CHECKSUM_0004,
        introducedTables: [],
        catalogAfter: { tables: 24, application_index_count: 54, foreign_key_count: 31, enum_count: 17, check_count: 38 },
      },
      {
        // Adds the UserPassword table: one table, its primary key, one foreign key
        // to User, and one CHECK.
        name: "0005_add_user_passwords",
        checksum: CHECKSUM_0005,
        introducedTables: ["UserPassword"],
        catalogAfter: { tables: 25, application_index_count: 55, foreign_key_count: 32, enum_count: 17, check_count: 39 },
      },
      {
        name: "0006_add_tournament_registrations",
        checksum: CHECKSUM_0006,
        introducedTables: ["RegistrationForm", "RegistrationSubmission"],
        catalogAfter: { tables: 27, application_index_count: 62, foreign_key_count: 35, enum_count: 19, check_count: 42 },
      },
      {
        name: "0007_add_tournament_status",
        checksum: CHECKSUM_0007,
        introducedTables: [],
        catalogAfter: { tables: 27, application_index_count: 62, foreign_key_count: 35, enum_count: 20, check_count: 42 },
      },
      {
        name: "0008_add_registration_participant_details",
        checksum: CHECKSUM_0008,
        introducedTables: [],
        catalogAfter: { tables: 27, application_index_count: 62, foreign_key_count: 35, enum_count: 20, check_count: 42 },
      },
    ]
  );
  assert.equal(LATEST_APPROVED_POSTGRESQL_MIGRATION.name, "0008_add_registration_participant_details");
  assert.ok(Object.isFrozen(APPROVED_POSTGRESQL_MIGRATIONS));
  for (const migration of APPROVED_POSTGRESQL_MIGRATIONS) {
    assert.ok(Object.isFrozen(migration));
    assert.ok(Object.isFrozen(migration.introducedTables));
    assert.ok(Object.isFrozen(migration.catalogAfter));
  }
});

test("registry checksums are the committed migration.sql digests and the repository passes", () => {
  for (const migration of APPROVED_POSTGRESQL_MIGRATIONS) {
    assert.equal(sha256(readFileSync(join(POSTGRESQL_MIGRATIONS_DIRECTORY, migration.name, "migration.sql"))), migration.checksum);
  }
  const local = inspectLocalPostgresqlMigrations();
  assert.doesNotThrow(() => assertLocalPostgresqlMigrationsApproved(local));
  // Deterministic and idempotent.
  assert.deepEqual(inspectLocalPostgresqlMigrations(), local);
  assert.doesNotThrow(() => assertLocalPostgresqlMigrationsApproved(local));
  assert.deepEqual([...expectedPostgresqlMigrationChecksums().entries()], [
    ["0001_complete_foundation", CHECKSUM_0001],
    ["0002_add_tournament_role_grants", CHECKSUM_0002],
    ["0003_add_judge_identity_retirement", CHECKSUM_0003],
    ["0004_allow_draft_score_without_value", CHECKSUM_0004],
    ["0005_add_user_passwords", CHECKSUM_0005],
    ["0006_add_tournament_registrations", CHECKSUM_0006],
    ["0007_add_tournament_status", CHECKSUM_0007],
    ["0008_add_registration_participant_details", CHECKSUM_0008],
  ]);
});

test("registry tables and catalog totals are derived from the committed SQL", () => {
  const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;
  const delta = (text: string) => ({
    tables: count(text, /^CREATE TABLE /gmu),
    application_index_count: count(text, /PRIMARY KEY/gu) + count(text, /^CREATE (UNIQUE )?INDEX/gmu),
    foreign_key_count: count(text, /FOREIGN KEY/gu),
    enum_count: count(text, /^CREATE TYPE .* AS ENUM/gmu),
    // A replaced CHECK (DROP CONSTRAINT "..._check" then ADD) nets zero.
    check_count:
      count(text, /\bCHECK\s*\(/gu) - count(text, /DROP CONSTRAINT "[^"]+_check"/gu),
  });
  const totals = { tables: 0, application_index_count: 0, foreign_key_count: 0, enum_count: 0, check_count: 0 };
  for (const migration of APPROVED_POSTGRESQL_MIGRATIONS) {
    const text = sql(migration.name);
    const created = [...text.matchAll(/^CREATE TABLE "([^"]+)"/gmu)].map(([, name]) => name);
    assert.deepEqual(created, [...migration.introducedTables], migration.name);
    for (const [key, value] of Object.entries(delta(text))) totals[key as keyof typeof totals] += value;
    assert.deepEqual({ ...migration.catalogAfter }, totals, migration.name);
  }
});

test("every application table is covered by the registry, the runtime ACL map, and the test baseline", () => {
  const registered = [...approvedPostgresqlApplicationTablesThrough(LATEST_APPROVED_POSTGRESQL_MIGRATION.name)].sort();
  assert.deepEqual(registered, [...POSTGRESQL_APPLICATION_TABLES].sort());
  assert.deepEqual(registered, Object.keys(POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES).sort());
});

// ---------------------------------------------------------------------------
// Derived pins in the single-purpose tools are unchanged and stay on 0002
// ---------------------------------------------------------------------------

test("derived tool pins are byte-identical to the previous literals", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ACL_RECOVERY_MIGRATIONS)), [
    { name: "0001_complete_foundation", checksum: CHECKSUM_0001 },
    { name: "0002_add_tournament_role_grants", checksum: CHECKSUM_0002 },
  ]);
  assert.ok(Object.isFrozen(ACL_RECOVERY_MIGRATIONS) && ACL_RECOVERY_MIGRATIONS.every(Object.isFrozen));
  const catalog = { application_index_count: 54, migration_index_count: 1, foreign_key_count: 31, enum_count: 17, check_count: 38 };
  assert.equal(JSON.stringify(ACL_RECOVERY_EXPECTED_CATALOG), JSON.stringify(catalog));
  assert.ok(Object.isFrozen(ACL_RECOVERY_EXPECTED_CATALOG));
  assert.equal(JSON.stringify(PB_POST_CATALOG), JSON.stringify(catalog));
  assert.equal(
    JSON.stringify(PB_PRE_CATALOG),
    JSON.stringify({ application_index_count: 51, migration_index_count: 1, foreign_key_count: 30, enum_count: 17, check_count: 38 })
  );
  assert.ok(Object.isFrozen(PB_PRE_CATALOG));
  assert.equal(PB_MIGRATION_NAME, "0002_add_tournament_role_grants");
  assert.deepEqual([...PB_MIGRATION_ENTRIES], [
    "0001_complete_foundation/migration.sql",
    "0002_add_tournament_role_grants/migration.sql",
    "migration_lock.toml",
  ]);
  assert.ok(Object.isFrozen(PB_MIGRATION_ENTRIES));
  assert.deepEqual([...EXPECTED_PRE_MIGRATION_TABLES], TABLES_0001);
  assert.deepEqual([...EXPECTED_POST_MIGRATION_TABLES], [...TABLES_0001, "TournamentRoleGrant"]);
  assert.ok(Object.isFrozen(EXPECTED_PRE_MIGRATION_TABLES) && Object.isFrozen(EXPECTED_POST_MIGRATION_TABLES));
  assert.equal(NEW_MIGRATION_TABLE, "TournamentRoleGrant");
  assert.equal(PB_TARGET.table, NEW_MIGRATION_TABLE);
  assert.equal(ACL_RECOVERY_TARGET.table, NEW_MIGRATION_TABLE);
});

test("single-purpose tools reference 0002 by name, never the latest entry", () => {
  const sources = {
    acl: readFileSync("scripts/postgresql/runtime-acl-recovery.ts", "utf8"),
    pb: readFileSync("scripts/postgresql/persistent-beta-migration.ts", "utf8"),
    acceptance: readFileSync("scripts/postgresql/migration-acceptance.ts", "utf8"),
  };
  for (const [tool, source] of Object.entries(sources)) {
    assert.doesNotMatch(source, /LATEST_APPROVED_POSTGRESQL_MIGRATION/u, tool);
    assert.doesNotMatch(source, /APPROVED_POSTGRESQL_MIGRATIONS\b/u, tool);
  }
  assert.match(sources.acl, /const ACL_RECOVERY_MIGRATION_STATE = "0002_add_tournament_role_grants";/u);
  assert.match(sources.acl, /approvedPostgresqlMigrationsThrough\(ACL_RECOVERY_MIGRATION_STATE\)/u);
  assert.match(sources.pb, /approvedPostgresqlMigrationsThrough\(PB_MIGRATION_NAME\)/u);
  assert.match(sources.acceptance, /approvedPostgresqlMigration\("0001_complete_foundation"\)/u);
  assert.match(sources.acceptance, /approvedPostgresqlMigration\("0002_add_tournament_role_grants"\)/u);
});

test("registry lookups fail closed for unknown migrations", () => {
  expectRegistryError("UNKNOWN_MIGRATION", () => approvedPostgresqlMigration("0004_add_official_roster_witnesses"), "0004_add_official_roster_witnesses");
  expectRegistryError("UNKNOWN_MIGRATION", () => approvedPostgresqlMigrationsThrough("0004_add_official_roster_witnesses"));
  expectRegistryError("UNKNOWN_MIGRATION", () => approvedPostgresqlApplicationTablesThrough("missing"));
  assert.deepEqual(approvedPostgresqlMigrationsThrough("0001_complete_foundation").map(({ name }) => name), ["0001_complete_foundation"]);
});

test("a malformed registry refuses to load", () => {
  const base = APPROVED_POSTGRESQL_MIGRATIONS.map((migration) => ({
    ...migration,
    introducedTables: [...migration.introducedTables],
    catalogAfter: { ...migration.catalogAfter },
  }));
  const broken = (edit: (copy: ApprovedPostgresqlMigration[]) => ApprovedPostgresqlMigration[]) =>
    () => assertPostgresqlMigrationRegistry(edit(structuredClone(base)));
  expectRegistryError("INVALID_REGISTRY", broken(() => []));
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [copy[1]!]), "name.0");
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [copy[0]!, { ...copy[1]!, name: "0003_skipped_number" }]), "name.1");
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [copy[0]!, { ...copy[1]!, name: "0002_Bad-Name" }]), "name.1");
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [{ ...copy[0]!, checksum: "ABC" }, copy[1]!]));
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [copy[0]!, { ...copy[1]!, introducedTables: ["Tournament"] }]));
  // Only the foundation must create tables; later migrations (0003) may only
  // alter existing ones, which the unmodified base below proves.
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [{ ...copy[0]!, introducedTables: [] }, ...copy.slice(1)]), "tables.0001_complete_foundation");
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [copy[0]!, { ...copy[1]!, catalogAfter: { ...copy[1]!.catalogAfter, tables: 25 } }]));
  expectRegistryError("INVALID_REGISTRY", broken((copy) => [copy[0]!, { ...copy[1]!, catalogAfter: { ...copy[1]!.catalogAfter, foreign_key_count: 1 } }]));
  assert.doesNotThrow(() => assertPostgresqlMigrationRegistry(base));
});

// ---------------------------------------------------------------------------
// Local migration directory: fail closed
// ---------------------------------------------------------------------------

function scratchRepository(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), "trialtab-migration-registry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(POSTGRESQL_MIGRATIONS_DIRECTORY, join(root, POSTGRESQL_MIGRATIONS_DIRECTORY), { recursive: true });
  return { root, migrations: join(root, POSTGRESQL_MIGRATIONS_DIRECTORY) };
}

test("the local directory check refuses an unapproved 0004 and every other drift", (t) => {
  const cases: Array<[string, (migrations: string) => void, PostgresqlMigrationRegistryErrorCode, string]> = [
    ["unapproved 0004", (m) => { mkdirSync(join(m, "0004_add_official_roster_witnesses")); writeFileSync(join(m, "0004_add_official_roster_witnesses", "migration.sql"), "SELECT 1;\n"); }, "UNAPPROVED_MIGRATION", "0004_add_official_roster_witnesses"],
    ["empty 0004 directory", (m) => { mkdirSync(join(m, "0004_pending")); }, "UNAPPROVED_MIGRATION", "0004_pending"],
    ["missing 0003", (m) => { rmSync(join(m, "0003_add_judge_identity_retirement"), { recursive: true }); }, "MISSING_MIGRATION", "0003_add_judge_identity_retirement"],
    ["edited 0003", (m) => { writeFileSync(join(m, "0003_add_judge_identity_retirement", "migration.sql"), `${sql("0003_add_judge_identity_retirement")}\n-- edit\n`); }, "CHECKSUM_MISMATCH", "0003_add_judge_identity_retirement"],
    ["missing 0005", (m) => { rmSync(join(m, "0005_add_user_passwords"), { recursive: true }); }, "MISSING_MIGRATION", "0005_add_user_passwords"],
    ["edited 0005", (m) => { writeFileSync(join(m, "0005_add_user_passwords", "migration.sql"), `${sql("0005_add_user_passwords")}\n-- edit\n`); }, "CHECKSUM_MISMATCH", "0005_add_user_passwords"],
    ["missing 0002", (m) => { rmSync(join(m, "0002_add_tournament_role_grants"), { recursive: true }); }, "MISSING_MIGRATION", "0002_add_tournament_role_grants"],
    ["edited 0002", (m) => { writeFileSync(join(m, "0002_add_tournament_role_grants", "migration.sql"), `${sql("0002_add_tournament_role_grants")}\n-- edit\n`); }, "CHECKSUM_MISMATCH", "0002_add_tournament_role_grants"],
    ["edited 0001", (m) => { writeFileSync(join(m, "0001_complete_foundation", "migration.sql"), " "); }, "CHECKSUM_MISMATCH", "0001_complete_foundation"],
    ["missing migration.sql", (m) => { unlinkSync(join(m, "0001_complete_foundation", "migration.sql")); }, "UNEXPECTED_ENTRY", "0001_complete_foundation"],
    ["extra file in a migration", (m) => { writeFileSync(join(m, "0001_complete_foundation", "notes.txt"), "x"); }, "UNEXPECTED_ENTRY", "0001_complete_foundation"],
    ["stray top-level file", (m) => { writeFileSync(join(m, "notes.txt"), "x"); }, "UNEXPECTED_ENTRY", "notes.txt"],
    ["unnumbered directory", (m) => { mkdirSync(join(m, "drafts")); }, "UNEXPECTED_ENTRY", "drafts"],
    ["missing migration lock", (m) => { unlinkSync(join(m, "migration_lock.toml")); }, "MISSING_MIGRATION", "migration_lock.toml"],
  ];
  for (const [label, edit, code, detail] of cases) {
    const { root, migrations } = scratchRepository(t);
    assert.doesNotThrow(() => assertLocalPostgresqlMigrationsApproved(inspectLocalPostgresqlMigrations(root)), `${label}: clean copy passes`);
    edit(migrations);
    expectRegistryError(code, () => assertLocalPostgresqlMigrationsApproved(inspectLocalPostgresqlMigrations(root)), detail);
  }
});

test("symbolic links in the migrations directory are refused without being followed", (t) => {
  const { root, migrations } = scratchRepository(t);
  const elsewhere = mkdtempSync(join(tmpdir(), "trialtab-migration-elsewhere-"));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  symlinkSync(elsewhere, join(migrations, "0003_linked"));
  expectRegistryError("UNEXPECTED_ENTRY", () => inspectLocalPostgresqlMigrations(root), "0003_linked");

  const second = scratchRepository(t);
  const sqlPath = join(second.migrations, "0002_add_tournament_role_grants", "migration.sql");
  const copy = join(elsewhere, "migration.sql");
  cpSync(sqlPath, copy);
  unlinkSync(sqlPath);
  symlinkSync(copy, sqlPath);
  expectRegistryError("UNEXPECTED_ENTRY", () => inspectLocalPostgresqlMigrations(second.root), "0002_add_tournament_role_grants/migration.sql");
});

test("a narrower approval scope rejects later directories", (t) => {
  const { root } = scratchRepository(t);
  expectRegistryError(
    "UNAPPROVED_MIGRATION",
    () => assertLocalPostgresqlMigrationsApproved(inspectLocalPostgresqlMigrations(root), "0001_complete_foundation"),
    "0002_add_tournament_role_grants"
  );
});

// ---------------------------------------------------------------------------
// Applied history: exact ordered prefix of the registry
// ---------------------------------------------------------------------------

const applied = (name: string, checksum: string, overrides: Partial<AppliedPostgresqlMigration> = {}): AppliedPostgresqlMigration => ({
  migration_name: name,
  checksum,
  finished_at: new Date("2026-11-01T00:00:00Z"),
  rolled_back_at: null,
  ...overrides,
});
const ROW_0001 = applied("0001_complete_foundation", CHECKSUM_0001);
const ROW_0002 = applied("0002_add_tournament_role_grants", CHECKSUM_0002);
const ROW_0003 = applied("0003_add_judge_identity_retirement", CHECKSUM_0003);
const ROW_0004 = applied("0004_allow_draft_score_without_value", CHECKSUM_0004);
const ROW_0005 = applied("0005_add_user_passwords", CHECKSUM_0005);
const ROW_0006 = applied("0006_add_tournament_registrations", CHECKSUM_0006);
const ROW_0007 = applied("0007_add_tournament_status", CHECKSUM_0007);
const ROW_0008 = applied("0008_add_registration_participant_details", CHECKSUM_0008);

test("applied history must be exactly the approved prefix, in order", () => {
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006, ROW_0007, ROW_0008]));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006, ROW_0007], { through: "0007_add_tournament_status" }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006], { through: "0006_add_tournament_registrations" }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005], { through: "0005_add_user_passwords" }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004], { through: "0004_allow_draft_score_without_value" }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003], { through: "0003_add_judge_identity_retirement" }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002], { through: "0002_add_tournament_role_grants" }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001], { through: "0001_complete_foundation" }));
  // Pre-deploy: a database that is behind is an approved prefix (Official and
  // Persistent Beta are at 0002 until 0003 is deployed).
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([], { exact: false }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001], { exact: false }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002], { exact: false }));
  // Official and Persistent Beta are at 0003 until 0004 is deployed.
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003], { exact: false }));
  // Official and Persistent Beta are at 0004 until 0005 is deployed.
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004], { exact: false }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005], { exact: false }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006], { exact: false }));
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006, ROW_0007], { exact: false }));
  // Idempotent.
  assert.doesNotThrow(() => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006, ROW_0007, ROW_0008]));

  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006, ROW_0007]), "0008_add_registration_participant_details");
  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006]), "0007_add_tournament_status");
  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005]), "0006_add_tournament_registrations");
  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004]), "0005_add_user_passwords");

  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003]), "0004_allow_draft_score_without_value");
  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002]), "0003_add_judge_identity_retirement");
  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001]), "0002_add_tournament_role_grants");
  expectRegistryError("MISSING_MIGRATION", () => assertAppliedPostgresqlMigrations([]), "0001_complete_foundation");
  expectRegistryError("UNAPPROVED_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, ROW_0004, ROW_0005, ROW_0006, ROW_0007, ROW_0008, applied("0009_add_official_roster_witnesses", "a".repeat(64))]), "0009_add_official_roster_witnesses");
  expectRegistryError("UNAPPROVED_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003, applied("0004_x", "a".repeat(64))], { exact: false }), "0004_x");
  expectRegistryError("UNAPPROVED_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, applied("0003_other", CHECKSUM_0003)]), "0003_other");
  expectRegistryError("CHECKSUM_MISMATCH", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, { ...ROW_0003, checksum: "c".repeat(64) }]), "0003_add_judge_identity_retirement");
  expectRegistryError("UNAPPROVED_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, applied("0002_other", CHECKSUM_0002)]), "0002_other");
  expectRegistryError("UNAPPROVED_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002], { through: "0001_complete_foundation" }), "0002_add_tournament_role_grants");
  expectRegistryError("UNAPPROVED_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0003], { through: "0002_add_tournament_role_grants" }), "0003_add_judge_identity_retirement");
  expectRegistryError("MIGRATION_ORDER_MISMATCH", () => assertAppliedPostgresqlMigrations([ROW_0002, ROW_0001]), "0002_add_tournament_role_grants");
  expectRegistryError("MIGRATION_ORDER_MISMATCH", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0001]), "0001_complete_foundation");
  expectRegistryError("MIGRATION_ORDER_MISMATCH", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0002, ROW_0002]));
  expectRegistryError("MIGRATION_ORDER_MISMATCH", () => assertAppliedPostgresqlMigrations([ROW_0001, ROW_0003, ROW_0002]));
  expectRegistryError("CHECKSUM_MISMATCH", () => assertAppliedPostgresqlMigrations([ROW_0001, { ...ROW_0002, checksum: "b".repeat(64) }]), "0002_add_tournament_role_grants");
  expectRegistryError("MIGRATION_NOT_FINISHED", () => assertAppliedPostgresqlMigrations([ROW_0001, { ...ROW_0002, finished_at: null }], { exact: false }), "0002_add_tournament_role_grants");
  expectRegistryError("MIGRATION_ROLLED_BACK", () => assertAppliedPostgresqlMigrations([ROW_0001, { ...ROW_0002, rolled_back_at: new Date() }]), "0002_add_tournament_role_grants");
  expectRegistryError("UNKNOWN_MIGRATION", () => assertAppliedPostgresqlMigrations([ROW_0001], { through: "0004_add_official_roster_witnesses" }));
});

test("the applied-history query is read-only and deterministically ordered", () => {
  assert.match(APPLIED_POSTGRESQL_MIGRATIONS_QUERY, /^\s*SELECT\b/u);
  assert.doesNotMatch(APPLIED_POSTGRESQL_MIGRATIONS_QUERY, /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|GRANT|TRUNCATE)\b/iu);
  assert.match(APPLIED_POSTGRESQL_MIGRATIONS_QUERY, /ORDER BY "started_at" ASC, "id" ASC/u);
  assert.doesNotMatch(APPLIED_POSTGRESQL_MIGRATIONS_QUERY, /\blogs\b/u);
});

// ---------------------------------------------------------------------------
// Consumers
// ---------------------------------------------------------------------------

test("the read-only Persistent Beta audit pins exactly the approved checksums and nothing else", () => {
  const audit = readFileSync("scripts/postgresql/persistent-beta-readonly-audit.sql", "utf8");
  const block = /CASE migration_name\n([\s\S]*?)\n\s*ELSE false\n\s*END AS checksum_matches_repository/u.exec(audit);
  assert.ok(block, "checksum CASE block present with ELSE false");
  const pinned = [...block[1]!.matchAll(/WHEN '([^']+)'\n\s*THEN checksum = '([0-9a-f]{64})'/gu)].map(([, name, checksum]) => ({ name, checksum }));
  assert.deepEqual(pinned, approvedPostgresqlMigrationsThrough("0002_add_tournament_role_grants").map(({ name, checksum }) => ({ name, checksum })));
});

test("the guarded deploy verifies the registry before connecting and the exact history after Prisma", () => {
  const source = readFileSync("scripts/postgresql/migrate-deploy.ts", "utf8");
  const body = source.slice(source.indexOf("async function runMigration()"));
  const order = [
    "assertLocalPostgresqlMigrationsApproved(inspectLocalPostgresqlMigrations())",
    "resolvePostgresqlMigrationTarget(process.env)",
    "await verifyTarget(database, target)",
    "await verifyAppliedHistory(database, false)",
    '"migrate",',
    "await verifyTarget(verification, target)",
    "await verifyAppliedHistory(verification, true)",
  ].map((marker) => {
    const index = body.indexOf(marker);
    assert.ok(index >= 0, marker);
    return index;
  });
  assert.deepEqual([...order].sort((a, b) => a - b), order, "checks run in fail-closed order");
  assert.match(source, /APPLIED_POSTGRESQL_MIGRATIONS_QUERY/u);
  // Registry errors print only their allowlisted code and migration name.
  assert.match(source, /error instanceof PostgresqlMigrationRegistryError/u);
  assert.doesNotMatch(source, /console\.(log|error)/u);
});
