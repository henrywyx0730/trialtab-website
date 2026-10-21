# TrialTab PostgreSQL Foundation

This directory is an independently deployable PostgreSQL representation of the complete TrialTab datamodel. It does not change the current SQLite application adapter or its 20 historical migrations.

## Files

- `schema.prisma`: complete PostgreSQL Prisma schema.
- `migrations/0001_complete_foundation/migration.sql`: empty-database baseline, including custom CHECK constraints and partial unique indexes.
- `prisma.validation.config.ts`: offline validation/generation configuration with an unreachable datasource.
- `prisma.runtime.config.ts`: pooled application connection through `TRIALTAB_POSTGRES_DATABASE_URL`.
- `prisma.migrate.config.ts`: direct migration connection through `TRIALTAB_POSTGRES_DIRECT_URL`.
- `tests/constraint-behavior.sql`: rollback-only behavioral checks for a separately authorized empty disposable database.

## Offline validation

Run with Node.js 24.21.0:

```bash
node node_modules/prisma/build/index.js validate \
  --config prisma/postgresql/prisma.validation.config.ts

node node_modules/prisma/build/index.js generate \
  --config prisma/postgresql/prisma.validation.config.ts
```

The generated PostgreSQL client is isolated at `app/generated/prisma-postgresql` and remains ignored by Git. The production application continues to generate and import `app/generated/prisma` from the SQLite schema.

## Remote validation boundary

Do not deploy this baseline to `trialtab_poc_01`; that database preserves the V2 compatibility history and fixtures. Fresh migration deployment, `pg_catalog` inspection, and `tests/constraint-behavior.sql` require a separately authorized empty PostgreSQL database.

Use the direct connection only for Prisma migrations. Use the pooled connection only for application-runtime validation. Never place either URL in tracked files, shell history, logs, or test artifacts.
