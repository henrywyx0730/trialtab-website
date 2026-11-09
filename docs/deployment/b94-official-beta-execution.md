# B.9.4 — Official / Public Beta Execution Runbook

Status: **preflight only.** Every operation below is a proposal that needs its own fresh authorization.
Inventory taken read-only on **2026-11-08** from the Vercel CLI/API (`vercel@65.11.0`), the Neon API, the GitHub API and public DNS. No remote resource was changed.

Approved topology (2026-11-08):
- `trialtab.org` / `www` = **Official** (new project, new isolated database).
- `beta.trialtab.org` = **public Beta** (new project on the Persistent Beta database).
- `staging.trialtab.org` = protected and **unchanged**.

Secrets, passwords, connection strings, tokens and OTPs never appear in this document or in any command output.

---

## A. Verified current inventory

### Repository
| Item | State |
| --- | --- |
| Local HEAD | `4c3ff7c`, **5 commits ahead** of `origin/main` (`4910c38`, `425cc57`, `5ac9dd2`, `32774b7`, `4c3ff7c`); not pushed |
| Working tree | Clean except the untracked `docs/database/official-roster-witness-persistence-proposal.md`, which is preserved |
| PostgreSQL migrations | `0001_complete_foundation`, `0002_add_tournament_role_grants` only; registry (`scripts/postgresql/migration-registry.ts`) refuses anything else |
| Build modes | Beta and Official production builds both pass locally at the release code (B.9.2) |
| GitHub workflows | `linux-container-validation.yml` and `postgresql-migrate.yml`, **both `workflow_dispatch` only** (no push trigger) |
| GitHub environments | `staging` (custom branch policy; secret `TRIALTAB_POSTGRES_DIRECT_URL`). **No `production` environment.** No repository webhooks |
| Local Vercel link | `.vercel/project.json` → `trialtab-staging` (git-ignored) |

### Vercel (team `henry-wu-s-projects`, `team_4StlIi4y9Iq2CwelEtcixk8p`)
| Project | ID | Protection | Git link | Production deployment |
| --- | --- | --- | --- | --- |
| `trialtab-staging` | `prj_e5AMYSj9A4u1qAjY0wSRzrQfYevn` | Vercel Authentication `all` | none (CLI deploys only) | `dpl_3EgB1j8zv5u6db1MKqdYiPBv9o31` (`b7120ae`) |
| `trialtab-coming-soon` | `prj_NBQTEsjlcIHzVDp5a9OM9yfUQiMq` | `all` | none | `dpl_GcTA5PvBvy93eGbLbv9zW9r6bago` |
| `vercel-beta-verify` | `prj_Fmq6MUAgjeMxri2Dl7vYihtShb72` | `all` | none | (verification tool project; untouched) |

Four other, unrelated team projects exist and are out of scope.

**There is no Official project and no public Beta project.**

| Domain | Project | Routing | Public HTTP today |
| --- | --- | --- | --- |
| `trialtab.org` | coming-soon | Redirects to `www.trialtab.org` | **302 to Vercel SSO** (not public) |
| `www.trialtab.org` | coming-soon | `dpl_GcTA5…` | **302 to Vercel SSO** |
| `staging.trialtab.org` | staging | `dpl_3EgB1j8…` | 302 to Vercel SSO (intended) |
| `beta.trialtab.org` | — | no alias, **no DNS record** | — |

Environment variables:
- `trialtab-staging` has **32 names**, all on the production target: the full Beta set in `vercel.md`, plus marketplace-injected `KV_REST_API_URL`, `KV_REST_API_TOKEN`, `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL` and `REDIS_URL`. There are no marketplace Postgres variables.
- `trialtab-coming-soon` has **0**.

Marketplace integrations: Upstash `icfg_FpZOc1qtoDOhuqiSHMbczQnP` and Neon `icfg_W8DVXNQp0ul4yk7jh4DKAl2C`, both "selected projects".

### Neon (organization `org-frosty-math-75091667`, **free plan, managed by Vercel**)
| Project | ID | Notes |
| --- | --- | --- |
| `trialtab-neon-staging` | `broad-water-07781056` | aws-us-east-1, PG 18, **6 h history retention**, 1 GiB branch limit, 0.25 CU max |
| `trialtab-neon-poc` | `wispy-art-35592528` | Proof of concept; out of scope |

