# Password sign-in release (PostgreSQL 0005)

This release lets an activated account set an optional password and later sign
in with its email and password. Email codes keep working for every account,
and they are the "forgot password" path: sign in with a code, then set a new
password.

The owner performs every step below manually. Steps marked **APPROVAL** change
something and need the owner's explicit go-ahead at that moment.

## What the migration does

`0005_add_user_passwords` creates one table, `UserPassword`:
- One row per User at most; the primary key is `userId`.
- `passwordHash` holds an Argon2id PHC string only. A CHECK refuses anything
  else, so a plaintext value can never be stored.
- The foreign key to `User` is `ON DELETE RESTRICT`.

The migration is additive. No existing table, column, or row changes. The
catalog goes from 24 / 54 / 31 / 17 / 38 to 25 / 55 / 32 / 17 / 39.

The runtime role then needs `SELECT, INSERT, UPDATE` on `UserPassword`, never
`DELETE`. The migration cannot grant this, because the role differs per
database, so the `grant` step does it.

## Files in this directory

| File | Purpose |
|---|---|
| `schema-state-check.sql` | Read-only. Shows the **actual** schema (0002–0005 markers, catalog, runtime privileges on `User`, `UserEmail`, `Session`, `UserPassword`) next to the **recorded** `_prisma_migrations` history. |
| `readonly-check.sql` | Read-only. Account and submitted-Ballot fingerprints, live session count, and recent Ballot activity. Prints counts and digests only: no emails, names, or hashes. |
| `release-0005.zsh` | Guarded wrapper with the steps `check`, `backup`, `migrate`, and `grant`. |

How `release-0005.zsh` handles safety:
- The password is typed only at a hidden prompt.
- Logs and backups are written to `~/TrialTab-release-0005` (mode 700), outside
  the repo and outside iCloud.
- Every write needs a typed confirmation, plus a check log and a verified
  backup from the last 2 hours.
- `migrate` refuses an uncommitted tree.

## Local rehearsal (2026-11-23)

The rehearsal ran on a disposable PostgreSQL 17.11 instance.
- `prisma migrate deploy` applied 0001–0005 in order. The checksums match the
  registry.
- The catalog after 0004 was 24 / 54 / 31 / 17 / 38; after 0005 it was
  25 / 55 / 32 / 17 / 39.
- The CHECK rejects a plaintext value. A valid Argon2id string is accepted.
- A `User` that has a password cannot be deleted, and a password row cannot
  reference an unknown user.
- After the grant, the runtime role has sel/ins/upd and no del/truncate on
  `UserPassword`.
- Both SQL files ran unchanged against the migrated database.

## Compatibility

| Combination | Result |
|---|---|
| Current code on the migrated schema | Works unchanged. Nothing reads the new table. |
| New code before 0005 or before the grant | Email-code sign-in works. The password endpoints answer 503, the login page shows the password tab but it cannot sign in, and no password offer appears after an email-code sign-in. Do not leave it this way: migrate and grant first. |
| Previous code after people set passwords | Everyone can still sign in with email codes. Password rows stay unused until the code returns. |

## Sequence: Phase A, Official

Run everything from this worktree. Pick a quiet window (no Ballot entry in
progress). A3–A9 should fit within one 6-hour retention window.

