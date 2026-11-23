# PostgreSQL Migration Registry (G1)

`scripts/postgresql/migration-registry.ts` is the single reviewed, ordered, checksum-pinned list of the PostgreSQL migrations TrialTab tooling may accept. It currently approves exactly (0003 approved locally on 2026-11-14; not applied to any remote database):

| # | Migration | sha256 of `migration.sql` | Tables introduced | Catalog after (tables / indexes / FKs / enums / CHECKs) |
| --- | --- | --- | --- | --- |
| 1 | `0001_complete_foundation` | `75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef` | 23 foundation tables | 23 / 51 / 30 / 17 / 38 |
| 2 | `0002_add_tournament_role_grants` | `144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e` | `TournamentRoleGrant` | 24 / 54 / 31 / 17 / 38 |
| 3 | `0003_add_judge_identity_retirement` | `8c88df226ba468f5b9128e431436b2e0c3798ffaaeac2a4b336639864a01cde1` | none (alters `TournamentIdentity`) | 24 / 54 / 31 / 17 / 38 |
| 4 | `0004_allow_draft_score_without_value` | `1a808604370912fd360ed5cd88919a2b715bb851cb2d90b9ed68aa7a1265e79b` | none (alters `Score`) | 24 / 54 / 31 / 17 / 38 |
| 5 | `0005_add_user_passwords` | `eab6bad61128d66faae7b24b521a66015a59132209f5b05529b7c6d58aa731d9` | `UserPassword` | 25 / 55 / 32 / 17 / 39 |

`0003` adds the nullable `TournamentIdentity.retiredAt` and `retiredJudgeName` columns and replaces `TournamentIdentity_type_target_check` so that an unclaimed JUDGE identity may lose its Judge target only while retired. It supports ADMIN Judge deletion with audit retention (see `docs/deployment/judge-deletion-0003-release.md`). The catalog totals are unchanged because the CHECK is replaced, not added. Only `0001` must introduce tables; later migrations may alter existing ones.

`0004` drops `NOT NULL` on `Score.value` so a Judge draft can keep a Comment before its score is entered (value `NULL`, never zero). It is metadata-only: no row is rewritten and no table, index, foreign key, enum or CHECK changes, so the catalog totals and runtime grants are unchanged. Submission and every ADMIN path still require all scores (enforced by the Ballot lifecycle). Apply it only through `npm run db:migrate:postgresql`, before deploying the code that writes `NULL` values.

**Single-purpose tools after 0003 (explicit decision):** the Persistent Beta 0002 runner, the runtime ACL recovery, the 0001 → 0002 acceptance harness and the read-only Persistent Beta audit all stay pinned to 0002. `PB_INTEGRITY_DIGESTS` was deliberately **not** re-pinned, so the 0002 runner refuses any checkout that contains `0003` (`LOCAL_MIGRATION_MISMATCH reason=migration-directories`, before any network call). These tools use the frozen `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002` map. The live runtime contract `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES` adds `DELETE` on `Judge` (0003) and `UPDATE, DELETE` on `TeamMember` (Team Roster management, a grant with no migration; see `docs/deployment/team-roster-privileges/README.md`). Apply `0003` only through `npm run db:migrate:postgresql`.

`0005` adds the optional `UserPassword` table (one Argon2id PHC hash per User, a CHECK that refuses anything that is not an Argon2id PHC string, and a `RESTRICT` foreign key to `User`). It is additive: no existing row or table changes, and accounts without a password keep signing in with email codes. The live runtime contract gains `SELECT, INSERT, UPDATE` on `UserPassword` (never `DELETE`); that grant must be applied together with the migration. Apply it only through `npm run db:migrate:postgresql`, before deploying the code that reads the table.

## Fail-closed guarantees

- **Local directory** (`assertLocalPostgresqlMigrationsApproved`): `prisma/postgresql/migrations` must contain exactly the approved migrations, each holding only `migration.sql` with the reviewed checksum, plus `migration_lock.toml`.
  - A numbered directory that is not approved, such as an unreviewed `0003_*`, is refused with `UNAPPROVED_MIGRATION`.
  - Edited SQL is refused with `CHECKSUM_MISMATCH`.
  - Missing items are refused with `MISSING_MIGRATION`.
  - Stray files and symbolic links are refused with `UNEXPECTED_ENTRY`; links are never followed.
- **Applied history** (`assertAppliedPostgresqlMigrations`): `_prisma_migrations`, read in `started_at, id` order, must be exactly the approved prefix: finished, not rolled back, with matching checksums. Unknown rows, reordering, duplicates, failed rows and rolled-back rows are refused.
- **Registry integrity:** the module refuses to load unless the registry is well formed. That means numbering contiguous from 0001, canonical names, 64-hex checksums, no table introduced twice, and table counts consistent with the catalog.
- **Guarded deploy** (`npm run db:migrate:postgresql` → `scripts/postgresql/migrate-deploy.ts`):
  1. Verifies the local directory **before any connection**.
  2. Verifies the target identity.
  3. Requires the applied history to be an approved prefix.
  4. Runs `prisma migrate deploy`.
  5. Re-verifies the target and requires the history to be **exactly** the approved list.

  A registry failure prints only its allowlisted code and a migration name.

## What derives from the registry