| Branch | ID | State | Roles / database |
| --- | --- | --- | --- |
| Persistent Beta | `br-sweet-bonus-b8zw7grz` | ready | `trialtab_beta_runtime_01`, `neondb_owner` / `neondb`; endpoint `ep-hidden-glade-b85kc0qk` |
| Recovery checkpoint (pre-0002) | `br-misty-feather-b89fp502` | ready | Preserved |
| main | `br-steep-violet-b83z6msb` | ready, default | `neondb_owner` |
| migration-acceptance child | `br-small-butterfly-b8p5kh9q` | ready | — |
| two pre-provisioning snapshots | `br-shy-cloud-b8iyw6vg`, `br-noisy-wildflower-b8n56l3l` | archived | — |

**No Official database, branch, project or runtime role exists.** Persistent Beta migration history (0001, 0002) was verified read-only in B.8.4/G1; it was not re-queried here (that needs the operator password).

### Other providers
| Provider | State |
| --- | --- |
| DNS | `trialtab.org` uses **Cloudflare nameservers**; records are DNS-only and point at Vercel. Adding `beta` needs a **Cloudflare** record. Apex and `www` already resolve to Vercel, so a domain move between Vercel projects needs **no DNS change**. |
| Resend | **UNVERIFIED** (no CLI). Public DNS has **no Resend records** (DKIM `resend._domainkey`, `send.` MX, SPF) anywhere under `trialtab.org`. The staging sender must be on another domain or a Resend test domain, so **delivery to external Judges is unproven.** |
| Upstash | **UNVERIFIED** (no CLI). Staging uses the marketplace Upstash resource; its namespace value was not read (it must end in `:beta`). |

---

## B. Missing resources

1. A **verified Resend sending domain** under `trialtab.org` (DNS in Cloudflare), with sender identities and a webhook for each of Official and Beta.
2. **Official database:** an isolated Neon database with its own owner, a **least-privilege runtime role**, an `official` identity marker, and migrations 0001/0002.
3. An **Official Upstash** resource (or a namespace ending in `:official`; a separate resource is recommended).
4. A **Vercel project `trialtab-official`** with the Official variable set, Standard Protection (custom domains public, `*.vercel.app` protected), and no Git link.
5. A **Vercel project `trialtab-beta`** with the Beta variable set and its own keyrings, a namespace ending in `:beta`, and its own Resend webhook.
6. A dedicated public-Beta runtime role on Persistent Beta (recommended), with the same privilege map as `trialtab_beta_runtime_01`.
7. A Cloudflare DNS record for `beta.trialtab.org`.
8. Optionally, a GitHub `production` environment, only if Official migrations will run through `postgresql-migrate.yml`.
9. **Code (B.9.5, implemented, pending commit):** `scripts/first-tournament-database.ts` previously accepted only the `staging` environment and the branch named `main`. It now also accepts an explicitly confirmed Official production target (see O8). `admin-bootstrap` already accepts Official.

---

## C. Official provisioning (dependency order)

Each step below is preconditions → read-only check → mutation → expected result → abort if → rollback, and **needs fresh authorization**.

**O1. Resend domain for `trialtab.org`** (Resend + Cloudflare DNS)
- Pre: Resend account access.
- Check: `dig` the DKIM, `send.` MX and SPF records are absent (they are today).
- Mutation: add the domain in Resend; add exactly the records Resend lists in Cloudflare, **DNS-only**.
- Expect: Resend shows the domain as Verified.
- Abort: a record conflicts with existing mail.
- Rollback: delete the added records and the domain.

**O2. Official Neon database** (new isolated project recommended; see §I)
- Pre: none (the B.9.5 code change is needed only for O8).
- Check: confirm the Neon project limit in the console, because the org is Vercel-managed. If creation is Vercel-marketplace-only, create it from Vercel Storage **without connecting it to any project**, so no variables are injected.
- Mutation: create the project/database and record its project ID, branch ID, database and direct host.
- Expect: an empty database.
- Abort: it would connect to an existing Vercel project automatically.
- Rollback: delete the new project (it holds no data).

