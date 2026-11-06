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
| `preflight` | none (READ ONLY transaction, ended with ROLLBACK) | Verify everything; write a baseline file |
| `rehearse` | GRANT/REVOKE, always rolled back | Prove the SQL and every check on the real server |
| `apply` | GRANT/REVOKE, committed only if every check passes | The repair |
| `postflight` | none (READ ONLY transaction, ended with ROLLBACK) | Independent re-verification in a new process |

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

## Rollback safety

Prisma 7.8.0 ignores a failed `ROLLBACK`, and `@prisma/adapter-neon` then
returns the connection to its pool, possibly still inside the transaction.
A later transaction on that pool would continue the old one, and its COMMIT
would persist the uncommitted GRANT. The tool therefore never relies on
Prisma's own ROLLBACK and never reuses a pool that ran a write transaction:

- **Rehearse** ends its write transaction with an explicit `ROLLBACK` and
  requires its acknowledgement. It then destroys the Prisma client, adapter
  and pool, opens a **new, independent connection**, re-verifies the session
  and identity marker, and compares the full state with the baseline. Only
  then does it print `REHEARSAL PASS`. The log shows
  `write_connection=CLOSED verification_connection=NEW`.
- If the ROLLBACK fails or its acknowledgement is lost, rehearse stops with
  `stage=ROLLBACK_VERIFICATION_FAILED reason=rollback-unacknowledged
  writes=unknown`. It never prints PASS for an unconfirmed rollback. The
  connection is then closed, so the server aborts the transaction, but treat
  the outcome as unknown until you investigate.
- Only the tool's own rehearsal signal counts as the deliberate rollback. Any
  other error during rehearse is a failure.
- Every read-only state read (preflight, rehearse verification, post-commit
  verification, postflight) runs in a `READ ONLY` transaction, requires
  `pg_current_xact_id_if_assigned() IS NULL` before and after reading, and
  always ends with ROLLBACK, never COMMIT. An assigned transaction ID would
  mean the connection is still inside an earlier write transaction; the read
  fails with `read-only.transaction-id-assigned-before`, and its ROLLBACK
  discards that transaction.
- Apply re-verifies after COMMIT on a new connection, too.
- No write statement is ever retried.

**Rehearse PASS does not authorize apply.** Apply needs its own separate
confirmation token, its own typed phrase, and your decision.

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
| rehearse | `in_transaction_checks=PASS transaction=ROLLED BACK`, `write_connection=CLOSED verification_connection=NEW`, `OUTCOME=REHEARSAL_PASS`, exit 0 | any `FAIL` line |
| apply | `in_transaction_checks=PASS transaction=COMMITTED`, `OUTCOME=APPLY_PASS`, exit 0 | any `FAIL` line |
| postflight | `OUTCOME=POSTFLIGHT_PASS`, `runtime_TournamentRoleGrant=SELECT,INSERT,DELETE`, exit 0 | any `FAIL` line |

A failure prints only `stage=`, `reason=`, and `writes=`:

- `writes=none`: no write statement was sent.
- `writes=not-committed`: no COMMIT was ever sent. The write ran only inside a transaction that was rolled back, or aborted by the server when the tool closed the connection without reusing it. The database is unchanged.
- `writes=unknown`: apply lost the COMMIT acknowledgement, or rehearse could not confirm its ROLLBACK or its independent verification. The line ends with `action=read-only-investigation-required`. Follow *Investigating `writes=unknown`* below before anything else, and never re-run `rehearse` or `apply` blindly.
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

### Investigating `writes=unknown`

Use only read-only modes, in a new process, with the same tool (runtime or
owner) that reported it:

1. Run `postflight` with the original baseline. `POSTFLIGHT_PASS` means the
   repair is committed and nothing else changed. Stop there.
2. Otherwise run `preflight` into a **new** baseline file (for example
   `…-investigation-1.json`). `PREFLIGHT_PASS` means the exact pre-repair
   state still holds, so the write did not commit. Then compare the two
   baselines' states (nothing is printed except the verdict):

   ```bash
   node -e 'const s=(f)=>JSON.stringify(JSON.parse(require("fs").readFileSync(f,"utf8")).state);process.exit(s(process.argv[1])===s(process.argv[2])?0:1)' "ORIGINAL_BASELINE" "NEW_BASELINE" && echo STATE_IDENTICAL || echo STATE_DIFFERS
   ```

   `STATE_IDENTICAL` means the database is exactly as it was at the original
   preflight.
