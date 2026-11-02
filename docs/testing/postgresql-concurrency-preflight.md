# PostgreSQL Concurrency Validation Preflight

PostgreSQL concurrency remains a deployment gate. The existing browser harness accepts only explicitly authorized disposable Neon databases, so no local PostgreSQL execution is claimed by this document.

## Required isolated environment

- Use a disposable PostgreSQL database created solely for this test run.
- Reject staging, production, prior PoC, and non-test URLs before any migration or write.
- Require an explicit database name beginning with `trialtab_concurrency_` and a direct connection that permits at least four concurrent connections.
- Require a dedicated role whose name also begins with `trialtab_concurrency_`.
- Require the direct and pooled TLS URLs to resolve to the same Neon endpoint, database, and role. Both URLs must specify exactly `sslmode=require` and `channel_binding=require`. The pooled hostname must be the direct hostname with Neon's `-pooler` suffix.
- Record the Neon branch ID (`br-...`) and set one canonical database-owned
  identity comment before authorizing the harness. It must contain exactly the
  current database name, branch ID, and `beta` partition in this form:
  `{"kind":"trialtab.database.identity","version":1,"databaseName":"<database>","branchId":"<br-id>","dataPartition":"beta"}`.
  The harness reads it with `shobj_description()`; matching environment
  variables alone are not proof of target identity.
- Apply the committed PostgreSQL migration history only after separate operator authorization.
- Seed uniquely identified fixtures and delete only those exact fixture IDs.

The harness accepts only these process-local variables:

- `TRIALTAB_CONCURRENCY_DATABASE_URL` (pooled runtime URL)
- `TRIALTAB_CONCURRENCY_DIRECT_URL` (direct URL)
- `TRIALTAB_CONCURRENCY_EXPECTED_DATABASE`
- `TRIALTAB_CONCURRENCY_EXPECTED_DIRECT_HOST`
- `TRIALTAB_CONCURRENCY_EXPECTED_ROLE`
- `TRIALTAB_CONCURRENCY_EXPECTED_BRANCH_ID`
- `TRIALTAB_CONCURRENCY_EXPECTED_DATA_PARTITION=beta`
- `TRIALTAB_CONCURRENCY_CONFIRM_WRITES=CONCURRENCY_TEST:<database>@<branch-id>`

Never reuse `NEON_POC_*`, staging, production, or ordinary application runtime
variables for this run. The operator must inspect an empty, newly created target
and separately authorize migration before these tests may write.

The executable suite is `tests/postgresql-concurrency-races.test.ts`. Run it by
itself under the supported Node version after all eight variables above are
present in the same process:

```sh
node --import tsx --test --test-concurrency=1 tests/postgresql-concurrency-races.test.ts
```

Do not supply the remote authorization variables to the repository-wide Node or
browser suites. The concurrency file performs separate direct and pooled target
probes before its ten independently named races. If either probe, the database
marker, the baseline migration, or initial table emptiness is invalid, no race
fixture may be written.

Each named race first runs with its documented two-party synchronization
barrier, then repeats with independent connections and no cross-operation
barrier. Supplying only some authorization variables is an error, not a skipped
remote run. The baseline gate also verifies the committed migration checksum
and the expected table, enum, index, foreign-key, and CHECK-constraint catalog
counts before the first fixture write.

Before setting the comment, confirm `shobj_description()` returns `NULL`. A
non-null comment on a newly provisioned target is unexpected and requires
review. Set the comment only with the database owner. Then reconnect and verify
that the live database name, role, and comment exactly match the authorized
values. Database comments are visible cluster metadata, so the marker must not
contain credentials. A Neon child or restored branch may inherit its source
comment; that marker is invalid until explicitly replaced with the child branch
ID. Missing, malformed, extra-field, wrong-database, wrong-branch, and
wrong-partition comments all block migrations, fixture writes, and cleanup.

## Required races

PostgreSQL uses `READ COMMITTED` unless a transaction explicitly requests another isolation level. Record the effective isolation level for every operation under test. Assignment creation, removal, reactivation, Judge access changes, invitation issuance, and ADMIN Ballot reopening currently request `SERIALIZABLE`; other operations must be assessed using their actual configured isolation rather than an assumed level.