**O2 is done (B.9.6B.1, verified read-only through the Neon API):**

| Field | Value |
| --- | --- |
| Project | `trialtab-neon-official`, `odd-cell-70703269`, Vercel-managed |
| Region / PostgreSQL | `aws-us-east-1` / 18 |
| Branch | `main`, `br-wispy-thunder-bbzu6f4e` (default; Vercel restricts its deletion) |
| Endpoint | `ep-sweet-sun-bboxi6jj`, read-write |
| Direct host | `ep-sweet-sun-bboxi6jj.c-15.us-east-1.aws.neon.tech` |
| Pooled host | `ep-sweet-sun-bboxi6jj-pooler.c-15.us-east-1.aws.neon.tech` |
| Database / owner | `neondb` / `neondb_owner` (the only role) |
| Plan limits | 6 h history, 0.25 CU |

**Never use Vercel Storage "Connect" for this database.** It would inject owner-credential variables (`DATABASE_URL`, `POSTGRES_*`) into a project.

O3 and O4 were rehearsed end to end on a disposable PostgreSQL 18.6 cluster modelled on Neon, with the files in `docs/deployment/official-init/` (B.9.6B.1, 52 of 52 checks).

**Operator session (O3–O4; zsh in Terminal.app at the reviewed commit; nothing secret is typed on a command line):**

```zsh
cd "/Users/wuyuxian/Desktop/Mock Trial/trialtab-website" && git status --short && git rev-parse HEAD
PSQL=/opt/homebrew/opt/libpq/bin/psql                       # psql 18 (\getenv, sslrootcert=system)
OFFICIAL_HOST=ep-sweet-sun-bboxi6jj.c-15.us-east-1.aws.neon.tech
OWNER_CONN="host=$OFFICIAL_HOST dbname=neondb user=neondb_owner sslmode=verify-full sslrootcert=system"
read -rs "TT_OWNER_PW?neondb_owner password: "; echo          # hidden; from the Neon console
[[ "$TT_OWNER_PW" =~ '^[A-Za-z0-9_]+$' ]] || echo "STOP: password needs URL encoding"
cd docs/deployment/official-init && shasum -a 256 -c SHA256SUMS && cd -
```

**O3. Official identity marker + migrations 0001/0002** (one authorization covers O3.1–O3.4)
- O3.0 rollback point: record `T0=$(date -u +%Y-%m-%dT%H:%M:%SZ)` immediately before O3.2.
- O3.1 read-only preflight:
  - `PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q -At -F ' ' "$OWNER_CONN" -f docs/deployment/official-init/o3-preflight.sql`
  - Expect exactly `18 neondb neondb_owner t 0 t f 0` (PostgreSQL 18, no comment, no tables, no history, PUBLIC has no TEMPORARY, no runtime role yet).
  - Anything else: **stop**. If only `public_temporary` is `t`, a separately approved `REVOKE TEMPORARY ON DATABASE neondb FROM PUBLIC` is needed, because the runtime contract requires that the runtime role has no TEMPORARY privilege.
- O3.2 identity marker. The marker **must** come before migrations, because `migrate-deploy` refuses a database without one (rehearsed).
  - ``MARKER=$(node --import tsx -e "const m=await import('./lib/database/postgresql-database-identity.ts');process.stdout.write(m.createPostgresqlDatabaseIdentityComment({databaseName:'neondb',branchId:'br-wispy-thunder-bbzu6f4e',dataPartition:'official'}))")``
  - `echo "$MARKER"` must print exactly the third line of `o3-verify.expected`.
  - `PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q -At "$OWNER_CONN" -v marker="$MARKER" -f docs/deployment/official-init/o3-marker.sql`
  - Expect `1` and then `t`. The file refuses to run if a comment already exists.
