# TrialTab Neon PostgreSQL PoC

This directory is an isolated compatibility experiment. It does not replace the
production SQLite schema, adapter, or any of the 20 application migrations.

## Safety boundary

Remote execution requires all three variables below in the process environment:

- `NEON_POC_DATABASE_URL`: pooled Neon runtime URL.
- `NEON_POC_DIRECT_URL`: matching direct Neon migration URL.
- `NEON_POC_CONFIRM_DISPOSABLE`: exact disposable database name.

The database name must begin with `trialtab_poc_`. The guard also requires TLS,
matching Neon branch hosts, matching users, and an exact confirmation value.
Missing or invalid configuration stops before migration or query execution.

Use a dedicated empty Neon branch/database created for this experiment. Do not
reuse staging, production, a shared development database, or any URL used by the
application. Supply secrets through an operator-controlled secret environment;
do not place them in a command, `.env` file, shell history, test artifact, or
repository file.

## PostgreSQL translations under test

| SQLite contract | PostgreSQL PoC equivalent |
| --- | --- |
| closed text values | native PostgreSQL enums |
| BLOB verifier lengths | `BYTEA` plus `octet_length(...)` checks |
| 22-character selector `GLOB` | anchored PostgreSQL regular expression |
| boolean `0`/`1` checks | native `BOOLEAN` |
| JSON validity/type checks | cast to `jsonb` plus `jsonb_typeof(...)` |
| partial unique indexes | PostgreSQL partial unique indexes |
| Ballot ownership | composite restrictive foreign key to `(JudgeAssignment.id, pairingId)` |
| revision ordering | unique `(ballotId, revisionNumber)` |
| historical ownership protection | restrictive foreign keys; no inferred ownership |

The PoC migration also preserves the cross-column lifecycle checks for User,
Session, AuthenticationChallenge, AdminBootstrapGrant, ActivationCredential,
Ballot, and BallotRevision. Prisma cannot represent the custom checks or partial
indexes in `schema.prisma`; the SQL migration remains authoritative for them.
The follow-up PoC migration makes the complete `REOPENED_SAVED` snapshot check
explicitly null-safe under PostgreSQL's three-valued CHECK semantics.

## Local checks

Use Node 24.21.0:

```sh
npm ci --ignore-scripts
npm run validate
npm run generate
npm run test:local
npx tsc --noEmit
```

These checks do not connect to a database. The local Prisma configuration uses
an intentionally unreachable loopback URL to prevent accidental fallback to an
application database.

## Authorized remote run

After a dedicated Neon PoC database has been explicitly authorized and its
three variables are available in the process environment, run:

```sh
npm run test:remote
```

The runner requires Node 24.21.0, applies only the isolated PoC migration through
the direct URL, and then uses the pooled URL through `@prisma/adapter-neon`.
Remote tests cover interactive commit/rollback, concurrent Judge submission,
revision sequencing, ADMIN correction atomicity and rollback, single-use OTP
consumption, single-use activation claims, partial unique indexes, composite
ownership, and restrictive foreign keys.

The remote database is intentionally not dropped by the runner. Retain it for
inspection or delete the disposable Neon branch through the provider console
after reviewing the results.

## Scope still required for Phase 1D.V3

This experiment models only the critical relational slice needed to prove the
high-risk contracts. A complete migration still needs the rest of the TrialTab
schema, a new PostgreSQL migration history, a reviewed data-transfer plan,
historical-row reconciliation, application adapter integration, and staging
validation. No SQLite migration should be translated or replayed against Neon
without that work.
