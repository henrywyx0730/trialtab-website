# Independent Comments release (PostgreSQL 0004)

This release lets a Judge save a Comment for an item before its score is
entered. Such a draft row is stored with `Score.value = NULL`, never zero. The
owner performs every step below manually. Steps marked **APPROVAL** change
something and need the owner's explicit go-ahead at that moment.

## Files in this directory

| File | Purpose |
|---|---|
| `schema-state-check.sql` | Read-only. Shows the **actual** schema (0002 table, 0003 column, 0004 nullability, catalog, runtime privileges) next to the **recorded** `_prisma_migrations` history. |
| `readonly-check.sql` | Read-only. Shows history, blank-score rows, recent Ballot activity, and submitted-Ballot digests. Prints counts and digests only. |
| `release-0004.zsh` | Guarded wrapper with the steps `check`, `backup`, `migrate`, and `beta-grant`. |

How `release-0004.zsh` handles safety:
- The password is typed at a hidden prompt.
- Logs and backups are written to `~/TrialTab-release-0004` (mode 700), outside
  the repo and outside iCloud.
- Writes need a typed confirmation, plus a check log and a verified backup from
  the last 2 hours.

## Database findings (owner, read-only, 2026-11-21)

| | Official `odd-cell-70703269` | Persistent Beta `broad-water-07781056` |
|---|---|---|
| Recorded migrations | 0001, 0002, 0003 | **0001 only** |
| `Score.value` | NOT NULL | NOT NULL |
| Ballots (submitted / draft) | 30 / 0 | 0 / 0 |
| Score rows with NULL value | 0 | 0 |
| History retention | 6 h | 6 h |

### Why Beta shows only 0001

1. **0003 was never applied to Persistent Beta, by design.**
   - The 0003 release ran only against Official and an Official rehearsal
     branch. Its logs record host `ep-sweet-sun-bboxi6jj`.
   - `docs/database/postgresql-migration-registry.md` records the decision to
     keep every Persistent Beta tool pinned to 0002. The 0002 runner refuses any
     checkout that contains 0003.
   - No release step since then has targeted Persistent Beta.
2. **0002 is recorded in the repo as applied on Persistent Beta.**
   - `docs/deployment/b94-official-beta-execution.md` states that the history
     (0001, 0002) was verified read-only in B.8.4/G1 on branch
     `br-sweet-bonus-b8zw7grz` (endpoint `ep-hidden-glade-b85kc0qk`).
   - The `broad-water` project's **default** branch is `main`
     (`br-steep-violet-b83z6msb`). That branch is Persistent Beta's parent and
     sits at 0001.
   - A query through the project's default connection would therefore show
     0001 only.
   - **This is unconfirmed.** Persistent Beta may also really be behind.
     Step B0 resolves it. Do not assume either answer.
3. **Beta is live** (`beta.trialtab.org/api/health/ready` returns `{"ok":true}`).
   That check only runs `SELECT 1`, so it says nothing about the schema.

### Do 0002 and 0003 have to come before 0004 on Beta?

Yes: in order, never skipped.
- `prisma migrate deploy` applies pending migrations strictly in sequence.
- The repo's wrapper refuses any recorded history that is not an approved
  prefix. A hand-applied 0004 on a 0001 database would block every later
  migration.
- The current application code also needs 0002 (`TournamentRoleGrant`, used by
  authorization) and 0003 (`TournamentIdentity.retiredAt`, read on every
  identity query).

0004's own SQL does not depend on them. On a database at 0001, one
`migrate deploy` applies 0002, 0003 and 0004 in order. This was rehearsed on
PostgreSQL 18:
- all existing rows are unchanged;
- 0002 backfills one `TournamentRoleGrant` per `TournamentMembership`;
- the catalog ends at 24 / 54 / 31 / 17 / 38.

The migrations alone are not enough for Beta. Afterwards the Beta runtime role
has **no** privileges on `TournamentRoleGrant`, and lacks `DELETE` on `Judge`
and `UPDATE, DELETE` on `TeamMember`, so the `beta-grant` step must follow.

### Beta is decoupled from this release

Pushing to `main` deploys only Official. The `trialtab-beta` and
`trialtab-staging` projects are not Git-linked; confirm this in step P1.

