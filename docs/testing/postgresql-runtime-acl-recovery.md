# PostgreSQL Runtime ACL-Only Recovery (B.6.9)

`scripts/postgresql/runtime-acl-recovery.ts` repairs exactly one thing: the
`trialtab_beta_runtime_01` ACL entry on `"public"."TournamentRoleGrant"` on the
migration-acceptance child branch. It does not run migrations, re-apply 0002,
create fixtures, modify the identity marker, or touch any other ACL. Every
identifier is pinned in the script; environment variables can only confirm
the pinned values.

| Item | Pinned value |
| --- | --- |
| Project | `broad-water-07781056` |
| Branch | `br-small-butterfly-b8p5kh9q` |
| Parent (verified via Neon API) | `br-sweet-bonus-b8zw7grz` |
| Database / owner / runtime role | `neondb` / `neondb_owner` / `trialtab_beta_runtime_01` |
| 0001 checksum | `75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef` |
| 0002 checksum | `144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e` |
| Catalog | 24 application tables, 54 application indexes, 1 migration index, 31 FKs, 17 enums, 38 CHECKs |
| Role grants | exactly 4 |

The only write statements, issued in one transaction:

```sql
GRANT SELECT, INSERT, DELETE ON TABLE "public"."TournamentRoleGrant" TO "trialtab_beta_runtime_01";
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLE "public"."TournamentRoleGrant" FROM "trialtab_beta_runtime_01";
```

## Modes

| Mode | Writes | Purpose |
| --- | --- | --- |
| `preflight` | none (READ ONLY transaction) | Verify everything; write a baseline file |
| `rehearse` | GRANT/REVOKE, always rolled back | Prove the SQL and every check on the real server |
| `apply` | GRANT/REVOKE, committed only if every check passes | The repair |
| `postflight` | none (READ ONLY transaction) | Independent re-verification in a new process |

Every mode verifies, in order: the local migration file checksums, the Neon
branch (`id`, `project_id`, `parent_id`), the Neon endpoint (exact `id`,
`host`, `branch_id`, `project_id`, `type=read_write`), the session
(`current_user = session_user = neondb_owner`, PostgreSQL ≥ 17), and the
identity marker (child branch, `beta`).

The state snapshot covers: the catalog counts; `_prisma_migrations` (names,
checksums, finished, not rolled back); a count and md5 fingerprint for every
table's rows; the normalized ACL of every relation in `public`; the schema,
database, default, and column ACLs; the runtime role's memberships; the
complete effective matrix for both the runtime and owner roles (`SELECT`,
`INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN`,
plus any column-level grant); and the runtime role's attributes.

Inside the write transaction (`lock_timeout=5s`), the tool:

1. Re-reads the full state and requires it to equal the baseline.
2. Runs GRANT, then REVOKE.
3. Re-reads the full state and requires all of the following before commit:
   - `TournamentRoleGrant`: the runtime role has exactly `SELECT,INSERT,DELETE` and nothing else (no `MAINTAIN`, no column `UPDATE`/`REFERENCES`). Its ACL entries are exactly `trialtab_beta_runtime_01|neondb_owner|{DELETE,INSERT,SELECT}|plain`, so there is no grant option.
   - The other 23 tables and `_prisma_migrations` match the runtime-role contract.
   - Everything else is identical to the baseline.

   Any deviation throws, and the transaction rolls back.

## Terminal procedure

Use a **new Terminal tab** so no variable from the earlier acceptance run
(`TRIALTAB_MIGRATION_ACCEPTANCE_*`) is present. Node must be 24.21.0, and you
must have run `npm run prisma:generate` at least once.

```bash
cd "/Users/wuyuxian/Desktop/Mock Trial/trialtab-website"
```

```bash
mkdir -m 700 -p "$HOME/trialtab-acl-recovery"
```

Set the non-secret target values. Replace the endpoint ID and host with the
child branch's read-write endpoint from the Neon console. The host's first
label must equal the endpoint ID, and must not be the `-pooler` host.

```bash
export TRIALTAB_ACL_RECOVERY_PROJECT_ID=broad-water-07781056 TRIALTAB_ACL_RECOVERY_BRANCH_ID=br-small-butterfly-b8p5kh9q TRIALTAB_ACL_RECOVERY_PARENT_BRANCH_ID=br-sweet-bonus-b8zw7grz TRIALTAB_ACL_RECOVERY_DATABASE=neondb TRIALTAB_ACL_RECOVERY_OWNER_ROLE=neondb_owner TRIALTAB_ACL_RECOVERY_RUNTIME_ROLE=trialtab_beta_runtime_01 TRIALTAB_ACL_RECOVERY_ENDPOINT_ID='ep-REPLACE' TRIALTAB_ACL_RECOVERY_HOST='ep-REPLACE.REGION.aws.neon.tech'
```

Each command then prompts for the `neondb_owner` password and the Neon API
key with hidden input. Secrets are never accepted from environment variables;
any extra `TRIALTAB_ACL_RECOVERY_*` variable is rejected.

1. Preflight (read-only):

   ```bash
   node --import tsx scripts/postgresql/runtime-acl-recovery.ts preflight --baseline-out "$HOME/trialtab-acl-recovery/b69-baseline.json"
   ```

