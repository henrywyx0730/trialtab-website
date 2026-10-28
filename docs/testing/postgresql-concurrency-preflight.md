# PostgreSQL Concurrency Validation Preflight

PostgreSQL concurrency remains a deployment gate. The existing browser harness accepts only explicitly authorized disposable Neon databases, so no local PostgreSQL execution is claimed by this document.

## Required isolated environment

- Use a disposable PostgreSQL database created solely for this test run.
- Reject staging, production, prior PoC, and non-test URLs before any migration or write.
- Require an explicit database name beginning with `trialtab_concurrency_` and a direct connection that permits at least four concurrent connections.
- Apply the committed PostgreSQL migration history only after separate operator authorization.
- Seed uniquely identified fixtures and delete only those exact fixture IDs.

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

## Failure-path teardown

- Record fixture IDs before the first write and delete only those exact IDs after all invariant checks finish.
- Run teardown after success, expected conflict, serialization failure, injected rollback, timeout, or test-runner interruption.
- If teardown is incomplete, stop and report the residual IDs. Do not reset the database or continue with a contaminated target.
- Remove temporary credentials and local state files after disconnecting. Never print connection URLs or passwords.

Acceptance is based on preserved invariants, not universal request success: no occupied-position duplicates, no same-round double-booking, no active assignment without live Judge membership, no duplicate membership or invitation authority, complete rollback after serialization failure, intact Ballot ownership and revisions, and sanitized operation-specific conflict responses.

Do not add automatic retries during this preflight. Any retry design must re-run the complete transaction callback, including live authorization and conflict checks, and requires separate review.