| Step | Action | Approval |
|---|---|---|
| P1 | Record Official's current production deployment ID (the rollback reference). In Vercel, confirm `trialtab-beta` and `trialtab-staging` have no connected Git repository. | read-only |
| P2 | Rerun the local checks on the reviewed tree. | local |
| A1 | Create an Official **rehearsal** branch: `neon branches create --project-id odd-cell-70703269 --parent br-wispy-thunder-bbzu6f4e --name official-0005-rehearsal-<UTC> --expires-at <UTC+24h> --no-secrets`. Note its direct host. | **APPROVAL** |
| A2 | Run `zsh release-0005.zsh official-branch <host> check`, then `… migrate`, then `… grant`. Expect: history 0001–0005, `has_0005_user_password = t`, catalog 25 / 55 / 32 / 17 / 39, runtime UserPassword sel/ins/upd = t and del = f, and account and Ballot digests unchanged. | **APPROVAL** (writes only the rehearsal branch) |
| A3 | Run `zsh release-0005.zsh official check`. Expect history 0001–0004, no `UserPassword` table, and 0 revisions in the last 15 minutes. Keep the digests. | read-only |
| A4 | Create a recovery branch: `neon branches create --project-id odd-cell-70703269 --parent br-wispy-thunder-bbzu6f4e --name official-pre-0005-<UTC> --no-compute --no-secrets`. Record the UTC time `T0`. | **APPROVAL** |
| A5 | Run `zsh release-0005.zsh official backup`. Expect "BACKUP verified". | read-only on the DB |
| A6 | Commit locally. The wrapper refuses to migrate production from an uncommitted tree. | **APPROVAL** (Git) |
| A7 | Run `zsh release-0005.zsh official migrate` (typed phrase `MIGRATE OFFICIAL 0005`). Expect history 0001–0005 with checksum `eab6bad6…`, catalog 25 / 55 / 32 / 17 / 39, and digests equal to A3. **Stop if anything differs.** The current code keeps working either way. | **APPROVAL** (production schema) |
| A8 | Run `zsh release-0005.zsh official grant` (typed phrase `GRANT OFFICIAL USERPASSWORD`). Expect `trialtab_official_runtime_01` to have UserPassword sel/ins/upd = t and del = f. | **APPROVAL** (production ACL) |
| A9 | Merge to `main`. Vercel auto-deploys and promotes Official. | **APPROVAL** (production deploy) |
| A10 | Smoke test with the owner's own account: sign in with an email code, accept the password offer, sign out, sign in with the password, then sign in again with an email code. Rerun `official check`: Ballot digests must equal A3. The account digest must also equal A3, because setting a password changes no `User` row. | **APPROVAL** (writes one password row for the owner) |

**Stop conditions:** any `STOP:` from the wrapper; a digest mismatch; Ballot
activity in the last 15 minutes; a history other than expected.

## Sequence: Phase B, Persistent Beta (separate; not needed for Phase A)

Pushing to `main` deploys only Official. Beta catches up on its own schedule.
Its recorded history may still be behind 0004, so start with a read-only check.

| Step | Action | Approval |
|---|---|---|
| B0 | `zsh release-0005.zsh beta <host> check`. Compare the recorded history with the actual schema. If they disagree, **STOP** and investigate. | read-only |
| B1 | Create a recovery branch on `br-sweet-bonus-b8zw7grz`, then run `… beta <host> backup`. | **APPROVAL** |
| B2 | `… beta <host> migrate` (typed phrase `MIGRATE BETA 0005`). It applies every pending approved migration in order. | **APPROVAL** |
| B3 | `… beta <host> grant` (typed phrase `GRANT BETA USERPASSWORD`). If Beta was behind 0004, the 0002/0003 runtime grants from `docs/deployment/independent-comments-0004` (`beta-grant`) must also be applied. | **APPROVAL** |
| B4 | Deploy the reviewed code to `trialtab-beta` manually (`docs/deployment/vercel.md`). | **APPROVAL** |

## Rollback and forward recovery

- **After A7 or A8, before A9:** nothing is needed; the current code ignores
  the table. Leave it in place.
- **After A9:** prefer fixing forward. Promoting the previous deployment is
  safe at any time: password rows are ignored, and everyone signs in with email
  codes.
- **Removing passwords entirely** (deleting `UserPassword` rows or dropping the
  table) is destructive. It needs a separate explicit decision.
- **Migration failure:** 0005 is a single `CREATE TABLE` plus one foreign key
  in one migration. Run `check` to see whether the table exists, and do not
  retry until the recorded history is understood.