2. Rehearse (always rolls back). Type `REHEARSE ACL-ONLY br-small-butterfly-b8p5kh9q` when prompted:

   ```bash
   TRIALTAB_ACL_RECOVERY_CONFIRM='ACL-ONLY-REPAIR:trialtab_beta_runtime_01:TournamentRoleGrant@neondb@br-small-butterfly-b8p5kh9q' node --import tsx scripts/postgresql/runtime-acl-recovery.ts rehearse --baseline "$HOME/trialtab-acl-recovery/b69-baseline.json"
   ```

3. Apply. Type `APPLY ACL-ONLY br-small-butterfly-b8p5kh9q` when prompted:

   ```bash
   TRIALTAB_ACL_RECOVERY_CONFIRM='ACL-ONLY-REPAIR:trialtab_beta_runtime_01:TournamentRoleGrant@neondb@br-small-butterfly-b8p5kh9q' node --import tsx scripts/postgresql/runtime-acl-recovery.ts apply --baseline "$HOME/trialtab-acl-recovery/b69-baseline.json"
   ```

4. Independent postflight (read-only, new process):

   ```bash
   node --import tsx scripts/postgresql/runtime-acl-recovery.ts postflight --baseline "$HOME/trialtab-acl-recovery/b69-baseline.json"
   ```

Pass the confirmation only as a per-command prefix (never `export` it). The
read-only modes refuse to run when it is present. The baseline path must be
absolute and outside the repository.

The preflight never overwrites earlier evidence. If anything already exists
at the `--baseline-out` path (a file, a directory, or a dangling symlink), it
fails with `reason=baseline-output-exists` before it prompts for secrets or
contacts Neon or PostgreSQL. It also fails if the parent directory is missing
(`baseline-output-directory-missing`). To run preflight again, choose a new
file name.

If the `--baseline` file for `rehearse`, `apply`, or `postflight` is missing,
unreadable, or not valid JSON, the tool fails with
`stage=BASELINE_INVALID reason=baseline.unreadable` before any network
contact. The path and file contents are never printed.

## PASS / FAIL criteria

| Step | PASS | Stop and investigate on |
| --- | --- | --- |
| preflight | `acl-recovery: OUTCOME=PREFLIGHT_PASS`, `runtime_TournamentRoleGrant=(none)`, `role_grants=4`, exit 0 | any `FAIL` line, or `reason=already-repaired` |
| rehearse | `in_transaction_checks=PASS transaction=ROLLED BACK`, `OUTCOME=REHEARSAL_PASS`, exit 0 | any `FAIL` line |
| apply | `in_transaction_checks=PASS transaction=COMMITTED`, `OUTCOME=APPLY_PASS`, exit 0 | any `FAIL` line |
| postflight | `OUTCOME=POSTFLIGHT_PASS`, `runtime_TournamentRoleGrant=SELECT,INSERT,DELETE`, exit 0 | any `FAIL` line |

A failure prints only `stage=`, `reason=`, and `writes=`:

- `writes=none`: no write statement was sent.
- `writes=not-committed`: GRANT/REVOKE ran only inside a rolled-back transaction. The database is unchanged.
- `writes=unknown`: the commit acknowledgement was lost. Run `postflight` before anything else, and never re-run `apply` blindly.
- `writes=committed`: the repair committed, but the post-commit re-verification failed.

When a database read fails (as opposed to returning an unexpected state), the
stage is:

- `DATABASE_CONNECT_FAILED`: authentication, connectivity, or a socket timeout.
- `DATABASE_QUERY_FAILED`: the query itself failed.

The `*_MISMATCH` stages are reserved for queries that succeeded but returned a
state that differs from the expected one.

The reason is `<category>`, or `<category>:sqlstate-<SQLSTATE>` when
PostgreSQL supplied one. The SQLSTATE is read only from the Prisma `P2010`
error's `meta.driverAdapterError.cause.originalCode`; it is never inferred.
Categories:

| Category | Meaning |
| --- | --- |
| `permission-denied` | `42501` |
| `lock-unavailable` | `55P03`, `40P01` |
| `timeout` | `57014`, `25P03`, or a socket timeout |
| `authentication` | `28P01`, `28000`, Prisma `P1000` |
| `connectivity` | `08xxx`, `57P01`–`57P03`, network errors |
| `database-error` | any other SQLSTATE |
| `unexpected-error` | no SQLSTATE available |

Raw PostgreSQL messages, query text, paths, and connection strings are never
printed.

There are no retries. Do not re-run a failing step with changed inputs to
"get a pass". Report the exact `FAIL` line.

### Owner ACL warning

A harness version from before commit `7b87dc3` granted to and revoked from
`neondb_owner` instead of the runtime role. If preflight prints
`WARNING owner_TournamentRoleGrant_acl=degraded missing=…`, that run
removed those privileges from the owner's own ACL on `TournamentRoleGrant`.
This procedure reports that and verifies it is unchanged, but it never
repairs it. Restoring the owner ACL needs a separate, explicitly approved
step.

## Local verification

```bash
node --import tsx --test --test-concurrency=1 tests/postgresql-runtime-acl-recovery.test.ts
```

These synthetic tests use a fake transactional database and a fake Neon API.
No local PostgreSQL server was available, so the SQL itself is first executed
on a real server by `rehearse`, which always rolls back.