3. Report the `FAIL` lines and these results before deciding anything else.

### Owner ACL warning

A harness version from before commit `7b87dc3` granted to and revoked from
`neondb_owner` instead of the runtime role. If preflight prints
`WARNING owner_TournamentRoleGrant_acl=degraded missing=…`, that run
removed those privileges from the owner's own ACL on `TournamentRoleGrant`.
The runtime procedure reports that and verifies it is unchanged, but never
repairs it. The separate owner repair below restores it.

## Owner ACL repair

`scripts/postgresql/owner-acl-recovery.ts` runs the same tool with the owner
repair profile: same pinned target, Neon branch and endpoint checks, hidden
secret input, marker, migration, catalog and data checks, baseline, and
rehearse/apply/postflight modes.

### Root cause

Every migration-acceptance harness version before `7b87dc3` (`5300450`,
`c36d48b`, `c068b4b`) called `applyRuntimeGrantAcl(database, target.role)`
with `target.role = neondb_owner`. That ran:

```sql
GRANT SELECT, INSERT, DELETE ON "public"."TournamentRoleGrant" TO "neondb_owner";
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER ON "public"."TournamentRoleGrant" FROM "neondb_owner";
```

The owner's **ACL entry** on `TournamentRoleGrant` was left with only
`SELECT, INSERT, DELETE, MAINTAIN`. Its **effective** privileges still include
`UPDATE`, which comes from a role membership and not from the table ACL. On
the other 23 tables, the owner's ACL entry has all eight privileges.

So the direct grant lacks four privileges (`UPDATE, TRUNCATE, REFERENCES,
TRIGGER`), but only three are effectively missing. Owner preflight therefore
prints both of these lines, and both are expected:

```text
acl-recovery: owner_TournamentRoleGrant_acl_entry=SELECT,INSERT,DELETE,MAINTAIN
acl-recovery: WARNING owner_TournamentRoleGrant_acl=degraded missing=TRUNCATE,REFERENCES,TRIGGER (expected before the owner repair; this procedure restores it)
```

The `WARNING` lists effective privileges only. The `acl_entry` line shows
the direct grant.

The snapshot compares the runtime role's memberships, not the owner's, so it
does not record which membership gives the owner `UPDATE`. A table GRANT
cannot change role memberships.

### Repair

The only write statement is:

```sql
GRANT UPDATE, TRUNCATE, REFERENCES, TRIGGER ON TABLE "public"."TournamentRoleGrant" TO "neondb_owner";
```

This restores the owner's default ACL entry. The statement includes `UPDATE`
so the ACL matches every other table and doesn't depend on role membership.
There is no REVOKE, no grant option, and no runtime-role statement.

Preflight accepts **only** this exact pre-repair state:

- The runtime repair is already exact: `TournamentRoleGrant` is `SELECT, INSERT, DELETE`, and every other table matches the runtime-role contract.
- The `TournamentRoleGrant` ACL is explicit, and is exactly the owner entries `SELECT, INSERT, DELETE, MAINTAIN` plus the three runtime entries. There is no `PUBLIC` entry, no other grantee, and no grant option.
- The owner's effective privileges on `TournamentRoleGrant` are exactly `SELECT, INSERT, UPDATE, DELETE, MAINTAIN`, with column `REFERENCES` false.
- The owner holds all eight privileges, both effectively and in its ACL entry, on every other table.

Any other state fails with `PREFLIGHT_STATE_MISMATCH`, or with
`reason=already-repaired` if the owner entry is already complete.

Before COMMIT, inside the transaction, the tool requires all of the following:

- The ACL is exactly all eight owner entries plus the three runtime entries, all `plain`.
- The owner's effective privileges on `TournamentRoleGrant` are all eight, including all four column-level checks.
- The runtime role's privileges and ACL entries are byte-for-byte unchanged.
- Everything else is identical to the baseline: other relation ACLs, column, schema, database and default ACLs, the runtime role's memberships, migrations, marker, and every table fingerprint.

