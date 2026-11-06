# Persistent Beta 0001 → 0002 Migration Readiness (B.6.10)

Status: **preparation only.** Nothing in this document has been run against
Persistent Beta. Every remote step below needs its own explicit authorization.

| Item | Value |
| --- | --- |
| Neon project | `broad-water-07781056` |
| Target branch | `br-sweet-bonus-b8zw7grz` (`persistent-beta-20261103`) |
| Target's parent | `br-steep-violet-b83z6msb` |
| Known child | `br-small-butterfly-b8p5kh9q` (disposable acceptance branch) |
| Database / owner / runtime | `neondb` / `neondb_owner` / `trialtab_beta_runtime_01` |
| Identity marker | `{"kind":"trialtab.database.identity","version":1,"databaseName":"neondb","branchId":"br-sweet-bonus-b8zw7grz","dataPartition":"beta"}` |
| Migration | `0002_add_tournament_role_grants`, sha256 `144bad87e410ebf4533ab512d1d4097404f49d0e75678976a595e607ed97076e` |
| Applied baseline | `0001_complete_foundation`, sha256 `75c25d40a7e62a640a894cb3af78caa00c6c55333d9289c5afe28cf901ed9fef` |

## Expected catalog

Derived from the committed SQL and matching the disposable acceptance result:

| | Before 0002 | After 0002 |
| --- | --- | --- |
| Application tables | 23 | 24 (`TournamentRoleGrant` added) |
| Application indexes (incl. primary keys) | 51 | 54 (pkey, unique, role index) |
| `_prisma_migrations` indexes | 1 | 1 |
| Foreign keys | 30 | 31 |
| Enums / CHECK constraints | 17 / 38 | 17 / 38 |
| Sequences, views, user triggers | 0 | 0 |
| `TournamentRoleGrant` rows | absent | exactly one per `TournamentMembership` |

0002 contains **no GRANT**. After it runs, the new table has the owner's
default ACL and the runtime role has no privilege on it. Unless the audit finds
default privileges for the runtime role, every authorization check in the
current build fails closed (503) until the runtime ACL step runs.

## What can and cannot be reused

| Tool | Use on Persistent Beta? |
| --- | --- |
| `scripts/postgresql/migration-acceptance.ts` | **Never.** It refuses `br-sweet-bonus-b8zw7grz` as a target, rewrites the identity marker, and can create synthetic fixtures. Its pure assertions (`assertMigrationCatalogAcceptance`, `assertMigrationBackfillAcceptance`) are reusable. |
| `scripts/postgresql/runtime-acl-recovery.ts`, `owner-acl-recovery.ts` | **No.** Both are pinned to the disposable branch and its fixture counts. Their transaction, rollback, hidden-input and diagnostics machinery is reusable. |
| `scripts/postgresql/migrate-deploy.ts` (`npm run db:migrate:postgresql`) | Only as the inner step of a dedicated tool. It checks the identity marker, then runs `prisma migrate deploy`. It does not verify the endpoint through the Neon API. A child branch, including the pre-migration checkpoint, inherits the same marker, so a wrong host would pass. It also needs the password inside `TRIALTAB_POSTGRES_DIRECT_URL`, and it does no ACL step and no before/after comparison. |
| `.github/workflows/postgresql-migrate.yml` | **No.** It runs from the pushed ref. `origin/main` does not contain 0002 (`4e29a12` is not on `origin/main`). |
| `scripts/postgresql/persistent-beta-readonly-audit.sql` | Yes. It is read-only and prints metadata only. |
| `scripts/vercel-beta-verify.mjs` | Not for this procedure. It needs `vercel env run`, which is not used. Use the read-only `vercel api` GET checks below. |
| `scripts/postgresql/persistent-beta-migration.ts` | Yes, once independently reviewed. This is the pinned migration and acceptance tool described in *Migration tool* below. |
| `scripts/postgresql/persistent-beta-sql-verification.sql` | Disposable branch only. This is the read-only real-PostgreSQL check of the tool's new SQL (see *M4*). |

**Blocker:** the migration tool must be independently reviewed before any
Persistent Beta write.

## Read-only audit

Run in a new Terminal tab. psql prompts for the password with hidden input
(`-W`); nothing goes into shell history or the environment.

```bash
cd "/Users/wuyuxian/Desktop/Mock Trial/trialtab-website"
```

```bash
mkdir -m 700 -p "$HOME/trialtab-b610"
```

Identify the Persistent Beta branch and its read-write endpoint through the
Neon CLI's own login. The filters print only allowlisted, non-secret fields:

```bash
neon branches get br-sweet-bonus-b8zw7grz --project-id broad-water-07781056 -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const b=j.branch??j;for(const k of ["id","name","parent_id","current_state","protected","default","created_at"])console.log(k+"="+b[k])})'
```

```bash
neon endpoints list --project-id broad-water-07781056 -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);for(const e of (j.endpoints??j)){if(e.branch_id==="br-sweet-bonus-b8zw7grz")console.log(["id="+e.id,"type="+e.type,"host="+e.host,"branch_id="+e.branch_id].join(" "))}})'
```

```bash
neon branches list --project-id broad-water-07781056 -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);for(const b of (j.branches??j)){if(b.parent_id==="br-sweet-bonus-b8zw7grz")console.log("child id="+b.id+" name="+b.name)}})'
```

PASS: `id=br-sweet-bonus-b8zw7grz`, `name=persistent-beta-20261103`,
`parent_id=br-steep-violet-b83z6msb`, `current_state=ready`. There is exactly
one `read_write` endpoint, and its host's first label equals its id. Note
`protected`: if it is `true`, a new child branch gets new role passwords.

Confirm that no libpq variable can redirect or authenticate the session; this must print `0`:

```bash
env | grep -cE '^PG'
```

Run the audit against that **direct** (non-`-pooler`) host only. Copy it
exactly from the `read_write` endpoint line above; never take it from a
connection string. Replace `ep-REPLACE…` with that host. psql then asks for the
`neondb_owner` password without echo:

```bash
psql "host=ep-REPLACE.REGION.aws.neon.tech dbname=neondb user=neondb_owner sslmode=require options='-c default_transaction_read_only=on'" -X -W -v ON_ERROR_STOP=1 -f scripts/postgresql/persistent-beta-readonly-audit.sql > "$HOME/trialtab-b610/audit-persistent-beta-pre.txt"
```