- O3.3 migrations, using the owner and the direct URL; `migrate-deploy` does not load `.env`:
  ```zsh
  export TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT=production TRIALTAB_POSTGRES_EXPECTED_DATABASE=neondb \
    TRIALTAB_POSTGRES_EXPECTED_HOST=$OFFICIAL_HOST TRIALTAB_POSTGRES_EXPECTED_ROLE=neondb_owner \
    TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID=br-wispy-thunder-bbzu6f4e TRIALTAB_POSTGRES_EXPECTED_DATA_PARTITION=official \
    TRIALTAB_POSTGRES_MIGRATION_CONFIRM="production:neondb@$OFFICIAL_HOST"
  export TRIALTAB_POSTGRES_DIRECT_URL="postgresql://neondb_owner:${TT_OWNER_PW}@$OFFICIAL_HOST/neondb?sslmode=require"
  npm run db:migrate:postgresql
  ```
  - Before connecting, the registry refuses any unapproved local migration.
  - After connecting, the marker, role and history are verified both before and after Prisma runs.
- O3.4 verify (read-only):
  - `PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q "$OWNER_CONN" -f docs/deployment/official-init/o3-verify.sql | diff - docs/deployment/official-init/o3-verify.expected && echo MATCH`
  - This checks: history exactly 0001/0002 with their checksums; 24 tables / 54 indexes / 31 FKs / 17 enums / 38 CHECKs; no unvalidated constraints; every table owned by `neondb_owner`; 0 Tournaments; and the marker. PostgreSQL 18 also records NOT NULL constraints in `pg_constraint` (type `n`); every TrialTab count filters by type, so they are not counted.
- Abort: any non-`MATCH`, registry error or marker mismatch. Do not retry with altered values.
- Rollback (before any data exists):
  - with separate authorization, `neon branches restore br-wispy-thunder-bbzu6f4e ^self@$T0 --project-id odd-cell-70703269 --preserve-under-name official-pre-init-backup`, within the 6-hour window;
  - this is not in Vercel's restricted actions for this branch, but confirm in the console first;
  - do not drop `neondb`, because the Vercel integration owns it.

**O4. Official runtime role `trialtab_official_runtime_01`**
- Create it **with SQL as `neondb_owner`, never in the Neon console or API**:
  - Console- or API-created roles become members of `neon_superuser`.
  - The SQL path reproduces the Persistent Beta runtime-role profile: NOINHERIT, no administrative attributes, no `neon_superuser` membership, and `neondb_owner` holding only ADMIN on it.
  - Neon rejects pre-hashed passwords, so psql's `\password` cannot be used. The plain-text password goes only through `TT_RUNTIME_PW`, read by psql's `\getenv`.
- O4.0 password:
  - Generate a 40+ character password of letters and digits in the password manager, and store it there as the Official runtime credential.
  - Then `read -rs "TT_RUNTIME_PW?runtime password: "; echo; export TT_RUNTIME_PW`.
- O4.1 create and grant, in one transaction:
  - `PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q "$OWNER_CONN" -f docs/deployment/official-init/o4-runtime-role.sql`
  - The grants are `o4-grants.sql`, generated from `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES`; `SHA256SUMS` pins the reviewed copy.
- O4.2 verify (read-only), through both the direct and the pooled host:
  ```zsh
  for H in $OFFICIAL_HOST ep-sweet-sun-bboxi6jj-pooler.c-15.us-east-1.aws.neon.tech; do
    PGPASSWORD="$TT_RUNTIME_PW" $PSQL -X -q "host=$H dbname=neondb user=trialtab_official_runtime_01 sslmode=verify-full sslrootcert=system" \
      -f docs/deployment/official-init/o4-verify-runtime.sql | diff - docs/deployment/official-init/o4-verify-runtime.expected && echo "MATCH $H"
  done
  ```
  - Expect two `MATCH` lines: the exact role attributes and the 24-table matrix, including no access to `_prisma_migrations`.
  - The pooled check is the first live proof that the SQL-created role works through Neon's pooler. Beta's runtime role does, but that was never re-tested here.
- O4.3 end the owner session: `unset TT_OWNER_PW TRIALTAB_POSTGRES_DIRECT_URL`. The owner credential is not needed again for O5–O9.
- Rollback: `DROP ROLE trialtab_official_runtime_01` as the owner, after revoking its grants, or the O3 restore.

**O4.4 Recovery checkpoint** (separate authorization; recommended before O8 and again before the §J import)
- `neon branches create --project-id odd-cell-70703269 --parent br-wispy-thunder-bbzu6f4e --name official-post-init-<yyyymmdd> --no-compute`
- With no compute, no application can connect to it.
- It inherits the `br-wispy-thunder-bbzu6f4e` marker. Never attach a compute or credentials to it without replacing that marker first.
- The free plan's 6-hour history is a short restore window for a live tournament. A longer window needs a plan change through Vercel, which is your decision.

