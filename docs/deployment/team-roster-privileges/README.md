# Team Roster runtime privileges (TeamMember UPDATE, DELETE)

Team Roster management needs two more table privileges for the runtime role.
It needs no migration and changes no schema or data. The release operator runs
every step below by hand. No tool in this repository runs them, and the
application never grants privileges to itself.

## Why

Every Official request runs as `trialtab_official_runtime_01`. The connection is
the PrismaNeon adapter on `TRIALTAB_POSTGRES_DATABASE_URL`, created in
`lib/database/postgresql-prisma.ts`. The O4 grants gave `TeamMember` only
`SELECT, INSERT`, which covered the old add-only participant list. Team Roster
management adds three new writes:

| Operation | Route | SQL as the runtime role | Needs |
| --- | --- | --- | --- |
| Edit participant | `PATCH /api/team-members` | `UPDATE "TeamMember"` | **UPDATE** |
| Remove participant | `DELETE /api/team-members?id=` | `DELETE FROM "TeamMember"` | **DELETE** |
| Import, confirmed "Update" rows | `POST /api/team-roster/import` (APPLY) | `UPDATE "TeamMember"` | **UPDATE** |
| Add participant, import of new rows | `POST /api/team-members`, import APPLY | `INSERT` | already granted |
| Roster view, import preview | `GET /api/team-roster`, import PREVIEW | `SELECT` on `Team`, `TeamMember`, `RoundRoleAssignment`, `TournamentIdentity` | already granted |
| Courtroom edit | `PUT /api/pairings` | `UPDATE "Pairing"` | already granted |

Without the grant, the three new writes fail closed. PostgreSQL returns `42501`,
the API answers `503 SERVICE_UNAVAILABLE`, and nothing changes. An import that
includes even one confirmed update rolls back entirely, including its new rows,
because APPLY is a single transaction. This was rehearsed (see below).

The grant does not weaken any rule. Every handler still re-checks that the
Session is a live ADMIN of the participant's tournament. A participant who has
a Round roster assignment or a claimed participant identity still cannot be
removed: the handler refuses with `409 MEMBER_IN_USE`, and both relations into
`TeamMember` are `ON DELETE RESTRICT`, so the database refuses too. `Team` gets
no `DELETE`. No other table changes.

The repository contract is `POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES` in
`tests/support/postgresql-runtime-role-target.ts`. The frozen
`POSTGRESQL_RUNTIME_ROLE_TABLE_PRIVILEGES_THROUGH_0002` map is unchanged, so the
0002 tools (the runtime ACL recovery, the Persistent Beta 0002 runner and the
read-only audit) and `docs/deployment/official-init/` are unaffected.

## Files

| File | Connect as | Writes |
| --- | --- | --- |
| `tr-check.sql` | `neondb_owner` | none (`READ ONLY`); run before and after the grant |
| `tr-grant.sql` | `neondb_owner` | `GRANT UPDATE, DELETE ON TABLE "public"."TeamMember"`, one transaction |
| `tr-verify-runtime.sql` / `.expected` | `trialtab_official_runtime_01` | none (`READ ONLY`) |
| `tr-revoke.sql` | `neondb_owner` | rollback only |

Run `shasum -a 256 -c SHA256SUMS` in this directory before use.

`tr-grant.sql` refuses to run, exits non-zero and changes nothing in any of these cases:

- the database is not `neondb`;
- the database's identity marker is not the Official one (a Neon child branch inherits it, so rehearse on a child branch);
- `TeamMember` is not exactly `SELECT, INSERT` beforehand.

If both privileges are already present, it prints `ALREADY_GRANTED` and exits 0. Before `COMMIT`, it checks that `TeamMember` has exactly `SELECT, INSERT, UPDATE, DELETE` with no `TRUNCATE`, `REFERENCES` or `TRIGGER`, and that `Team` still has no `DELETE`.

## Required order

The grant comes **before** the code. Pushing to `main` deploys Official, and
the code currently deployed never uses these privileges, so granting first is
safe.

read-only pre-grant check → **grant** → runtime verification → read-only
post-grant check → **push to `main`** → production smoke test.

### Operator session (zsh, at the reviewed commit; nothing secret is typed on a command line)

```zsh
cd "/Users/wuyuxian/Desktop/Mock Trial/trialtab-website" && git status --short && git rev-parse HEAD
PSQL=/opt/homebrew/opt/libpq/bin/psql
OFFICIAL_HOST=ep-sweet-sun-bboxi6jj.c-15.us-east-1.aws.neon.tech
OWNER_CONN="host=$OFFICIAL_HOST dbname=neondb user=neondb_owner sslmode=verify-full sslrootcert=system"
RUNTIME_CONN="host=$OFFICIAL_HOST dbname=neondb user=trialtab_official_runtime_01 sslmode=verify-full sslrootcert=system"
read -rs "TT_OWNER_PW?neondb_owner password: "; echo
cd docs/deployment/team-roster-privileges && shasum -a 256 -c SHA256SUMS
```

1. **Pre-grant check** (read-only):
   `PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q "$OWNER_CONN" -f tr-check.sql | tee /tmp/tr-pre.txt`
   - Expect `identity=PASS`, `migrations=PASS …`, `runtime_role=PASS` and `column_grants=PASS`.
   - Expect `privileges=PRE_GRANT TeamMember=SI Judge=SI Team=SIU`. `Judge=SID` is also accepted if the Judge Deletion grant has already been applied.
   - `UNEXPECTED`, any `FAIL`, or an error means **stop**. Do not edit the files to make them pass.