Any deviation rolls back. Rehearse always rolls back and is then verified on a new connection (see *Rollback safety*).

Owner baselines use a separate format (`trialtab.owner-acl-recovery.baseline`).
Neither tool accepts the other's baseline. The runtime baseline from the
runtime repair is no longer a valid comparison point after this repair,
because the owner entries change.

### Terminal procedure

Use a new Terminal tab and export the same target values as for the runtime
repair (see *Terminal procedure* above), with the real endpoint ID and direct
host. Each command prompts for the `neondb_owner` password and the Neon API key
with hidden input.

1. Preflight (read-only) into a **new** baseline file:

   ```bash
   node --import tsx scripts/postgresql/owner-acl-recovery.ts preflight --baseline-out "$HOME/trialtab-acl-recovery/b69-owner-baseline.json"
   ```

2. Rehearse (always rolls back). Type `REHEARSE OWNER-ACL br-small-butterfly-b8p5kh9q` when prompted:

   ```bash
   TRIALTAB_ACL_RECOVERY_CONFIRM='OWNER-ACL-REPAIR:neondb_owner:TournamentRoleGrant@neondb@br-small-butterfly-b8p5kh9q' node --import tsx scripts/postgresql/owner-acl-recovery.ts rehearse --baseline "$HOME/trialtab-acl-recovery/b69-owner-baseline.json"
   ```

3. Apply. Type `APPLY OWNER-ACL br-small-butterfly-b8p5kh9q` when prompted:

   ```bash
   TRIALTAB_ACL_RECOVERY_CONFIRM='OWNER-ACL-REPAIR:neondb_owner:TournamentRoleGrant@neondb@br-small-butterfly-b8p5kh9q' node --import tsx scripts/postgresql/owner-acl-recovery.ts apply --baseline "$HOME/trialtab-acl-recovery/b69-owner-baseline.json"
   ```

4. Fresh read-only postflight in a new process:

   ```bash
   node --import tsx scripts/postgresql/owner-acl-recovery.ts postflight --baseline "$HOME/trialtab-acl-recovery/b69-owner-baseline.json"
   ```

| Step | PASS (exit 0) | Stop on |
| --- | --- | --- |
| preflight | `OUTCOME=PREFLIGHT_PASS`, `runtime_TournamentRoleGrant=SELECT,INSERT,DELETE`, `owner_TournamentRoleGrant=SELECT,INSERT,UPDATE,DELETE,MAINTAIN`, `owner_TournamentRoleGrant_acl_entry=SELECT,INSERT,DELETE,MAINTAIN`, and the expected `WARNING … missing=TRUNCATE,REFERENCES,TRIGGER` | any `FAIL`, including `already-repaired` |
| rehearse | `in_transaction_checks=PASS transaction=ROLLED BACK`, `write_connection=CLOSED verification_connection=NEW`, `OUTCOME=REHEARSAL_PASS` | any `FAIL`; on `writes=unknown`, investigate read-only first |
| apply | `in_transaction_checks=PASS transaction=COMMITTED`, `OUTCOME=APPLY_PASS` | any `FAIL`; on `writes=unknown`, investigate read-only first |
| postflight | `OUTCOME=POSTFLIGHT_PASS`, `owner_TournamentRoleGrant=SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN`, `owner_TournamentRoleGrant_acl_entry=SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN`, no `WARNING` | any `FAIL` |

A rehearse PASS is evidence for review, not permission to apply.

The confirmation token and typed phrases differ from the runtime repair's, and
each tool rejects the other's.

## Local verification

```bash
node --import tsx --test --test-concurrency=1 tests/postgresql-runtime-acl-recovery.test.ts
```

The same file covers both the runtime and owner repair profiles. These synthetic tests use a fake Neon API and a fake database modelled on Prisma 7.8.0 and `@prisma/adapter-neon` 7.8.0: each connection is a separate client and pool, a failed ROLLBACK is swallowed and the connection is returned to the pool still inside its transaction, BEGIN inside an open transaction only warns, and closing the pool aborts open transactions.
No local PostgreSQL server was available, so the SQL itself is first executed
on a real server by `rehearse`, which always rolls back.