```bash
chmod 600 "$HOME/trialtab-b610/audit-persistent-beta-pre.txt"
```

Expected (each line must hold; stop on any difference):

- **A.** The database is `neondb`. Current and session role are `neondb_owner`. Server version is ≥ 170000. The transaction is read-only with `no_transaction_id = t`. `marker_is_persistent_beta = t`.
- **B.** Exactly one row: `0001_complete_foundation` with `checksum_matches_repository = t`, finished, not rolled back. There is no `0002` row and no unfinished row.
- **C.** 23 application tables, `role_grant_table_absent = t`, 51 application indexes, 1 migration index, 30 FKs, 0 unvalidated FKs, 17 enums, 38 checks, 0 sequences, 0 views, 0 user triggers. The only table owner is `neondb_owner`.
- **D.** 24 rows (23 tables plus `_prisma_migrations`). The counts and fingerprints are the pre-migration data baseline; keep the file.
- **E.** `memberships = 1` (the stated live baseline) and its role is `ADMIN`. `predicted_distinct_grant_ids` equals `memberships`. 0 memberships without a user or tournament. The legacy `UserAccount` role counts are recorded, not changed.
- **F.** Neither role is superuser, and the runtime role has no create-role, create-db, replication or bypass-RLS attribute. Record the owner's memberships; they explain the owner's effective privileges.
- **G.** `neondb_owner` holds all eight privileges on every table.
- **G2.** `tables_matching_contract = 24` (23 tables plus `_prisma_migrations`), 0 differing, `contract_tables_absent = 1` (`TournamentRoleGrant`), 0 tables not in the contract.
- **H.** The runtime role has `CONNECT` and schema `USAGE`, and no `CREATE` on the database or schema. Check whether any `default:` ACL row names `trialtab_beta_runtime_01`; that decides whether 0002 alone grants the runtime role anything.
- **I.** Record the sessions per role. During the migration window, `trialtab_beta_runtime_01` must have 0 sessions.
- **Z.** Still read-only, still no transaction ID.

If the server rejects the `options` startup parameter, stop and report it. The
file still opens its own `READ ONLY` transaction, but do not change the
command without review.

The audit SQL has not yet been executed against any server. A syntax error stops it (`ON_ERROR_STOP`) inside a read-only transaction. Report the error line; do not edit the file to get past it.

## Application and deployment state

- The current build (`HEAD`) authorizes only from `TournamentRoleGrant`. It never falls back to `TournamentMembership.role`, and a membership with zero grants is denied (`lib/authorization/authorization-policy.ts:96,112,403`).
- **On a 0001 database, the current build fails closed** (503 on every tournament read and action).
- **Builds before `4e29a12` read `TournamentMembership.role`.** They keep working after 0002, but any membership they create afterwards gets no grant.

### Verified staging deployment (read-only Vercel API, 2026-11-05)