Run each race with a deterministic barrier between authoritative reads and first writes, then repeat without the barrier. Include deliberate transaction failure after an intermediate write to prove rollback behavior:

1. Two Judges competing for one Pairing position.
2. One Judge competing for two Pairings in the same round.
3. Assignment removal competing with the Judge's first Draft creation.
4. Reactivation competing with creation for the same position.
5. Reactivation competing with access revocation.
6. Concurrent revoke and restore, plus concurrent restore attempts.
7. Concurrent invitations using the same email and different emails.
8. Reopen competing with access revocation.
9. Submit competing with access revocation.
10. Concurrent unrelated assignment and invitation operations.

## Expected outcomes and assertions

- **Position and same-round races:** exactly one conflicting authority path may commit. The other request must return a bounded conflict or serialization failure. No duplicate position or same-round Judge assignment may remain.
- **Removal versus first Draft:** either removal commits before a Ballot exists, or Draft creation commits and removal is rejected. A Ballot must never reference a deleted assignment, and no Draft, Score, Comment, or revision may be partially persisted.
- **Reactivation races:** reactivation may commit only with live JUDGE membership, no superseding assignment, and a non-submitted owned Ballot if one exists. Failure must leave the prior assignment and Ballot unchanged.
- **Revoke/restore races:** the final membership and assignment states must represent one serial ordering. No active assignment may remain without live membership.
- **Invitation races:** at most one usable invitation authority may exist for the intended normalized email and identity. Failed contenders must not consume or corrupt the winner.
- **Reopen/submit versus revoke:** no outcome may restore Judge authority implicitly. A submitted Ballot remains counted only when its lifecycle and submitted flag agree; Draft and reopened Ballots remain excluded.
- **Injected failures:** after each forced error, inspect memberships, assignments, Ballots, Scores, Comments, revisions, activation credentials, and challenges for complete rollback.
- **Unrelated operations:** independent transactions should both commit unless PostgreSQL legitimately reports a serialization conflict; either result must preserve all invariants.

After every race, query the authoritative rows in a fresh connection and record the winning request, rejected request, SQLSTATE when present, assignment status, membership status, Ballot lifecycle, submitted flag, revision sequence, and child-row counts.

## Failure evidence and teardown

- Record fixture IDs before the first write and delete only those exact IDs after all invariant checks finish.
- Expected conflicts and injected rollback are test outcomes; after their invariant checks pass, exact-ID teardown may proceed.
- If an assertion, timeout, test runner, ownership check, or target-identity check fails, preserve the fixture records as evidence and do not attempt automatic cleanup.
- Before cleanup, revalidate the database-owned identity comment and verify the
  exact fixture ownership scope. If either check fails, stop without deleting
  anything.
- If exact-ID teardown is incomplete, stop and report the residual fixture ID. Do not truncate, reset, or continue with a contaminated target.
- Remove temporary credentials and local state files after disconnecting. Never print connection URLs or passwords.

The executable harness uses one unique `pgc-...` ownership scope per race. It
revalidates the database-owned identity marker before teardown, discovers
generated child IDs only through the exact owned Tournament, Pairings, and
identities, and deletes those exact IDs in restrictive foreign-key order. A
failed race sets an evidence-retention gate so later races do not run against a
contaminated target. It never truncates tables, drops schemas, cascades cleanup,
or resets migration history.

Acceptance is based on preserved invariants, not universal request success: no occupied-position duplicates, no same-round double-booking, no active assignment without live Judge membership, no duplicate membership or invitation authority, complete rollback after serialization failure, intact Ballot ownership and revisions, and sanitized operation-specific conflict responses.

Assignment creation, removal, and reactivation plus ADMIN Ballot reopening use at
most three complete Serializable transaction attempts for Prisma `P2034` or
PostgreSQL `40001`. The callback repeats live authorization and conflict checks;
unique and business conflicts are not retried. The PoC must verify both a
successful retry and exhausted-retry rollback. Do not add retries to other
operations without separate review.
