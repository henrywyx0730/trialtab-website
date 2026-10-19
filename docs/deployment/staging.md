# TrialTab staging deployment

## Topology

Staging uses one `trialtab-staging-app` Railway service and one persistent volume mounted at `/data`. The application has no public Railway domain. A future, separately managed `cloudflared` Railway service will connect to `http://trialtab-staging-app.railway.internal:3000` over Railway private networking and publish only `staging.trialtab.org` through a Cloudflare Tunnel.

The tunnel, DNS record, Upstash rate limiter, Litestream replication, and R2 recovery store are not operational in this phase. Do not expose the application publicly until Phase 1D.3 establishes trusted proxy identity and shared fail-closed authentication rate limiting.

## Startup sequence

The container entrypoint performs all database work at runtime, after Railway mounts the volume:

1. Require an absolute `file:` database URL inside `/data`.
2. Confirm the volume is present and writable.
3. Acquire an exclusive sibling migration lock.
4. Enable foreign keys, WAL, a 5-second busy timeout, and `synchronous=FULL`.
5. Verify the filesystem enforces SQLite write locks.
6. Apply committed Prisma migrations, verify migration status, and compare migration history with the schema.
7. Run SQLite integrity and foreign-key checks.
8. Release the migration lock and start the standalone Next.js server.

Migrations must not run during image build or Railway pre-deploy because the persistent volume is unavailable there. An existing migration lock fails closed and requires operator investigation; do not delete it until confirming that no startup process or migration is active.

## Deployment procedure

1. Take and verify a pre-migration backup before deploying any release that adds migrations.
2. Review the committed migration SQL and a disposable migration rehearsal.
3. Deploy exactly one application replica.
4. Wait for `/api/health/ready` to succeed before routing traffic.
5. Verify application logs, SQLite integrity, authentication fail-closed behavior, and a bounded smoke test.

Railway volumes prevent overlapping active deployments, so brief deployment downtime is expected. Do not enable a second application replica while SQLite is the primary database.

## Backup and recovery boundary

Phase 1D.5 must implement and test Litestream replication to a staging-only R2 bucket, retention, restore rehearsals, and pre-migration snapshots. Until that work is complete, backup and disaster recovery are not operational. A Railway volume alone is persistence, not a backup.

Rollback of application code is permitted only when its schema expectations remain compatible with the migrated database. If a migration or integrity check fails, keep the service unavailable, preserve the database and logs, and restore only through the tested Phase 1D.5 procedure.