The Official release therefore needs only Official's 0004. The Beta catch-up
(Phase B) is a separate phase with its own approvals. Until it is done, **do not
deploy this code to Beta.**

## Compatibility (Official)

| Combination | Result |
|---|---|
| Current code (952ecf4) on the migrated schema | Works unchanged. It never writes NULL. Verified with Prisma 7 against migrated data. |
| New code on an unmigrated schema | Draft saves containing a Comment-only item fail. Never push before migrating. |
| Current code after new code wrote a Comment-only row | That Judge cannot open the draft. Prisma 7 returns `value: null` and the old Judge Portal rejects the Ballot. Submitted Ballots are unaffected. |

## Recovery options (6-hour retention)

Neon point-in-time restore reaches back only 6 hours. A problem found later
cannot be undone that way. Before changing either database, create **two
durable recovery points** in addition to the 6-hour window.

1. **Neon recovery branch** (APPROVAL; a Neon write, no data change). This is a
   copy-on-write branch at the current point. It keeps that state indefinitely,
   beyond the 6-hour window, until the branch is deleted.
   - It counts toward the project's branch limit. Check with
     `neon branches list` first.
   - If the project is at its limit, do not delete anything without a separate
     decision. Rely on recovery points 2 and 3 instead.
   - Always pass `--no-secrets`, because the CLI prints credentials by default.
2. **Logical backup** (`release-0004.zsh <target> backup`). This is read-only
   on the database and holds a consistent snapshot.
   - It writes a `pg_dump` custom-format file. The file contains participant
     data and is kept in `~/TrialTab-release-0004/backups` (mode 700).
   - It is verified with `pg_restore --list` and a SHA-256.
   - It restores into a new Neon branch or database. The runtime role must
     exist there first.
   - A dump → restore → compare round trip was rehearsed on PostgreSQL 18:
     digests identical, grants included.
3. **Point-in-time restore**, within 6 hours, to a recorded UTC time. This is
   the precedent from `b94-official-beta-execution.md`:
   `neon branches restore <branch> ^self@<T0> --project-id <project> --preserve-under-name <name>`.

Restoring Official replaces everything written after the recovery point, Round
Ballots included. It is a last resort. For this change, prefer fixing forward.
Follow `docs/deployment/backup-recovery.md`: restore into a replacement branch
and never attach an unverified restore.

## Sequence: Phase A, Official

Run everything from this worktree. Pick a window with no Ballot entry in
progress (between rounds). Steps A3–A9 should all fit within one 6-hour
retention window.

| Step | Action | Approval |
|---|---|---|
| P1 | In Vercel, confirm `trialtab-beta` and `trialtab-staging` have **no** connected Git repository, and record Official's current production deployment ID (the rollback reference). | read-only |
| P2 | Rerun the local checks on the reviewed tree. | local |
| A1 | Create an Official **rehearsal** branch (copy of real data, auto-expires after 1 day): `neon branches create --project-id odd-cell-70703269 --parent br-wispy-thunder-bbzu6f4e --name official-0004-rehearsal-<UTC> --expires-at <UTC+24h> --no-secrets`. Note its endpoint's direct host. | **APPROVAL** |
| A2 | `zsh release-0004.zsh official-branch <host> check`, then `zsh release-0004.zsh official-branch <host> migrate`. Expect 0004 applied, `YES`, and submitted-Ballot digests unchanged. | **APPROVAL** (writes only the rehearsal branch) |
| A3 | `zsh release-0004.zsh official check`. Expect history 0001–0003, `NO`, 0 NULL rows, 0 revisions in the last 15 minutes, 30 submitted Ballots. Keep the digests. | read-only |
| A4 | Recovery branch: `neon branches create --project-id odd-cell-70703269 --parent br-wispy-thunder-bbzu6f4e --name official-pre-0004-<UTC> --no-compute --no-secrets`. Record the UTC time `T0`. | **APPROVAL** |
| A5 | `zsh release-0004.zsh official backup`. Expect "BACKUP verified". | read-only on the DB |
| A6 | Commit locally (do **not** push): see the Git commands in the release report. The wrapper refuses to migrate production from an uncommitted tree. | **APPROVAL** (Git) |
| A7 | `zsh release-0004.zsh official migrate` (typed phrase `MIGRATE OFFICIAL 0004`). It applies only 0004 and prints the post-state. Expect `YES`, history 0001–0004 with checksum `1a808604…`, and digests equal to A3. **Stop if anything differs**; the current code keeps working either way. | **APPROVAL** (production schema) |
| A8 | Push to `main`. Vercel auto-deploys and promotes Official. | **APPROVAL** (production deploy) |
| A9 | Read-only smoke test: sign in as ADMIN, open Ballot Review and two submitted Ballots (locked, unchanged), and load a Judge Ballot page. Then run `zsh release-0004.zsh official check`: the digests must equal A3. | read-only |
| A10 | Optional write smoke test on a pairing the tournament director designates as a test (never a competition Ballot): Comment-only save, sign out and in, the Comment is still there, Review & Submit is refused. | **APPROVAL** (production data) |