2. **Grant** (the only write):
   `PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q "$OWNER_CONN" -f tr-grant.sql`
   - Expect `GRANTED: …` and exit 0.
   - `REFUSED: …` (exit 3) means nothing changed; stop.
3. **Runtime verification** (read-only; the runtime role's password is entered at psql's prompt):
   `$PSQL -X -q "$RUNTIME_CONN" -f tr-verify-runtime.sql | diff - tr-verify-runtime.expected && echo MATCH`
4. **Post-grant check** (read-only):
   `PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q "$OWNER_CONN" -f tr-check.sql | tee /tmp/tr-post.txt; diff /tmp/tr-pre.txt /tmp/tr-post.txt`
   - The only difference must be the `privileges=` line, now `POST_GRANT TeamMember=SIUD …`.
   - The `teams=`, `team_members=`, `pairings=` and `round_roles=` counts and digests must be identical. Run the check at a quiet moment: application writes between the two checks also change the digests.
5. **Deploy**: push the Team Roster commit to `main`.
6. **Smoke test** on trialtab.org as an ADMIN, on a test participant you add for the purpose:
   - edit it, then remove it;
   - check that Remove is not offered for a participant who appears on a Round roster.

`unset TT_OWNER_PW` when finished.

### Persistent Beta

If Beta deploys this code, it needs the same privileges for `trialtab_beta_runtime_01`
on the Persistent Beta database. These files are Official-only: the marker check
refuses Beta. Apply the equivalent statement as a separate, separately approved step:
`GRANT UPDATE, DELETE ON TABLE "public"."TeamMember" TO trialtab_beta_runtime_01;`

### Optional rehearsal on a Neon child branch

1. Create a child branch of Official in the Neon console. It inherits the data, the roles, their grants and the identity marker.
2. Run steps 1–4 against the child branch's host. Use credentials you supply locally.
3. Delete the branch afterwards.

The files cannot tell a child branch from its parent. Check the host carefully before step 2.

## Rollback

Normally keep the grant. If the Team Roster code is withdrawn, promote the
previous deployment again: the old code never edits or removes participants, so
it never uses these privileges.

Revoke only if the privilege must be removed. The revoke must come **after** the
code that uses it is gone, or edits and removals return 503:

`PGPASSWORD="$TT_OWNER_PW" $PSQL -X -q "$OWNER_CONN" -f tr-revoke.sql`

## Rehearsal record (2026-11-16, local PostgreSQL 17, scratch cluster)

**Setup:**

- Non-superuser `neondb_owner` (CREATEROLE) owns `neondb`.
- The Official identity marker was set with `o3-marker.sql`.
- `0001`–`0003` were applied with `prisma migrate deploy` (registry checksums).
- The runtime role was created with the reviewed `o4-runtime-role.sql`, plus the Judge `DELETE` grant.
- `o4-verify-runtime.sql` printed the production matrix: `TeamMember=SI`, `Judge=SID`.

**Handlers:** the real handlers ran through the real PrismaNeon adapter as `trialtab_official_runtime_01`, over a local WebSocket relay.

**Before the grant (36/36 as expected):**

- These failed with 503 `SERVICE_UNAVAILABLE`:
  - edit;
  - edit of an in-use participant;
  - remove of an unused participant;
  - import APPLY with a confirmed update, which rolled back atomically and created no rows.
- A raw runtime-role `DELETE` was denied with `42501`.
- These succeeded: add; duplicate-name rejection; import preview; INSERT-only import; repeat import; stale-digest `PLAN_CHANGED`.
- Removing a protected participant returned 409 `MEMBER_IN_USE` (both kinds).
- Unauthorized requests returned 403/404: non-ADMIN Judge, foreign-tournament ADMIN, outsider.
- These were unaffected: pairing create with courtroom, `COURTROOM_IN_USE` (both paths), courtroom edit, Presiding JudgeAssignment, paper ballot create and correction.

**Grant script:**

- These refusals exited 3 with no change: wrong identity marker; wrong database; partial `UPDATE`-only state.
- The grant printed `GRANTED`; a re-run printed `ALREADY_GRANTED`.
- Runtime verification printed `MATCH`, and the full O4-format matrix differed only in `TeamMember=SIUD`.
- Pre/post check: only the `privileges=` line changed, and every data digest was identical.
- `tr-revoke.sql` returned the state to `PRE_GRANT`.

**After the grant (34/34):**

- Edit, edit of an in-use participant, removal of an unused participant, and import with a confirmed update all succeeded.
- A repeat import was all `UNCHANGED` and created and updated nothing.
- Protected removals still returned 409 `MEMBER_IN_USE`.
- A raw `DELETE` of a referenced participant, bypassing the handler's check, was refused by `ON DELETE RESTRICT`. The handler maps that error to `MEMBER_IN_USE`.
- Authorization, Courtroom, Pairings, JudgeAssignment and ballot results were unchanged.

Production runs PostgreSQL 18 behind psql 18. The files use only `\gset`, `\if`, `DO` and `has_table_privilege`, which behave the same on both versions.
