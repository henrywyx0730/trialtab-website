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

**Blocker:** a dedicated, pinned `persistent-beta-migration` tool must be
built and independently reviewed before migration day (see *Required tool*).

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

**Validation (read-only):**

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

## Required tool (to build and review before migration day)

`scripts/postgresql/persistent-beta-migration.ts`, reusing the reviewed
recovery machinery:

- **Pinned target:** project, branch, parent, database, owner, runtime role, the expected marker, and both checksums. Everything else is refused.
- **Neon API checks every run:** branch ID, parent and state, and the endpoint (ID, host, `read_write`, owned by the branch). A child carrying the inherited marker is refused.
- **Hidden TTY input** for the owner password and the API key. Neither is ever taken from the environment or arguments.
- **`preflight`** (read-only, ends in ROLLBACK): the full snapshot of every check in the audit above, plus 0 runtime sessions. Writes a 0600 baseline.
- **`checkpoint-verify`** (read-only): verifies the checkpoint branch through the API and compares its snapshot with the baseline.
- **`migrate`**: re-runs preflight on a fresh connection and requires the state to equal the baseline. A typed branch-scoped phrase follows. It runs `migrate-deploy.ts` exactly once, with the URL passed only in the child's environment, then verifies the history and checksums on a new connection. There is no retry. Any non-zero or lost outcome means `writes=unknown`, followed by read-only investigation.
- **`acl-rehearse` / `acl-apply`**: the only statement is `GRANT SELECT, INSERT, DELETE ON TABLE "public"."TournamentRoleGrant" TO "trialtab_beta_runtime_01"`. There is no REVOKE and nothing touches `neondb_owner`. The pre-state must be owner-default ACL and no runtime privilege. Before COMMIT it requires:
  - runtime exactly `SELECT,INSERT,DELETE` (no column `UPDATE`/`REFERENCES`);
  - owner all eight privileges, in the ACL entry and effectively;
  - every other ACL, membership, attribute, migration row, marker and fingerprint unchanged.

  Rehearse uses explicit ROLLBACK and then verifies on a new connection.
- **`postflight`** (read-only, new process):
  - catalog 24/54/1/31/17/38;
  - history 0001 + 0002 with both checksums;
  - backfill exactly one `legacy:<membershipId>:<role>` grant per membership, with the same role and `createdAt`, and no other grants;
  - every pre-existing table's count and fingerprint equal to the baseline;
  - runtime privileges exactly matching the repository contract on all 24 tables plus `_prisma_migrations`;
  - owner all eight on all 24 tables.

No synthetic fixtures; no marker change; no runtime-role change other than the one GRANT.

## Migration-day order (each step separately authorized)

1. Freeze writes. No testers are invited. The operator, who holds the only membership, does not use the app. Prefer closing Beta ingress if the deployed build is unknown.
2. Run the deployment and traffic checks above. `preflight` must show 0 runtime sessions.
3. Run `preflight` to capture the baseline.
4. Create the checkpoint and run `checkpoint-verify` (must print `CHECKPOINT_IDENTICAL`).
5. Run `migrate`. It re-verifies the database, owner and endpoint on a fresh connection.
6. `migrate` runs 0002 once, through the guarded deploy.
7. `migrate` verifies history and checksums.
8. `postflight` (partial) verifies the backfill.
9. Run `acl-rehearse`, then `acl-apply`.
10. `acl-apply` verifies owner privileges are not degraded (inside the transaction).
11. `acl-apply` verifies the runtime privilege contract (inside the transaction).
12. Run full `postflight` to confirm catalog and data integrity.
13. Optionally run `neon branches schema-diff` against `br-small-butterfly-b8p5kh9q` (read-only) as an extra check: only ACL and marker differences are expected. Repeat `postflight` from a new process.
14. Reopen traffic only after acceptance. If the deployed build is older than `4e29a12`, deploy the reviewed grant-based build first, with separate authorization.

On any `FAIL`, stop. On `writes=unknown`, investigate read-only only: run
`postflight`, the audit SQL, and the `_prisma_migrations` 0002 row via section
B. Never retry, reset, or re-run a write step blindly.
