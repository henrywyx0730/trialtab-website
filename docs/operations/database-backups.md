# Official Database Backups

The Official Neon database (`trialtab-neon-official`, branch `main`) is on the Neon Free plan, so Neon's own point-in-time restore only reaches back 6 hours. The `Back up Official PostgreSQL` GitHub Actions workflow (`.github/workflows/postgresql-backup.yml`) keeps longer history.

## What runs

- **Schedule:** every 6 hours at minute 17 (UTC). GitHub may start scheduled runs several minutes late.
- **Manual:** Actions → *Back up Official PostgreSQL* → *Run workflow*, with an optional label. Take one before and after each tournament day or round:

  ```bash
  gh workflow run postgresql-backup.yml -f label=before-round-3
  ```

- **Contents:** a `pg_dump --format=custom` of the whole database, covering the schema, every table's rows, the grants, and `_prisma_migrations`. The rows of `Session` and `AuthenticationChallenge` are left out because they are short-lived sign-in tokens, so everyone signs in again after a restore.
- **Checks:** the run fails if the dump is missing rows for core tables or is unexpectedly small. GitHub emails the repository owner when a scheduled run fails.
- **Storage:** each dump is encrypted with AES-256 (GnuPG symmetric) and kept as a workflow artifact for 90 days, with a `.sha256` file beside it.
- **Database access:** the workflow connects as `trialtab_backup_ro`. That role is read-only: it is a member of `pg_read_all_data`, has `default_transaction_read_only = on`, and has no write or DDL privileges.

## Secrets

| Where | Name | Purpose |
| --- | --- | --- |
| GitHub repository secret | `TRIALTAB_BACKUP_DATABASE_URL` | Direct (non-pooled) connection string for `trialtab_backup_ro` |
| GitHub repository secret | `TRIALTAB_BACKUP_PASSPHRASE` | Encryption passphrase |
| Owner's macOS Keychain | `trialtab-backup-passphrase` | The only readable copy of the passphrase. **Backups cannot be decrypted without it.** Keep a second copy in a password manager. |
| Owner's macOS Keychain | `trialtab-backup-db-password` | Password for `trialtab_backup_ro` |

To rotate the database password, run `ALTER ROLE trialtab_backup_ro PASSWORD '…'` as `neondb_owner`, then update the GitHub secret. If you rotate the passphrase, keep the old one for as long as older backups are still retained.

Scheduled workflows are disabled automatically after 60 days without repository activity. Check that runs are still happening before each tournament.

## Download and decrypt a backup

```bash
gh run list --workflow postgresql-backup.yml --limit 10
gh run download <run-id> --dir ~/trialtab-restore
cd ~/trialtab-restore/<backup-name>
shasum -a 256 -c <backup-name>.dump.gpg.sha256
security find-generic-password -s trialtab-backup-passphrase -w \
  | gpg --batch --pinentry-mode loopback --passphrase-fd 0 \
        --decrypt --output backup.dump <backup-name>.dump.gpg
# Neon's internal cloud_admin default privileges cannot be restored by neondb_owner; skip them.
pg_restore --list backup.dump | grep -v 'DEFAULT ACL' > restore.list
```

Keep decrypted dumps out of iCloud-synced folders and out of this repository, and delete them when you are done. They contain participant names, emails, and password hashes.

You need a PostgreSQL 18 client and GnuPG (`brew install libpq gnupg`).

## Restore

This procedure was rehearsed on 2026-11-27 against a scratch branch: 24 of 26 tables matched `main` exactly, the two token tables came back empty as intended, and the runtime role's grants were restored.


Never restore over production without first preserving its current state.

### Recover specific records (preferred)

1. In Neon, create a scratch branch from `main`.
2. Restore the dump into it:

   ```bash
   pg_restore --clean --if-exists --no-owner --single-transaction \
     --exit-on-error --use-list=restore.list \
     --dbname "<scratch branch neondb_owner direct URL>" backup.dump
   ```

3. Read the records you need from the scratch branch, and re-enter or correct them through TrialTab so the change is audited.
4. Delete the scratch branch.

### Full recovery of `main`

Use this only when the live data is unusable.

1. Ask the tab room to stop entering data.
2. In Neon, create a branch from `main` named `official-pre-restore-<UTC timestamp>`. This preserves the current state so the restore can be undone.
3. Restore into `main` as `neondb_owner` over a direct connection:

   ```bash
   pg_restore --clean --if-exists --no-owner --single-transaction \
     --exit-on-error --use-list=restore.list \
     --dbname "<main neondb_owner direct URL>" backup.dump
   ```

   `--single-transaction` rolls back the whole restore if any statement fails. If the restore stops with an error, nothing was changed.
4. Verify:
   - row counts for `Tournament`, `Pairing`, `Ballot`, and `BallotRevision`;
   - that `_prisma_migrations` matches the deployed code;
   - that the app's Ballot Review and standings load.
5. Ask everyone to sign in again.