**O5. Official Upstash** resource (or namespace)
- Mutation: create it without connecting it to any project.
- Expect: a REST URL and token for use only in O6; namespace `trialtab:auth:v1:official`.

**O6. Vercel project `trialtab-official`**
- Mutation: create the project with no Git link and Standard Protection (`all_except_custom_domains`). Set the production variables exactly as in `docs/deployment/vercel.md` ("Production application variables"):
  - `NUMT_PUBLIC_APP_ORIGIN=https://trialtab.org`, `NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN=https://trialtab.org`, `NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN=https://beta.trialtab.org`;
  - **new** CSRF/OTP/activation keyrings;
  - Official Resend key, senders and webhook secret;
  - Official Upstash values;
  - the runtime-role pooled URL and the expected database/host/role/branch.
- Check: the variable **names** list matches the table, and there are no `DATABASE_URL`, `KV_*`, `POSTGRES_*` or bypass/dev variables.
- Rollback: delete the project.

**O7. Deploy Official without a domain** (§E)
- Mutation: `vercel deploy --prod --skip-domain --meta trialtabRevision=<full sha>`.
- Expect: READY; `/api/health/ready` returns ready through `vercel curl`.
- Abort: readiness fails (mode, partition, origin, marker or namespace).
- Rollback: none needed; no domain is attached.

**O8. Create the Official NUMT 2026 Fall tournament** (B.9.5 Official target)
- Pre: the B.9.5 code is in the operator's checkout; O3 and O4 are done; **O8 runs before O9**, because the ADMIN bootstrap grant makes the database non-empty.
- Choose the Official Tournament ID once, in lowercase letters, digits and `-`, 3–64 characters (for example `numt-2026-fall`). It is a new Official identifier, not the Beta database ID. Read the name, round count and format from the Beta NUMT 2026 Fall Tournament; do not assume them.
- Target (operator terminal only; never in command arguments). `first-tournament` and `admin-bootstrap` load `.env` for any variable that is unset, and this repository's `.env` defines `DATABASE_URL`, which the target guard refuses. So `export DATABASE_URL=` (empty) first; an empty value is not overridden (rehearsed in B.9.6B.1). Both URLs use the O4 runtime role and the `TT_RUNTIME_PW` value:
  - `TRIALTAB_DATABASE_BACKEND=postgresql`; `TRIALTAB_POSTGRES_DATABASE_URL` / `TRIALTAB_POSTGRES_DIRECT_URL` for the **O4 runtime role**, never `neondb_owner`;
  - `TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT=production` with its matching `TRIALTAB_POSTGRES_MIGRATION_CONFIRM`, and `TRIALTAB_POSTGRES_EXPECTED_{BRANCH_ID,DATABASE,HOST,ROLE}` plus `_DATA_PARTITION=official`, all copied from O2/O4;
  - `TRIALTAB_APPLICATION_MODE=official`, `TRIALTAB_DATA_PARTITION=official`, `NUMT_PUBLIC_APP_ORIGIN=https://trialtab.org`, `NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN=https://trialtab.org`, `NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN=https://beta.trialtab.org`;
  - `TRIALTAB_FIRST_TOURNAMENT_TARGET_CONFIRM=production:official:<branch id>:<database>@<direct host>:<tournament id>`.
