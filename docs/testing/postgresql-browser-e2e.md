# PostgreSQL Browser E2E Preflight and Execution

This procedure is for a separately authorized disposable **Beta** PostgreSQL
database. It must never target Official, staging, production, or a database with
application records. Remote execution requires separate operator authorization;
the repository does not contain credentials.

## Required target contract

Provide these eight existing concurrency-target variables only in the process
that launches the browser runner:

- `TRIALTAB_CONCURRENCY_DATABASE_URL` (pooled runtime URL)
- `TRIALTAB_CONCURRENCY_DIRECT_URL` (direct URL)
- `TRIALTAB_CONCURRENCY_EXPECTED_DATABASE`
- `TRIALTAB_CONCURRENCY_EXPECTED_DIRECT_HOST`
- `TRIALTAB_CONCURRENCY_EXPECTED_ROLE`
- `TRIALTAB_CONCURRENCY_EXPECTED_BRANCH_ID`
- `TRIALTAB_CONCURRENCY_EXPECTED_DATA_PARTITION=beta`
- `TRIALTAB_CONCURRENCY_CONFIRM_WRITES=CONCURRENCY_TEST:<database>@<branch-id>`

Browser writes also require this independent confirmation:

- `TRIALTAB_E2E_CONFIRM_POSTGRES_WRITES=BROWSER_E2E:<database>@<branch-id>`

Both URLs must identify the same database and role, use the corresponding direct
and `-pooler` Neon endpoint names, and contain only `sslmode=require` and
`channel_binding=require`. Keep URLs process-local. Use a protected interactive
credential handoff or a protected parent shell; do not paste credentials into
chat, command history, repository files, reports, or Playwright state.

## Mandatory preflight

Run `npm run test:e2e:postgresql` only after independent read-only verification
establishes all of the following:

1. The Git commit is the reviewed Phase B.4b baseline and the worktree is clean.
2. Database, role, direct host, branch ID, and canonical database comment match
   the authorization, and the comment declares `dataPartition=beta`.
3. The pooled and direct endpoints both authenticate to that same identity.
4. `_prisma_migrations` contains exactly one finished, non-rolled-back
   `0001_complete_foundation` record with the committed checksum.
5. The catalog contains 24 application tables, 17 enums, 54 application
   indexes, one Prisma migration index, 31 foreign keys, and 38 CHECK constraints.
6. Every one of the 24 application tables contains zero rows.
7. The operator has supplied the exact concurrency and browser confirmations.

Any missing, partial, inherited, or mismatched setting fails before fixture
creation. The runner pins application mode and partition to Beta, rejects
deployment and production markers, and supplies the same verified database
identity to the application server.

## Execution and evidence handling

The remote suite is serial (`workers=1`) with retries disabled. It starts a
dedicated local Webpack `next dev` server on `127.0.0.1:3417`; this validates
browser behavior, not the production-build runtime. The separate local
`npm run smoke:production` script builds the application, starts the generated
Next.js standalone server on `127.0.0.1`, and verifies liveness, readiness,
the homepage, and fail-closed authentication against a disposable SQLite
database. It never contacts Neon, Upstash, or Resend.

On success, the runner verifies the expected Ballot and revision state, then
discovers generated IDs only through the run's exact Tournament, identity,
Pairing, grant, and User relationships. It requires the entire PostgreSQL
application inventory to equal that ownership graph, deletes by exact IDs in a
single Serializable transaction, checks every deletion count, and re-verifies
the empty baseline and schema afterward.

If a browser assertion, verification, cleanup ownership check, transaction, or
postcondition fails, stop. The runner preserves the fixture scope and does not
retry, truncate, cascade, reset, or continue against a contaminated target.
Record only the sanitized fixture ID and failure stage. Cleanup then requires a
separate read-only inventory and explicit exact-ID authorization.

## Target reuse

The existing disposable concurrency database is technically reusable only
sequentially, after the complete ten-scenario matrix has run on the final commit
and an independent check again proves zero application rows and unchanged
identity/schema metadata. A dedicated browser database is operationally safer
because browser failure evidence would otherwise block concurrency work, but it
is not a technical requirement for Phase B.4c.

Official remote verification remains separate. Never connect Official mode to
this Beta database or provide Official credentials to this runner.