**Stop conditions:** any `STOP:` from the wrapper; a digest mismatch; Ballot
activity in the last 15 minutes; history other than expected.

## Sequence: Phase B, Persistent Beta (separate; not needed for Phase A)

| Step | Action | Approval |
|---|---|---|
| B0 | Get Persistent Beta's direct host (endpoint `ep-hidden-glade-b85kc0qk`, branch `br-sweet-bonus-b8zw7grz`) and run `zsh release-0004.zsh beta <host> check`. Compare its recorded history with its actual schema. Also note which commit `trialtab-beta`'s current deployment was built from. | read-only |
| B0 result | **History includes 0002 and the table exists:** the earlier reading came from another branch. Plan 0003 + 0004. **History 0001 only and no 0002 table:** Beta is genuinely behind. Plan 0002 + 0003 + 0004. **History and schema disagree** (for example, the table exists but 0002 is not recorded): **STOP.** Do not migrate; it needs its own investigation. | decision |
| B1 | Recovery branch: `neon branches create --project-id broad-water-07781056 --parent br-sweet-bonus-b8zw7grz --name persistent-beta-pre-0004-<UTC> --no-compute --no-secrets`, then `zsh release-0004.zsh beta <host> backup`. | **APPROVAL** (branch) |
| B2 | `zsh release-0004.zsh beta <host> migrate` (typed phrase `MIGRATE BETA 0004`). It applies every pending approved migration in order. | **APPROVAL** |
| B3 | `zsh release-0004.zsh beta <host> beta-grant` (typed phrase `GRANT BETA RUNTIME`). It grants `SELECT, INSERT, DELETE` on `TournamentRoleGrant`, `DELETE` on `Judge`, and `UPDATE, DELETE` on `TeamMember` to `trialtab_beta_runtime_01`. | **APPROVAL** |
| B4 | Deploy the reviewed code to `trialtab-beta` manually (`docs/deployment/vercel.md`). Do it promptly: memberships created by pre-0002 code after B2 would have no role grant. | **APPROVAL** |
| B5 | Smoke-test Beta against a non-NUMT acceptance tournament. Rerun `check`. | read-only, then approval for any writes |

## Rollback and forward recovery

- **After A7, before A8:** nothing is needed. The current code runs on the
  migrated schema.
  - Leave 0004 in place.
  - `ALTER TABLE "Score" ALTER COLUMN "value" SET NOT NULL` succeeds only while
    there are no NULL rows; otherwise it fails without changing anything.
  - Any reversal also needs an owner-authorized history correction.
- **After A8:** fix forward.
  - Promoting the previous deployment is safe only while
    `score_rows_without_value = 0`.
  - After Comment-only rows exist, the old Judge Portal cannot open those
    drafts. The only ways back are destructive (delete those rows or invent
    scores) and need explicit approval.
- **Migration failure:** `prisma migrate deploy` records the failure.
  - Stop and run `check`. 0004 is one atomic `ALTER`, so the column is either
    unchanged or nullable.
  - On Beta, a mid-run failure leaves the earlier migrations applied. `check`
    shows exactly which.
- **Database restore:** last resort, using the A4/B1 branch, the backup, or
  point-in-time restore within 6 hours. It discards later writes.