- Refused before any query: a staging-project branch ID or endpoint (Persistent Beta, its checkpoint, staging main, disposable or archived branches), `neondb_owner` or the Beta runtime role, a mode, partition or origin that is not Official, Vercel runtime markers, a missing or invalid Tournament ID, or a confirmation that does not match exactly. The branch **name** is not checked, so a new project's default branch named `main` is fine.
- Refused after connecting, before any write: the database's identity marker is not `official` with the exact branch ID and database, the current role is not the expected role, or the role lacks SELECT on all 24 application tables or INSERT on `Tournament`.
- Check: `node --import tsx scripts/first-tournament.ts preflight --tournament-id <id> --name <name> --rounds <n> --format <4v4|6v6> --ranking-formula opponent_adjusted_v2`. Expect `Target context: official` and an eligible, empty database.
- Mutation: the same command with `create … --confirm CREATE_FIRST_TOURNAMENT`. It runs in one transaction under an advisory lock and inserts exactly one Tournament with the exact ID. It creates no accounts and no invitations, and sends no email.
- Retry: re-running `create` with the identical ID and configuration prints `already provisioned … No data was written.` Any other ID or configuration, or any other row in the database, is refused with `DATABASE_NOT_EMPTY`. Nothing is ever overwritten.
- Expect: exactly one Tournament, carrying the chosen ID, name, round count, format and `opponent_adjusted_v2`.
- Then: O9 uses this ID, and the B.9.3 importer (§J) targets it with `--environment official --tournament-id <id> --expect-format … --expect-rounds …`.
- Abort: any `CONFIGURATION_ERROR` or `DATABASE_NOT_EMPTY` on the first run. Do not work around it.
- Rollback: before O9, drop and recreate the empty database (O3 again); after O9, none (escalate).

**O9. Official ADMIN bootstrap**
- Mutation: `admin-bootstrap create --tournament-id <Official id> --email <owner>`. The grant lasts 30 minutes, and the owner completes it at `https://trialtab.org/admin/bootstrap` **after the H1 cutover**.

**O10. Domain cutover:** see §H.

## D. Public Beta provisioning (dependency order)

**B0. Fresh Persistent Beta checkpoint**
- Mutation: create branch `persistent-beta-pre-public-20261110` from `br-sweet-bonus-b8zw7grz`.
- Note: with 6 hours of history retention, this branch is the real rollback point. Keep `br-misty-feather-b89fp502`.
- Abort: the branch limit is reached (6 branches exist today).

**B1. Public-Beta runtime role on Persistent Beta** (recommended, e.g. `trialtab_beta_public_runtime_01`)
- Pre: a fresh checkpoint (B0) **before any production write**.
- Mutation: create the role and grant the privilege map.
- Check: privilege matrix; not the owner.
- Rollback: drop the role.
- Note: the staging role stays as it is.