| Consumer | Pins | Scope |
| --- | --- | --- |
| `scripts/postgresql/runtime-acl-recovery.ts` | `ACL_RECOVERY_MIGRATIONS`, `ACL_RECOVERY_EXPECTED_CATALOG` | Fixed to **0002 by name** |
| `scripts/postgresql/persistent-beta-migration.ts` | `PB_MIGRATION_ENTRIES`, `PB_PRE_CATALOG` (0001), `PB_POST_CATALOG` (0002) | Fixed to **0001 → 0002** |
| `scripts/postgresql/migration-acceptance.ts` | `EXPECTED_PRE_MIGRATION_TABLES`, `NEW_MIGRATION_TABLE`, migration-name checks | Fixed to **0001 → 0002** |
| `scripts/postgresql/migrate-deploy.ts` | Local and applied-history checks | Latest approved |
| `tests/support/postgresql-test-baseline.ts` | Expected migration names and checksums, history order | Latest approved |
| `tests/support/postgresql-concurrency-harness.ts` | Disposable catalog counts | Latest approved |

The single-purpose operator tools never reference the latest entry, so approving a new migration cannot widen what they accept. A test enforces this.

`scripts/postgresql/persistent-beta-readonly-audit.sql` keeps its literal checksum `CASE` (SQL cannot import the registry). `tests/postgresql-migration-registry.test.ts` fails if that block differs from the approved 0001/0002 entries.

## Approving a future migration (for example 0003)

Do this only in a separately approved change. Until then, the existing protections refuse a `0003` directory everywhere.

1. Add the reviewed `migration.sql`, and a registry entry with its checksum, introduced tables and verified cumulative catalog counts.
2. Add the new tables to `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES` and `POSTGRESQL_APPLICATION_TABLES`. The registry tests require all three lists to agree.
3. Re-pin the reviewed digest of `scripts/postgresql/migration-registry.ts` in `PB_INTEGRITY_DIGESTS` and in the Persistent Beta test literals.
4. Decide explicitly whether any single-purpose tool should move beyond 0002; by default none do.
5. Add the new checksum to the read-only audit `CASE` block (and runbook), and validate on a disposable PostgreSQL 17 database.

## Reviewed integrity pins changed by G1

`PB_INTEGRITY_DIGESTS` pins the files that decide what `migrate deploy` runs. G1 deliberately re-pinned two entries:

| File | Before | After |
| --- | --- | --- |
| `scripts/postgresql/migrate-deploy.ts` | `aa494fb7bfce3090cf6b582b2d661f5027ac43f74be1a571516974c90d575fcf` | `a32829c4ab77ba5fd11701d8525227cc596f3ebf89b6068d23113d5925a82c14` |
| `scripts/postgresql/migration-registry.ts` | (new) | `6bd2537b85312acccdd976729a4bd1893ca2235447a227a03c42c3d411c58a26` |

## Operator files outside the repository (`~/trialtab-b610`)

These were inspected by file name and pattern only; none were modified.

- `pb-baseline.json`, `pb-baseline-freeze.json` and `audit-persistent-beta-pre.txt` record the 0001 checksum. That value is unchanged, so **no update is required for G1**.
- No operator file references `migrate-deploy.ts`, its digest, `persistent-beta-migration.ts`, `runtime-acl-recovery.ts` or `migration-acceptance.ts`.
- **Required later (with an approved 0003):**
  - any operator runbook that applies or audits migrations must expect the new checksum;
  - the Persistent Beta runner's re-pinned integrity digests must be the reviewed ones;
  - a new pre-0003 Neon checkpoint is needed, created only with authorization; `br-misty-feather-b89fp502` stays preserved.

## 0003_add_user_passwords (approved locally, not deployed)

Additive only: one new table, `UserPassword` (`userId` primary key and FK to `User` with
`ON DELETE RESTRICT`, an Argon2id PHC `passwordHash` guarded by
`UserPassword_passwordHash_format_check`, timestamps). No existing table, row, enum, or index
changes. The matching SQLite migration is `prisma/migrations/20261114000000_add_user_passwords`.

Local verification on a disposable PostgreSQL 17.11 cluster (scratch data directory, loopback only):

- 0001 -> 0002 -> 0003 applied in order; the catalog after 0001 and 0002 reproduced the registry
  values exactly, and after 0003 measured 25 tables / 55 indexes / 32 FKs / 17 enums / 39 CHECKs.
- `prisma migrate diff` from the migrated database to `prisma/postgresql/schema.prisma`: empty.
- Rollback-only probes: a second row per user, a plaintext hash, an orphan row, and deleting a
  `User` that has a password are each rejected; nothing remained after `ROLLBACK`.

Procedure steps as applied:

1. Registry entry added with its checksum, introduced table and verified cumulative counts.
2. `UserPassword: SELECT, INSERT, UPDATE` added to `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES`
   and to `POSTGRESQL_APPLICATION_TABLES` (no DELETE: the runtime never removes passwords).
3. `PB_INTEGRITY_DIGESTS` was **not** re-pinned. The Persistent Beta runner remains a 0002-only
   tool: it refuses this checkout (`LOCAL_MIGRATION_MISMATCH migration-directories`) and can only
   run from a reviewed pre-0003 checkout whose files still match the existing pins.
4. No single-purpose tool moves beyond 0002. The Persistent Beta runner and the runtime ACL
   recovery now read `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002`, the frozen 0002
   matrix, so the new table cannot widen what they accept.
5. The read-only audit `CASE` block is unchanged; it audits the 0002 transition and its test
   pins it to the approved entries through 0002.

Before Official production uses passwords, a separately authorized step must apply 0003 through
the guarded `npm run db:migrate:postgresql` and then grant the Official runtime role exactly
`SELECT, INSERT, UPDATE` on `"public"."UserPassword"` (new tables are not covered by existing
grants), verified by the runtime-role privilege contract.