| Item | Value |
| --- | --- |
| Project | `trialtab-staging` (`prj_e5AMYSj9A4u1qAjY0wSRzrQfYevn`), team `henry-wu-s-projects` |
| Production deployment | `dpl_HqvsNwXKqQ8TuzzAaZiUF6yrbb66`, `READY` |
| Created / ready | 2026-10-26T02:21:08Z / 2026-10-26T02:21:45Z (`source=redeploy`) |
| Commit | `ad7577ff3486edda0240d4f47379f9224554306b` (`main`, equal to `origin/main`) |
| Contains `4e29a12`? | **No.** It authorizes from `TournamentMembership.role` and has no identity-marker check. |
| `staging.trialtab.org` | Assigned to this deployment (the alias record points to `dpl_HqvsNwXKqQ8TuzzAaZiUF6yrbb66`) |
| Deployment Protection | Vercel Authentication `deploymentType=all`; no password protection; no trusted IPs; one automation bypass configured (value not read) |
| Git-triggered deployments | `gitProviderOptions.createDeployments=disabled`; 0 deploy hooks |
| `TRIALTAB_POSTGRES_DATABASE_URL` | Last updated 2026-10-23T03:31Z, **before** `br-sweet-bonus-b8zw7grz` existed. The deployed build therefore does not connect to Persistent Beta (to be confirmed from the audit's session section). |
| Expected-identity variables | Added 2026-11-05. They are not in the running deployment, and the running code does not read them. |

The deployment's creation-time alias list also names `trialtab.org`, but the
current alias records for the deployment (`/v2/deployments/…/aliases`) do not
include it. Which deployment serves `trialtab.org` (Official) was not
inspected.

Read-only re-check commands. These are GET requests only; the filter prints
allowlisted fields and never prints tokens, environment values or bypass secrets:

```bash
npx --no-install vercel@65.11.0 api "/v9/projects/prj_e5AMYSj9A4u1qAjY0wSRzrQfYevn" --scope henry-wu-s-projects --raw | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);const d=p.targets?.production??{};console.log(JSON.stringify({production:d.id,readyState:d.readyState,created:d.createdAt&&new Date(d.createdAt).toISOString(),sha:d.meta?.githubCommitSha,gitDeployments:p.gitProviderOptions?.createDeployments,ssoProtection:p.ssoProtection,passwordProtection:Boolean(p.passwordProtection)}))})'
```

```bash
npx --no-install vercel@65.11.0 api "/v4/aliases/staging.trialtab.org" --scope henry-wu-s-projects --raw | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s);console.log(JSON.stringify({alias:a.alias,deploymentId:a.deploymentId,projectId:a.projectId}))})'
```

Never use `vercel env run`, `vercel env pull`, `vercel deploy`, or `vercel --prod` for these checks.

### Coordination

The deployed build (`ad7577f`) predates `4e29a12` and very likely uses a
different database. Therefore:

- **Migrating Persistent Beta does not change what staging serves today.** The running deployment's connection URL predates the branch. The audit's section I must still show 0 `trialtab_beta_runtime_01` sessions.
- **The grants-only build requires 0002 and the runtime ACL on its database.** Pointing staging at Persistent Beta means a new pooled URL, the expected-identity variables, and a redeploy of a reviewed build at or after `4e29a12`. Each is a separately authorized step, done only after migration acceptance.
- **Order:** migrate and accept Persistent Beta first. Then change the Vercel variables and deploy. Never deploy the grants-only build against a 0001 database (it fails closed with 503).
- **Maintenance window:** none is needed for current staging users. A short operator window is still required on Persistent Beta itself, from checkpoint to postflight, with no writes (fingerprints must match).
- **Runtime writes:** no runtime writes reach Persistent Beta today, assuming the audit confirms 0 runtime sessions. Do not revoke runtime-role `LOGIN`; that would change the role attributes this plan verifies.
- **Automatic deploys:** a Git push does not trigger a Vercel deployment (`createDeployments=disabled`, no deploy hooks). Both GitHub workflows are `workflow_dispatch` only. A push is still separately authorized.

## Recovery checkpoint

Persistent Beta is a child branch. Neon documents instant (point-in-time)
restore for root branches only, so recovery here **must not depend on instant
restore**. Neon's restore-from-another-branch is not documented for a child
target, so it is not relied on either unless it has first been rehearsed on a
disposable lineage.

**Checkpoint:** a new child of `br-sweet-bonus-b8zw7grz` at its head, created
**after** writes are frozen and immediately before migration. It gets a
read-only compute for validation only, has no expiry, and is protected if the
plan allows it. It inherits:

- all data and ACLs;
- the roles, with the same passwords unless the parent is protected;
- the Persistent Beta identity marker.

The inherited marker is evidence of the source, not the checkpoint's own
identity (`docs/deployment/backup-recovery.md`). The checkpoint is identified
only by its Neon branch ID, through the API.

Creation, for later authorization only. `--no-secrets` is mandatory, because
`neon branches create` prints connection credentials by default:

```bash
neon branches create --project-id broad-water-07781056 --parent br-sweet-bonus-b8zw7grz --name persistent-beta-pre-0002-YYYYMMDDTHHMMZ --type read_only --no-secrets -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const b=j.branch;for(const k of ["id","name","parent_id","parent_lsn","parent_timestamp","created_at","current_state"])console.log(k+"="+b[k]);for(const e of (j.endpoints??[]))console.log("endpoint id="+e.id+" type="+e.type+" host="+e.host)})'
```

Record all printed fields in the operator log (outside the repository).

Neon may refuse a branch whose only compute is read-only. If it does, do not
improvise. Report the error and choose, with authorization, between `--no-compute` plus
`neon branches add-compute <id> --type read_only`, or a read-write compute that
is only ever used through `default_transaction_read_only=on`.

**Manual validation (read-only).** `checkpoint-verify` in *Migration tool* replaces these steps; they remain as an independent cross-check:

1. Confirm through `neon branches get <checkpoint-id>` that `parent_id=br-sweet-bonus-b8zw7grz`, and that its only endpoint is `read_only` and belongs to the checkpoint ID.
2. Run the audit against the checkpoint's endpoint host into `audit-checkpoint.txt`. Then run it again on Persistent Beta into `audit-persistent-beta-pre2.txt`.
3. Compare both files, ignoring the session section:

   ```bash
   cd "$HOME/trialtab-b610" && for f in audit-checkpoint.txt audit-persistent-beta-pre2.txt; do sed '/^== I\./,/^== Z\./d' "$f" > "$f.cmp"; done && diff -q audit-checkpoint.txt.cmp audit-persistent-beta-pre2.txt.cmp && echo CHECKPOINT_IDENTICAL
   ```

   `CHECKPOINT_IDENTICAL` proves the checkpoint matches live Persistent Beta: catalog, history, ACLs, role attributes, and every table's count and fingerprint. The marker comparison is also identical, as expected for an inherited marker.
4. If `D.` differs, a write happened after the checkpoint. Discard that checkpoint plan and take a new one after re-freezing.

**Restoring to service.** Prefer the least invasive path:

| Situation | Recovery | Endpoint / credentials / redeploy | Marker |
| --- | --- | --- | --- |
| 0002 failed and `TournamentRoleGrant` is absent | Investigate read-only. Repairing the history row (`prisma migrate resolve --rolled-back`) is separately authorized. Never `migrate reset`. | none | unchanged |
| 0002 applied but the ACL or acceptance failed | Fix forward with a reviewed ACL step, or a separately authorized logical revert (`DROP TABLE "TournamentRoleGrant"` plus removing the 0002 history row). All other data is kept. | none | unchanged |
| Data is wrong or unrecoverable | Cut over to the checkpoint: add a read-write compute, verify, replace its marker with its own branch ID, then point Vercel's pooled URL and `TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID` at it and redeploy. Writes after the checkpoint are lost. | new endpoint host, new pooled URL, same role passwords unless protected; Vercel env change and redeploy | must be rewritten (authorized) |

Never restore over Persistent Beta in place unless that exact restore has first
been rehearsed on disposable branches. If Persistent Beta were restored with
children, Neon requires `preserve_under_name` and moves the children
(including the checkpoint) to the preserved branch.

## Migration tool

`scripts/postgresql/persistent-beta-migration.ts` is pinned to project
`broad-water-07781056`, branch `br-sweet-bonus-b8zw7grz`
(`persistent-beta-20261103`, parent `br-steep-violet-b83z6msb`),
database `neondb`, owner `neondb_owner` and runtime role
`trialtab_beta_runtime_01`. Environment variables can only confirm these values.

It reuses these reviewed pieces from `runtime-acl-recovery.ts`:

- the catalog, ACL, matrix, attribute and fingerprint queries;
- the read-only reader (READ ONLY, no transaction ID before or after, always ROLLBACK);
- error classification, hidden TTY input and baseline-path guards;
- the write-transaction settings and the explicit-ROLLBACK rehearsal pattern.

Its own code covers the target guards, Neon checks, expected states and orchestration.

### Modes

Each mode runs as a separate process.

| Mode | Database writes | What it proves |
| --- | --- | --- |
| `preflight` | none | The exact B.6.10a state. Writes a 0600 baseline with a sha256 digest. It does **not** claim a write freeze. |
| `checkpoint-verify` | none | The operator-created checkpoint (see below) is a child of Persistent Beta, created after the baseline, with an endpoint it owns. Its data is identical to the baseline, and so is live Persistent Beta's. Writes a 0600 checkpoint record. |
| `dry-run` | none | Every `migrate` precondition (below). It never prompts and never runs the migration. |
| `migrate` | guarded `prisma migrate deploy` of 0002, once | Runs every `dry-run` check, asks for three typed confirmations, then runs **every check again on fresh connections** and only then starts the migration in its own process group. The migration child gets only allowlisted variables and its output is discarded. Verification then runs on a new connection: history, catalog 24/54/1/31/17/38, exactly one exact `legacy:<membershipId>:ADMIN` grant, and the new table with the owner default ACL and no runtime privilege. Every other table is identical to the baseline. |
| `acl-rehearse` | the GRANT, always rolled back | The in-transaction checks, an acknowledged explicit ROLLBACK, and a new-connection check that nothing changed. |
| `acl-apply` | `GRANT SELECT, INSERT, DELETE ON TABLE "public"."TournamentRoleGrant" TO "trialtab_beta_runtime_01"` | COMMIT only if the checks below pass, then re-verification on a new connection. |
| `postflight` | none | The full final state, from a new process. Prints that reopening traffic and deploying are **not** authorized by the result. |
| `validate` | none | Reports the phase: `PRE_MIGRATION`, `MIGRATION_FAILED_RECORDED`, `MIGRATED_ACL_PENDING`, `COMPLETE`, or `UNEXPECTED` with the first difference. It refuses to classify at all while any other `neondb_owner` session, advisory lock, prepared transaction or runtime session exists, so it never reports `PRE_MIGRATION` just because the migration wrapper exited. Use it after any `writes=unknown` or `writes=committed` failure. |

**`dry-run` and `migrate` preconditions.** `migrate` checks these twice: before
the confirmations, and again after them, immediately before starting Prisma.

- the pinned target and the Neon branch (name, parent, `ready`, unchanged since the baseline);
- the configured `read_write` direct endpoint;
- the checkpoint:
  - its record, its branch metadata and its endpoint, re-read through the API;
  - a fresh read-only snapshot of its data, identical to the baseline;
- the marker;
- exactly 0001;
- live state identical to the baseline, including the `Session` and `AuthenticationChallenge` fingerprints;
- the same PostgreSQL major version as the baseline (17 or later; a minor update is accepted);
- 0 runtime sessions, 0 other `neondb_owner` sessions, 0 prepared transactions and 0 advisory locks;
- a baseline between 10 minutes and 12 hours old;
- after the confirmations only, re-read last, immediately before Prisma starts: the pinned local files (see *Local file integrity*) still match.

The tool's own connections carry a per-run `application_name`
(`trialtab-pb-migration-<12 hex>`) and are reported as `own_tool_sessions`. They
are never counted as unexpected owner sessions. The migration child's URL never
carries that name, so Prisma's sessions always count.

**After the migration:** the tool repeats a read-only snapshot up to 5 times,
2 seconds apart, until no migration session, advisory lock, prepared
transaction or runtime session remains. It then requires that quiet state and
the exact migrated state. Otherwise it reports `writes=committed`. Nothing is
written or retried.

**`acl-rehearse` and `acl-apply` require inside the write transaction, before
the GRANT is sent:** the migrated state, unchanged since the pre-prompt check,
and still 0 runtime sessions, 0 other `neondb_owner` sessions, 0 prepared
transactions and 0 advisory locks. A session that appeared while the prompt
was open stops the run with `ACL_VERIFICATION_FAILED … writes=not-committed`
and the GRANT is never sent.

**`acl-apply` requires before COMMIT:**

- the runtime role has exactly `SELECT,INSERT,DELETE` on the new table, with no column-level `UPDATE` or `REFERENCES`;
- the new table's ACL is exactly the eight owner entries plus those three runtime entries;
- the owner holds all eight privileges on all 24 tables;
- everything else matches the migrated state.

### Safeguards

- **Target:** every identifier is pinned. The checkpoint can never be Persistent Beta, its parent, or a disposable branch.
  - Every endpoint listed for Persistent Beta must belong to it. Exactly one of them must have the configured ID, and that one must have the configured host and be `read_write`. `-pooler` hosts are refused. Other endpoints on the branch are allowed but never used.
  - The baseline is bound to that endpoint and host.
- **Environment:** every run refuses `PG*`, `NODE_OPTIONS`, `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_EXTRA_CA_CERTS`, `NODE_USE_ENV_PROXY`, proxy variables, `DATABASE_URL`, and the variables of the other PostgreSQL tools.
- **Exact pre-state:** the catalog, migration history, and every relation ACL from the runtime contract.
  - The owner has all eight privileges on every table.
  - The runtime role's attributes and its single membership are pinned, and so are the database, schema and default ACLs.
  - There is one ADMIN membership.
  - There are no event triggers, RLS policies, RLS-enabled tables, publications, rules or user triggers.
  - Extensions are limited to `plpgsql`. Any other extension stops the run for review.
- **Write-free window:**
  - The run stops if any table changes between baseline, checkpoint and the final pre-migration check, including a sign-in, or any change while the confirmation prompts were open.
  - An aged baseline and zero runtime sessions, prepared transactions and advisory locks are required, but zero sessions is never treated as proof.
  - The operator must also type `WRITE-FREE br-sweet-bonus-b8zw7grz`.
- **PostgreSQL version:** comparisons accept a Neon minor update but stop on any major-version change. Every catalog, ACL and data check still applies in full.
- **Consistent snapshots:** every read-only snapshot runs in `REPEATABLE READ, READ ONLY`. The server must confirm `transaction_isolation = repeatable read` before any state query. Every query in one snapshot therefore sees the same database state. Snapshots still check for an assigned transaction ID before and after, and always end with ROLLBACK.
- **Local file integrity:** at the start of every run, and again after the confirmations (last, immediately before Prisma starts), the tool requires:
  - exactly `0001_complete_foundation/migration.sql`, `0002_add_tournament_role_grants/migration.sql` and `migration_lock.toml` under `prisma/postgresql/migrations`, with no other entry;
  - the pinned migration checksums;
  - Prisma 7.8.0;
  - **pinned, reviewed** sha256 digests (`PB_INTEGRITY_DIGESTS`) of:
    - the migration runner (`migrate-deploy.ts`, `migration-target.ts`, `postgresql-database-identity.ts`), `prisma.migrate.config.ts`, `schema.prisma`, the migration lock and `tsconfig.json`, as committed;
    - Prisma's `build/index.js`, `build/child.js`, `build/prisma_schema_build_bg.wasm`, `config.js` and `package.json`;
    - `@prisma/config`'s `dist/index.js` (the config loader);
    - `@prisma/engines`' `dist/index.js` (which selects the schema-engine binary) and `package.json`;
    - the macOS arm64 schema engine (`schema-engine-darwin-arm64`).

  Any other value stops the run before Prisma starts. That includes a checkout, pull, edit or reinstall while the prompts are open.

  Not covered by digests: the transitive dependencies of the pinned Prisma packages (for example `c12`, `deepmerge-ts`, `effect`, `empathic`, `@prisma/engines-version`, `@prisma/debug`, `@prisma/get-platform`, `@prisma/fetch-engine`) and the rest of `node_modules`, the generated client (`app/generated/prisma-postgresql`), `@prisma/adapter-neon`, `@neondatabase/serverless`, `tsx` and Node itself. They rely on the `CONTROLLED-HOST` attestation (no other user or process can write to the checkout). A legitimate change to any pinned file makes the tool refuse until its digest is re-reviewed and updated.
- **Prisma checkpoint telemetry (H1):** for every command, `migrate deploy` included, Prisma 7.8.0 forks `node_modules/prisma/build/child.js` detached into its own session, with the whole environment. It would hold the migration URL outside the supervised process group, and it contacts `checkpoint.prisma.io`. The migration child's environment sets `CHECKPOINT_DISABLE=1`, which Prisma checks before forking (`runCheckpointClientCheck`).
  - A test with the real Prisma CLI and a local telemetry sink that holds its response open shows the escaped process without the variable (alive after the supervised group is gone, in a different process group from the leader), and none with it.
  - This does not change the schema engine's `--datasource` argument (see *Credential exposure*).
- **Operator host (darwin/arm64 only):** every mode refuses to start, with `LOCAL_MIGRATION_MISMATCH reason=platform`, unless Node reports `process.platform === "darwin"` and `process.arch === "arm64"`. This happens before any file, Neon or database read. On any other host, including x64 Node under Rosetta, Prisma would select a different, unpinned schema engine.
- **Migration process lifecycle:**
  - The migration runs as the leader of its own process group (`detached`, which is `setsid`). Ctrl-C in the operator's terminal therefore reaches only the tool.
  - On its 10-minute timeout, or a SIGINT, SIGTERM or SIGHUP, the tool sends SIGTERM to the whole group. After 30 seconds it sends SIGKILL, and it waits for the group to disappear.
  - A hard deadline (timeout + 30 s settle + 3 × 30 s grace) ends supervision even if the group leader's exit is never observed. The group is terminated, and the result is never a success.
  - When processes survive or the deadline passes, the tool releases its handle on the leader after reporting, so it exits after printing `FAIL` instead of waiting on a process it could not stop. The survivor must then be handled through *Recovery after an unknown outcome*.
  - It reports one of these reasons, each as `writes=unknown`:
    - `migration-timeout`;
    - `migration-interrupted-<signal>`;
    - `migration-descendants-outlived-wrapper` (the wrapper exited but a child kept running for 30 seconds);
    - `migration-processes-survived`;
    - `migration-supervision-deadline-exceeded`.

    The tool opens no further connection and retries nothing.
  - **No `OUTCOME=` or `FAIL` line means the result is unknown.** Once the migration process has started, the CLI prints `FAIL stage=MIGRATION_OUTCOME_UNKNOWN … writes=unknown` in two cases: if it exits without a definitive line, or if it receives a signal outside the supervised window. If the tool itself is killed with SIGKILL, nothing can be printed. Treat that as `writes=unknown` too, and follow *Recovery after an unknown outcome*.
- **Separate authorizations:**
  - `TRIALTAB_PB_MIGRATION_CONFIRM` must be `MIGRATE-0002:neondb@br-sweet-bonus-b8zw7grz` for `migrate`, and `RUNTIME-GRANT:trialtab_beta_runtime_01:TournamentRoleGrant@neondb@br-sweet-bonus-b8zw7grz` for the ACL modes. Read-only modes refuse the variable.
  - `migrate` asks for `WRITE-FREE br-sweet-bonus-b8zw7grz`, `CONTROLLED-HOST br-sweet-bonus-b8zw7grz` and `MIGRATE 0002 br-sweet-bonus-b8zw7grz`, in that order. The ACL modes ask for `REHEARSE RUNTIME-GRANT br-sweet-bonus-b8zw7grz` or `APPLY RUNTIME-GRANT br-sweet-bonus-b8zw7grz`.
  - Checkpoint creation, reopening traffic, Vercel changes and deployment are outside the tool.
- **No retry, no ambiguity hidden:**
  - Any non-zero exit, signal, timeout, interrupt, spawn error or surviving process from the migration gives `writes=unknown`. Exit 0 followed by a failed verification gives `writes=committed`. Neither opens another connection or re-runs anything.
  - A lost ACL COMMIT acknowledgement, or an unacknowledged rehearsal ROLLBACK, gives `writes=unknown`.
  - Next step: run `validate` (see *Recovery after an unknown outcome*).
- **Secrets:** the owner password and Neon API key come only from hidden TTY input.
  - This tool hands the migration URL to its child only through the environment, never as an argument; a test confirms the child's argv has no password.
  - Prisma itself then puts the URL into the schema engine's arguments (see *Credential exposure*).
  - Failures print only `stage`, `reason` and `writes`.
  - The tool never prints process arguments.
  - Baselines and records are 0600, written exclusively, and refused inside the repository.

### Credential exposure (residual risk)

Prisma 7.8.0 starts the schema engine with `--datasource <JSON with url>`
(`SchemaEngineCLI.internalInit` in `node_modules/prisma/build/index.js`). So
**the `neondb_owner` connection URL, including its password, is in the schema
engine's process arguments for the whole migration.** On macOS any local user
can read process arguments with `ps`. On Linux the same is true unless `/proc`
is mounted with `hidepid`.

No supported alternative was found in the installed Prisma 7.8.0:

- `migrate deploy` takes its datasource only from the config file.
- The CLI always forwards that datasource to the engine with `--datasource`.

Undocumented behaviour, such as libpq-style password variables, has not been
verified for the Rust schema engine and is not relied on. This tool does not
work around the exposure.

Mitigations:

- Run `migrate` only on a controlled, single-operator host with no other logged-in users or untrusted processes. The tool requires the typed attestation `CONTROLLED-HOST br-sweet-bonus-b8zw7grz`.
- The tool never prints or saves process arguments or the URL.
- The URL also sits in the environment of `migrate-deploy.ts` and Prisma. On macOS and Linux only the same user (or root) can read another process's environment. Prisma's detached checkpoint process, which would also have held it, is disabled (H1).
- **Rotate the `neondb_owner` password after every run that started Prisma**, whatever its outcome (see *Credential rotation*). The runtime role's password is not exposed by this procedure.

Residual risk: while the migration runs, any process on that host running as
the operator's user, or as root, can read the owner password from the schema
engine's arguments. Until rotation, so can anyone who later obtains those
process listings.

### Credential rotation (separately authorized; never performed by the tool)

**When:** after **any** `migrate` run that printed `migration_process=STARTED`.
The tool prints that line when the migration wrapper has actually been spawned
(it has a process ID). From that point the wrapper holds the password and
Prisma may have passed it to the schema engine as an argument. The tool cannot
observe the wrapper starting Prisma, so the wrapper's start is the trigger. This
applies whatever the result: `MIGRATE_PASS`, any `FAIL`, `writes=unknown`, an
interruption, or no result line. Also rotate if the run printed
`pre_spawn_checks=PASS` and then nothing definitive (the tool was killed), since
the spawn may have happened without the line reaching the terminal.

No rotation is needed when a run stopped before `migration_process=STARTED` with
a `FAIL` line, for example a `LOCAL_MIGRATION_MISMATCH` from the final re-check
or a failed spawn (`reason=migration-process-error` with no `STARTED` line):
the password was never handed to a process. Rotate once the outcome
is settled through `validate` and `postflight`, before any further use of the
credential.

**Neon role passwords are per branch.** Resetting `neondb_owner` on
`br-sweet-bonus-b8zw7grz` does not change it on any other branch. A child branch
created from an unprotected parent starts with the parent's role passwords. So
the exposed password may also be valid on Persistent Beta's parent, on every
branch created from Persistent Beta (including the checkpoint and the
disposable acceptance branches), and on their descendants.

1. **Inventory** (read-only; filtered, non-secret fields only):

   ```bash
   neon branches list --project-id broad-water-07781056 -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);for(const b of (j.branches??j))console.log(["id="+b.id,"name="+b.name,"parent="+(b.parent_id??"(root)"),"created="+b.created_at,"protected="+b.protected,"state="+b.current_state].join(" "))})'
   ```

   From that list, mark as **possibly sharing the exposed password**:
   - `br-sweet-bonus-b8zw7grz` itself;
   - its parent `br-steep-violet-b83z6msb`, because Persistent Beta may have copied the parent's password at creation;
   - every branch whose parent chain reaches `br-sweet-bonus-b8zw7grz` and that was created before the rotation (the checkpoint, `br-small-butterfly-b8p5kh9q`, and any other);
   - any other branch created from the parent before Persistent Beta's password was last changed.

   Record each branch's ID, name, parent and `protected` flag outside the repository.
2. **Verify each candidate independently.** Never reveal or print passwords. For each candidate, try a read-only login with the exposed password against that branch's own direct `read_write` endpoint (from `neon endpoints list`, filtered as in *Read-only audit*):

   ```bash
   psql "host=ep-REPLACE-CANDIDATE.REGION.aws.neon.tech dbname=neondb user=neondb_owner sslmode=require options='-c default_transaction_read_only=on'" -X -W -v ON_ERROR_STOP=1 -c 'SELECT 1'
   ```

   A successful login means that branch shares the credential. An authentication failure means it does not. Record only the result.
3. **Decide per branch** (each decision separately authorized):
   - rotate (Neon console: the branch, then *Roles*, then `neondb_owner`, then *Reset password*; the new password is shown once, so store it directly in the operator secret store and never in shell history, files or logs);
   - delete the branch (disposable branches; never the checkpoint while a restore decision is open);
   - or record an explicit acceptance with a reason.

   Branch protection affects passwords only for children created later; it does not rotate existing ones.
4. **After rotation:** repeat step 2 on every rotated branch. The old password must now fail, and the new one must work through the same read-only `SELECT 1`. Then update the operator secret store and any Vercel or GitHub secret that uses `neondb_owner` (the runtime URL uses `trialtab_beta_runtime_01` and is unaffected). Record the date and the branches covered.

### Recovery after an unknown outcome

1. Do not re-run `migrate`. Wait until the tool has returned; it waits for the migration process group to end.
2. Confirm on the operator host that no `migrate-deploy.ts`, Prisma, Prisma checkpoint (`prisma/build/child.js`) or `schema-engine` process remains. The command prints only process IDs, never arguments, because the arguments can contain the password:

   ```bash
   ps -A -o pid=,command= | grep -E 'migrate-deploy|prisma/build/index.js|prisma/build/child.js|schema-engine' | grep -v grep | awk '{print "still running: pid " $1}' | grep . || echo "no migration process"
   ```

   If anything is still running, stop and report the PIDs. Do not kill them without separate authorization.
3. Run `validate`. It must not report a phase while another `neondb_owner` session, advisory lock (Prisma Migrate's lock), prepared transaction or runtime session exists. If it stops with `other-owner-sessions-present` or `advisory-locks-present`, wait and run it again. Do not terminate database sessions without separate authorization.
4. Report the phase and the first difference. Any repair (`prisma migrate resolve`, a logical revert, or restoring from the checkpoint) is a separate, reviewed decision.
5. Rotate the owner credential as in *Credential rotation*.

## Recovery checkpoint requirements

1. **Freeze writes first.** Staging (`ad7577f`) must not be attached to Persistent Beta and no client may write. Run `preflight`.
2. **Create the checkpoint** (separately authorized) after `preflight`, early enough that `migrate` still runs within 12 hours of `preflight`. It must be a child of `br-sweet-bonus-b8zw7grz`, named `persistent-beta-pre-0002-<UTC timestamp>`, with `--no-secrets`. Prefer a read-only compute; if Neon refuses that, see the note above.
3. **Run `checkpoint-verify`** with the checkpoint's branch ID, endpoint ID and direct host. It must print `CHECKPOINT VERIFIED`.
4. **Keep the checkpoint** until postflight passes and the restore decision is closed. Do not delete it as part of this procedure.

If Persistent Beta is protected, its children get new role passwords and
`checkpoint-verify` fails authentication. In that case stop and report; do not
change passwords.

## Operator runbook (each write step separately authorized)

Use a new Terminal tab. `env | grep -cE '^PG'` must print `0`. Replace the
endpoint values with the Neon CLI output from *Read-only audit*:

```bash
export TRIALTAB_PB_MIGRATION_PROJECT_ID=broad-water-07781056 TRIALTAB_PB_MIGRATION_BRANCH_ID=br-sweet-bonus-b8zw7grz TRIALTAB_PB_MIGRATION_PARENT_BRANCH_ID=br-steep-violet-b83z6msb TRIALTAB_PB_MIGRATION_DATABASE=neondb TRIALTAB_PB_MIGRATION_OWNER_ROLE=neondb_owner TRIALTAB_PB_MIGRATION_RUNTIME_ROLE=trialtab_beta_runtime_01 TRIALTAB_PB_MIGRATION_ENDPOINT_ID='ep-REPLACE' TRIALTAB_PB_MIGRATION_HOST='ep-REPLACE.REGION.aws.neon.tech'
```

Each command prompts for the `neondb_owner` password and the Neon API key with
hidden input.

1. Preflight (read-only):

   ```bash
   node --import tsx scripts/postgresql/persistent-beta-migration.ts preflight --baseline-out "$HOME/trialtab-b610/pb-baseline.json"
   ```

2. Create the checkpoint (separately authorized; see *Recovery checkpoint*), then verify it (read-only):

   ```bash
   TRIALTAB_PB_MIGRATION_CHECKPOINT_BRANCH_ID='br-REPLACE' TRIALTAB_PB_MIGRATION_CHECKPOINT_ENDPOINT_ID='ep-REPLACE-CHECKPOINT' TRIALTAB_PB_MIGRATION_CHECKPOINT_HOST='ep-REPLACE-CHECKPOINT.REGION.aws.neon.tech' node --import tsx scripts/postgresql/persistent-beta-migration.ts checkpoint-verify --baseline "$HOME/trialtab-b610/pb-baseline.json" --checkpoint-out "$HOME/trialtab-b610/pb-checkpoint.json"
   ```

3. Dry run (read-only), at least 10 minutes after preflight:

   ```bash
   node --import tsx scripts/postgresql/persistent-beta-migration.ts dry-run --baseline "$HOME/trialtab-b610/pb-baseline.json" --checkpoint "$HOME/trialtab-b610/pb-checkpoint.json"
   ```

4. Migrate (separately authorized, on a controlled single-operator host). Type `WRITE-FREE br-sweet-bonus-b8zw7grz`, `CONTROLLED-HOST br-sweet-bonus-b8zw7grz`, then `MIGRATE 0002 br-sweet-bonus-b8zw7grz`. The tool then re-checks everything and only then starts Prisma:

   ```bash
   TRIALTAB_PB_MIGRATION_CONFIRM='MIGRATE-0002:neondb@br-sweet-bonus-b8zw7grz' node --import tsx scripts/postgresql/persistent-beta-migration.ts migrate --baseline "$HOME/trialtab-b610/pb-baseline.json" --checkpoint "$HOME/trialtab-b610/pb-checkpoint.json"
   ```

5. Runtime ACL rehearsal, then apply (separately authorized). Type `REHEARSE RUNTIME-GRANT br-sweet-bonus-b8zw7grz`, then `APPLY RUNTIME-GRANT br-sweet-bonus-b8zw7grz`:

   ```bash
   TRIALTAB_PB_MIGRATION_CONFIRM='RUNTIME-GRANT:trialtab_beta_runtime_01:TournamentRoleGrant@neondb@br-sweet-bonus-b8zw7grz' node --import tsx scripts/postgresql/persistent-beta-migration.ts acl-rehearse --baseline "$HOME/trialtab-b610/pb-baseline.json"
   ```

   ```bash
   TRIALTAB_PB_MIGRATION_CONFIRM='RUNTIME-GRANT:trialtab_beta_runtime_01:TournamentRoleGrant@neondb@br-sweet-bonus-b8zw7grz' node --import tsx scripts/postgresql/persistent-beta-migration.ts acl-apply --baseline "$HOME/trialtab-b610/pb-baseline.json"
   ```

6. Fresh postflight (read-only, new process):

   ```bash
   node --import tsx scripts/postgresql/persistent-beta-migration.ts postflight --baseline "$HOME/trialtab-b610/pb-baseline.json"
   ```

On any `FAIL`, stop. On `writes=unknown` or `writes=committed`, follow
*Recovery after an unknown outcome*, then run only this and report:

```bash
node --import tsx scripts/postgresql/persistent-beta-migration.ts validate --baseline "$HOME/trialtab-b610/pb-baseline.json"
```

Never re-run `migrate` or `acl-apply` blindly, never `prisma migrate reset`,
and never run `prisma migrate deploy` directly.

| Step | PASS |
| --- | --- |
| preflight | `OUTCOME=PREFLIGHT_PASS` |
| checkpoint-verify | `CHECKPOINT VERIFIED`, `OUTCOME=CHECKPOINT_VERIFIED` |
| dry-run | `baseline=MATCH`, `OUTCOME=DRY_RUN_PASS` |
| migrate | `before-confirmation checks=PASS`, `after-confirmation checks=PASS`, `local_files=PASS`, `pre_spawn_checks=PASS`, `migration_process=STARTED`, `OUTCOME=MIGRATE_PASS`, `role_grants=1`, `runtime_TournamentRoleGrant=(none)` |
| acl-rehearse | `transaction=ROLLED BACK write_connection=CLOSED verification_connection=NEW`, `OUTCOME=ACL_REHEARSAL_PASS` |
| acl-apply | `transaction=COMMITTED`, `OUTCOME=ACL_APPLY_PASS` |
| postflight | `OUTCOME=POSTFLIGHT_PASS`, `runtime_TournamentRoleGrant=SELECT,INSERT,DELETE` |

After postflight, each of these is a separate authorization:

- rotating the `neondb_owner` password;
- reopening traffic;
- changing the Vercel pooled URL and expected-identity variables;
- deploying a grants-only build.

Staging still runs `ad7577f`, which reads `TournamentMembership.role`.

## M4: real-PostgreSQL verification of the new SQL (disposable branch, separately authorized)

The fake database in the tests matches queries by text, so the tool's new SQL
has never executed on PostgreSQL. Persistent Beta runs V1, V2, V4, V5 and V6 at
`preflight` (fail-safe), but V3 (the backfill facts) first runs there only
after 0002 commits. Run all of them once, read-only, on the disposable branch,
which already has 0002 and 4 grants:

| | Query | Where it is used | Never run on PostgreSQL before |
| --- | --- | --- | --- |
| V1 | `PB_QUERIES.extras` | every snapshot | yes |
| V2 | `PB_QUERIES.memberships` | every snapshot | yes |
| V3 | `PB_QUERIES.roleGrants` | post-migration snapshots | yes |
| V4 | `PB_QUERIES.activity` | every snapshot | yes |
| V5 | `ACL_RECOVERY_QUERIES.otherAcls` with the owner role | every snapshot | the query has run, not with this parameter |
| V6 | `ACL_RECOVERY_QUERIES.attributes` with the owner role | every snapshot | the query has run, not with this parameter |

`scripts/postgresql/persistent-beta-sql-verification.sql` contains exactly these
query texts with the parameters inlined; a test fails if they drift. It is one
READ ONLY transaction, checks that no transaction ID is assigned, and ends with
ROLLBACK.

Commands, for later authorization only. They are read-only, they target
`br-small-butterfly-b8p5kh9q`, and they need the disposable branch's direct
`read_write` host:

```bash
neon endpoints list --project-id broad-water-07781056 -o json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);for(const e of (j.endpoints??j)){if(e.branch_id==="br-small-butterfly-b8p5kh9q")console.log(["id="+e.id,"type="+e.type,"host="+e.host].join(" "))}})'
```

```bash
psql "host=ep-REPLACE-DISPOSABLE.REGION.aws.neon.tech dbname=neondb user=neondb_owner sslmode=require options='-c default_transaction_read_only=on'" -X -W -v ON_ERROR_STOP=1 -f scripts/postgresql/persistent-beta-sql-verification.sql > "$HOME/trialtab-b610/pb-sql-verification-disposable.txt"
```

Expected on the disposable branch, from PostgreSQL 18.6 catalog semantics and
the B.6.9 fixtures:

- **V1:**
  - Rows only of kind `extension`. Record the names, because they show whether `plpgsql` is the only extension Neon installs here.
  - Any `event_trigger`, `policy`, `row_security`, `publication`, `rule` or `trigger` row is a finding to report, because Persistent Beta would then be refused.
- **V2:** `ADMIN 2`, `JUDGE 1`, `PARTICIPANT 1` (the inherited ADMIN plus three synthetic fixtures).
- **V3:** `grants=4 memberships=4 exact_legacy_grants=4 orphan_grants=0 memberships_without_grant=0 admin_grants=2 non_admin_grants=2 duplicate_grants=0`.
  - The acceptance harness creates its synthetic memberships before running 0002, so all four should be exact legacy backfills.
  - Record the actual values. If any differ, explain the difference before relying on V3, because the backfill history of the disposable branch is not independently recorded.
- **V4:** integers.
  - `other_owner_sessions=0` and `own_tool_sessions=0`: psql's own session is excluded by its PID, and no session uses the placeholder name `trialtab-pb-sql-verification`.
  - `prepared_transactions=0`, `advisory_locks=0`.
- **V5:**
  - The same namespace, database and default rows as the runtime-role query.
  - Two membership rows: `neon_superuser>neondb_owner` and `trialtab_beta_runtime_01>neondb_owner`.
  - The disposable branch's own identity marker isn't part of this query.
- **V6:** one row for `neondb_owner`, with `superuser=f` and `can_login=t`.
- **Z:** `transaction_read_only=on`, `no_transaction_id=t`.

Any SQL error stops the file inside the read-only transaction. Report the
error; do not edit the file or the tool to get past it without review.

## Independent review checklist

- [ ] The pinned target and the forbidden checkpoint IDs are correct, and every Neon response field checked matches the API envelope.
- [ ] Every pinned pre-state value matches the B.6.10a audit: catalog, ACL strings, other ACLs, runtime attributes, membership row, and the extension allowlist.
- [ ] `expectedPbPostState` lets only `_prisma_migrations` and `TournamentRoleGrant` data differ, and pins catalog 24/54/1/31/17/38, the 0002 checksum, and the backfill facts.
- [ ] The migration child environment satisfies `migration-target.ts` exactly. Output is discarded. There is one call, with no retry on any result.
- [ ] Every ambiguous path reports `unknown` or `committed` and does nothing further.
- [ ] The ACL step re-checks sessions, locks and prepared transactions inside the write transaction, before the GRANT.
- [ ] The ACL step sends only the GRANT. The rehearsal ROLLBACK is acknowledged and never verified on the write pool. A lost COMMIT acknowledgement reports `unknown`.
- [ ] Read-only modes never send a write: the shared reader ends in ROLLBACK and checks the transaction ID.
- [ ] No secret reaches this tool's arguments, output, files or the repository. Prisma's schema-engine argument exposure is documented, attested (`CONTROLLED-HOST`), and followed by password rotation.
- [ ] The write-free window cannot be satisfied by zero sessions alone.
- [ ] `migrate` re-runs every precondition after the confirmations and before starting Prisma.
- [ ] The migration runs in its own process group. Timeout, interrupt and leftover descendants terminate the whole group with escalation, and every such result is `unknown`.
- [ ] `validate` refuses to classify while owner sessions, advisory locks, prepared transactions or runtime sessions remain.
- [ ] The checkpoint's data is re-read in `dry-run` and twice in `migrate`.
- [ ] A PostgreSQL minor update is tolerated, and a major change is refused.
- [ ] The M4 SQL file equals the tool's query texts and is read-only.
- [ ] The migration child's environment sets `CHECKPOINT_DISABLE=1`. The installed Prisma's checkpoint guard and fork site match the static test, and the real-CLI test shows no escaped process.
- [ ] Local migration files and the pinned digests (runner, config, schema, lock, `tsconfig.json`, Prisma CLI and its wasm and config entry, `@prisma/config`, `@prisma/engines`, schema engine) are re-checked last, after the post-confirmation network checks. `local_files=PASS` is printed only after that re-check. The pins match the reviewed commit.
- [ ] Every mode refuses any host other than darwin/arm64 before reading anything.
- [ ] `migration_process=STARTED` is printed only for an actual spawn, and it is the password-rotation trigger.
- [ ] Unexpected owner sessions are refused before writes, after the confirmations and after the migration, and the tool's tagged connections are excluded.
- [ ] Snapshots are `REPEATABLE READ, READ ONLY`, and the server confirms the level.
- [ ] Supervision has a hard deadline, and a run without `OUTCOME` or `FAIL` is unknown.
- [ ] The credential rotation procedure covers every branch that may share the owner password.
- [ ] The documented commands, flags, tokens and phrases match the code.
