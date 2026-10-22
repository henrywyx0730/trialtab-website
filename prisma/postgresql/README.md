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

## Runtime adapter boundary

The PostgreSQL runtime adapter is additive and opt-in. `lib/prisma.ts` remains the
SQLite application default until a later phase explicitly migrates the
application wiring.

- Set `TRIALTAB_DATABASE_BACKEND=postgresql` to select the adapter explicitly.
- Set `TRIALTAB_POSTGRES_DATABASE_URL` to a TLS-enabled Neon pooled URL. The
  runtime rejects direct hosts and does not read the migration URL.
- Set `TRIALTAB_POSTGRES_DIRECT_URL` only for operator-run migration commands
  through `prisma.migrate.config.ts`.
- Builds generate both clients, but never deploy migrations or select a runtime
  database backend.

The runtime factory uses `PrismaNeon`, whose WebSocket pool supports interactive
transactions. It deliberately does not use the HTTP-only Neon adapter. The
application-facing facade retains the `server-only` sentinel; the pure factory
is exported separately so isolated Node integration tests can execute it.

`lib/database/application-prisma.ts` is the shared backend selector. Local
development defaults to SQLite when no PostgreSQL configuration is present.
PostgreSQL is selected only by `TRIALTAB_DATABASE_BACKEND=postgresql`; once
selected, missing or invalid Neon configuration throws and never falls back to
SQLite. Production application modules obtain the singleton through
`lib/prisma.server.ts`, while trusted CLI and test code may call the explicit
factory without importing Next.js's server-only sentinel.

## Disposable runtime integration test

`tests/postgresql-runtime-integration.test.ts` is skipped unless the existing
Neon PoC safety variables are supplied. It requires an already migrated,
otherwise empty database whose name starts with `trialtab_poc_`. The suite
checks the database name before writes, exercises the production adapter and
transactional domain services, and removes only its disposable fixture rows.

Run it with Node.js 24.21.0:

```bash
node --import tsx --test --test-concurrency=1 \
  tests/postgresql-runtime-integration.test.ts
```