**B2. Vercel project `trialtab-beta`**
- Mutation: create the project with no Git link and Standard Protection. Set the Beta variable set:
  - `NUMT_PUBLIC_APP_ORIGIN=https://beta.trialtab.org`, `NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN=https://beta.trialtab.org`, `NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN=https://trialtab.org`;
  - mode and partition `beta`;
  - **new** keyrings (never copy staging's);
  - namespace `trialtab:auth:v1:public:beta`, which can live in the existing Upstash resource;
  - the Beta Resend key, senders and webhook secret;
  - pooled URL for the B1 role; expected branch `br-sweet-bonus-b8zw7grz`, host `ep-hidden-glade-b85kc0qk.c-14.us-east-1.aws.neon.tech`, database `neondb`.
- Check: names only; no marketplace connection; no owner role; no main-branch host.
- Rollback: delete the project.

**B3. Deploy Beta without a domain** (§E), then readiness through `vercel curl`.

**B4. Cloudflare record** `beta` → the value Vercel shows when the domain is added (DNS-only). **B5. Attach `beta.trialtab.org`** to `trialtab-beta` and promote (§H).

## E. GitHub sync and clean-export deploy (as used for B.8.2)

1. The **user** pushes `main` fast-forward (`git push origin main`, never force). Afterwards, check that the remote head is the intended SHA.
2. Export clean: `git archive <full sha> | tar -x -C <empty temp dir>`, then write `.vercel/project.json` for the **target** project in that directory only.
3. Dry check: the file count equals `git ls-tree -r <sha>`, and the export contains no `.env*`, `*.db`, `data/`, `*.xlsx` or `tmp-*`.
4. `npx --no-install vercel@65.11.0 deploy --prod --skip-domain --meta trialtabRevision=<full sha> --scope henry-wu-s-projects --yes`.
5. Verify `readyState=READY` and `meta.trialtabRevision`; check readiness through `vercel curl`; then promote only after §G.

## F. Pre-deployment configuration checks (read-only)

For each project:
- The variable **names** match `vercel.md` for its mode.
- Mode, partition and public mode agree.
- `NUMT_PUBLIC_APP_ORIGIN` equals that mode's origin.
- The namespace ends in `:<mode>`.
- No `DATABASE_URL`, `KV_*`, `POSTGRES_*`, development bypass or trusted-proxy secret.
- Protection is `all_except_custom_domains`.
- The project is not connected to any marketplace integration.

## G. Post-deployment gates (before any domain moves)

1. `/api/health/live` and `/api/health/ready` both return 200 through `vercel curl`.
2. `meta.trialtabRevision` is the pushed SHA.
3. Without a session, protected APIs return 401.
4. After cutover:
   - OTP sign-in works on the exact origin, and the cookie is `__Host-` and host-only;
   - CSRF rejects a foreign origin;
   - the mode switcher links to the other exact origin;
   - a Resend test to an external address arrives from the verified domain;
   - a signed webhook returns 2xx.

## H. Domain cutover and rollback

- **H1 Official:** remove `trialtab.org` and `www.trialtab.org` from `trialtab-coming-soon`, add them to `trialtab-official` with **`www` → apex 308**, then promote the gated deployment.
  - DNS needs no change.
  - The site is SSO-protected today, so there is no public audience during the move.
  - Rollback: move both domains back to `prj_NBQTEsjl…` (`dpl_GcTA5…`).
- **H2 Beta:** add `beta.trialtab.org` to `trialtab-beta` (after B4), then promote.
  - Rollback: remove the domain or delete the record.
- **Never** move a domain to a deployment that hasn't passed §G.
- Staging is not touched.

## I. Isolation verification

- **Official** must be in a **different Neon project or database** from Persistent Beta, with a different role, marker (`official`), pooled host, keyrings, namespace and Resend webhook. Verify each on both sides by comparing **names and IDs only**.
- **Rehearse:** write a ballot in a Beta rehearsal tournament and prove it is absent from Official, and the reverse.
- **Shared-database risk** (staging and public Beta both on Persistent Beta):
  - Both run against the same schema (0002).
  - Staging rehearsals must stay in `trialtab-beta-acceptance-test`.
  - Serializable writes and the importer's plan digest prevent duplicate writes.
  - Sessions are host-only, so cookies don't cross hosts.
  - Separate keyrings mean CSRF tokens differ.
  - Accepted residual: a stolen session token from one host would also be valid on the other.
  - Do not deploy schema changes to staging while public Beta is live.

## J. Real data and invitations (separate approvals, after §G and §H)

1. Create a fresh checkpoint (B0).
2. Beta: `numt-import plan`, then `apply --confirm-plan`, then `verify` (`docs/operations/numt-fall-import.md`).
3. Official: create the Official tournament (O8), then mirror teams, participants and pairings with the importer, then `verify --expect-structure <Beta digest>`.
4. Send one **pilot** invitation per mode from the Judges page (Caldecott on Official; one Beta Judge), then confirm activation, sign-in and Portal access.
5. Remaining invitations, in batches.
6. Run the reconciliation rehearsal (`docs/operations/scoring-reconciliation.md`).

## K. Authorizations (one at a time)

1. Push `main`.
2. B.9.5 code.
3. O1 Resend + DNS.
4. O2 Official database.
5. O3 marker + migrations.
6. O4 role.
7. O5 Upstash.
8. O6 project + variables.
9. O7 deploy.
10. B0 checkpoint.
11. B1 role.
12. B2 project + variables.
13. B3 deploy.
14. B4 DNS.
15. H1/H2 cutovers, separately.
16. O8 tournament.
17. O9 bootstrap.
18. Each import apply.
19. Pilot invitations.
20. Bulk invitations.

## L. Critical path to November 15

| Date | Work |
| --- | --- |
| Nov 8 | Decisions; B.9.5 code; push |
| Nov 9 | O1 (DNS propagation), O2–O5, B0–B1 |
| Nov 10 | O6–O7, B2–B4; §F/§G gates |
| Nov 11 | H1/H2 cutovers; O8, then O9; Beta import (needs Fall files) |
| Nov 12 | Official mirror; pilot invitations; Portal acceptance |
| Nov 13 | Bulk invitations; full rehearsal |
| Nov 14 | Buffer; contingency drills; freeze |
| Nov 15 | Sign-off |
