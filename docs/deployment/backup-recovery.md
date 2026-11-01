# TrialTab backup and recovery runbook

## Protection layers

TrialTab uses one Railway application replica and one SQLite database on `/data`. Litestream `0.5.17` runs in the same container and process tree as Next.js; no second Railway service may mount or modify the database volume.

Protection is layered:

1. Litestream continuously replicates committed WAL changes to an environment-specific Cloudflare R2 bucket and prefix.
2. Every existing-database startup creates a verified SQLite online backup and forces an R2 snapshot before Prisma migrations.
3. Railway volume backups provide a secondary recovery option. Configure daily, weekly, and monthly schedules. Railway currently retains daily backups for 6 days, weekly backups for 27 days, and monthly backups for 89 days. A restore creates a replacement volume; deleting a volume also deletes its Railway backups, so this layer is not independent of the Railway project.

Staging and production require separate R2 buckets, credentials, and `staging/` or `production/` prefixes. Do not grant one environment access to the other environment's bucket. R2 lifecycle rules must not expire objects before Litestream's 720-hour retention window.

## Retention and recovery objectives

- WAL/LTX sync interval: 1 second while R2 is healthy.
- Full snapshot interval: 1 hour.
- Snapshot retention: 720 hours (30 days), not the Litestream 24-hour default.
- Fine-grained L0 retention: 24 hours.
- Replica validation interval: 6 hours, with compaction verification enabled.
- Readiness tolerance: the last confirmed remote sync may be at most 5 minutes old.
- Target RPO: less than 5 minutes during a detected failure. This is not a zero-data-loss guarantee; writes after the last confirmed remote transaction can be lost.
- Planning RTO: 30 to 90 minutes for operator review, restore, integrity checks, volume replacement, and application smoke tests. A large database or provider incident may take longer.

Monitor Railway service health, Litestream JSON logs, the private `127.0.0.1:9090/metrics` endpoint from inside the container, R2 object freshness, and missed readiness checks. Never publish Litestream metrics directly because labels contain the database path.

## First initialization and missing databases

Set `TRIALTAB_DATABASE_INITIALIZATION_MODE=initialize` only for a deliberate first deployment to a verified empty volume. After readiness succeeds, change it to `existing`.

Startup writes a durable sibling initialization marker. If the database later disappears while the marker remains, startup refuses to create a replacement even if the mode is still `initialize`. If mode is `existing`, any missing database also fails closed. Treat either condition as a recovery incident; do not delete the marker to force an empty database.

## Pre-migration protection

An existing database follows this order while the application is stopped:

1. Acquire the deployment migration lock.
2. Use SQLite's online backup API to create a new timestamped file under `/data/backups/pre-migration`.
3. Verify `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, and representative Ballot and BallotRevision counts on that backup.
4. Run a one-time forced Litestream snapshot to R2.
5. Only after both backups succeed, apply committed migrations and verify schema compatibility.

R2 unavailability, invalid credentials, insufficient local disk, an existing destination name, failed integrity, or an interrupted backup blocks migration. Preserve the database, local backup, migration lock, and logs for review. Remove a stale migration lock only after proving no startup or migration process is active.

For releases without migrations this process still provides a verified deployment-point snapshot. Local pre-migration copies are not pruned automatically; monitor volume usage and remove an old copy only after its R2 and Railway equivalents have been verified.

## Operator-controlled restoration

Never restore over the active database. Stop the service or use an isolated recovery environment, then restore to a new path under `/data/recovery`:

```sh
node scripts/deployment/restore.mjs \
  --environment staging \
  --confirm RESTORE-staging \
  --target /data/recovery/trialtab-restore-YYYYMMDD.db \
  --minimum-ballots <known-safe-minimum> \
  --minimum-ballot-revisions <known-safe-minimum>
```

The command refuses the active path, existing files, and paths outside `/data/recovery`. Litestream performs a full integrity-checked restore without `-force`. TrialTab then verifies SQLite integrity, foreign keys, the minimum scoring-history counts, Prisma migration status, and schema compatibility.

The command does not promote the candidate. Before promotion, an operator must:

1. Record the target environment and selected recovery timestamp.
2. Compare Tournament, Team, Pairing, JudgeAssignment, submitted/tied Ballot, Score, and BallotRevision counts with the last known operational record.
3. Inspect representative complete BallotRevision snapshots and confirm both ranking methods against disposable validation tooling.
4. Start a disposable application instance against the candidate and run authenticated ADMIN/JUDGE smoke tests.
5. Take another protected copy of the failed live database.
6. During a maintenance outage, move the validated candidate into a replacement volume or database path and update configuration deliberately.
7. Keep the previous volume unmounted and available until post-recovery verification is complete.

An interrupted restore leaves only a candidate file. Delete or replace it only after confirming the active database path is different. Never use Litestream's overwrite/force option on production storage.

## Failure response

| Failure | Required behavior |
| --- | --- |
| R2 unavailable or credentials invalid before migration | Startup remains unavailable; do not migrate. |
| R2 becomes unavailable during a round | Existing app process may continue, but confirmed-sync health ages out and readiness becomes `503`; alert an operator and stop high-risk maintenance. |
| Litestream process exits | Its supervised Next.js child exits and Railway restarts the container. |
| Volume or disk space unavailable | Startup or writes fail closed; preserve the volume and investigate before retrying. |
| Migration interrupted | Keep the service unavailable, preserve the lock and backups, and inspect migration state before any retry. |
| Replica history is missing or outside retention | Do not guess or initialize; evaluate Railway volume backups and the last verified local pre-migration copy. |
| Restore integrity, FK, history, or schema check fails | Reject the candidate and select another recovery point. |
| Railway volume is lost | Restore R2 into a new volume; never attach an empty replacement as if it were the existing deployment. |

During tournament rounds, favor preserving the current consistent database over rapid speculative recovery. Record incident start time, last confirmed R2 sync, last successful Railway snapshot, deployment version, and all operator actions without logging credentials or participant data.

## Validation status

Repository tests use disposable SQLite databases and may exercise a local Litestream file replica. They do not prove Cloudflare R2 credentials, Railway volume behavior, object lifecycle rules, or recovery time. Before invited staging, execute this runbook against staging-only R2 and a disposable Railway volume, then record the verified RPO/RTO and restoration evidence.

## Vercel and Neon recovery identity

The sections above describe the dormant Railway/SQLite design. The active
Vercel deployment path restores PostgreSQL through Neon into a replacement
branch and never attaches the application to an unverified restore.

A Neon branch or restore can inherit the source database comment. That inherited
identity is evidence of the source, not authorization for the replacement. Keep
application and migration credentials detached while the operator:

1. records the replacement branch ID, database name, owner role, and intended
   Official or Beta partition;
2. verifies the recovered data, migration history, Ballot revisions, and
   representative scoring results through a direct operator connection;
3. replaces the database comment with the canonical TrialTab identity JSON
   containing the replacement database name and branch ID;
4. reconnects and reads the comment with `shobj_description()`, confirming the
   current database and role at the same time; and
5. updates the deployment's expected branch ID and connection only after the
   complete marker passes the repository's guarded verification.

Missing, malformed, source-branch, wrong-database, and wrong-partition comments
block migration, readiness, and model writes. Never put credentials, recovery
timestamps, or incident details in the comment because PostgreSQL object
comments are readable metadata. Retain those details in the external incident
record instead.
