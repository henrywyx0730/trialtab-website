# Judge deletion release (PostgreSQL 0003)

ADMIN "Delete Judge" on the Modern Judge roster needs a schema change and one
runtime grant. The release operator performs every step below manually; no tool
in this repository runs them automatically.

## Deletion semantics

- Eligible only when the Judge was never claimed (no `claimedByUserId` or
  `claimedAt`), has no `JudgeAssignment` (of any status), no `JudgeConflict`, no
  legacy `UserAccount.judgeId` login, and no `CONSUMED` activation credential.
  Pending, revoked, expired, and never-invited entries are eligible.
- One Serializable transaction re-checks all of the above, then:
  1. revokes any still-`ACTIVE` credential (`revocationReason` =
     `Judge roster entry deleted by ADMIN`); already revoked or expired
     credentials keep their original reason and timestamps;
  2. retires the identity: `judgeId` → `NULL`, `retiredAt`, and
     `retiredJudgeName` (the deleted Judge's name). The identity, all
     credentials, all `InvitationDeliveryAttempt` rows and all
     `InvitationDeliveryProviderEvent` rows are kept unchanged;
  3. deletes the `Judge` row. Every relation into `Judge` stays `ON DELETE
     RESTRICT`; nothing cascades.
- A post-commit sweep revokes any `ACTIVE` credential that a racing send
  committed outside the deletion's snapshot. The `TournamentIdentity` CHECK
  makes a retired identity permanently unclaimable regardless.
- A retired identity's email no longer blocks inviting that address again.

## Required order (Official and Persistent Beta)

Deploying the code before the migration breaks every query that reads
`TournamentIdentity` columns. The code currently deployed works unchanged on the
0003 schema, so migrating first is safe. For Official, pushing to `main`
deploys to production, so push only after step 2. Full order:

commit locally → read-only pre-migration check → **migrate** → read-only
post-migration check → **grant** → read-only post-grant check → **push to
`main`** → production smoke tests → read-only pre-deletion snapshot → Delete
Judge in the UI → read-only post-deletion check.

The read-only checks confirm the database identity marker, the exact migration
history, the catalog counts, the runtime role's table privileges, and that
Henry Wu's records are unchanged. The post-deletion check compares every row
with the pre-deletion snapshot. It accepts only the deletion's own changes: one
`Judge` row removed, its identity retired, and its previously `ACTIVE`
credentials revoked. New sign-in sessions and sign-in challenges are also
accepted. It is not the post-grant check: that check rejects any row loss, so it
fails after a deletion by design.

1. **Migrate:** `npm run db:migrate:postgresql` against the target, which applies
   `0003_add_judge_identity_retirement` (sha256
   `8c88df226ba468f5b9128e431436b2e0c3798ffaaeac2a4b336639864a01cde1`).
   The migration adds two nullable columns and replaces one CHECK. Existing
   rows are unchanged.
2. **Grant:** as the owner role, grant the runtime role permission to delete
   Judge rows. This grant is not in `docs/deployment/official-init/o4-grants.sql`.

   ```sql
   GRANT DELETE ON TABLE "public"."Judge" TO trialtab_official_runtime_01;
   ```

   For Persistent Beta, grant the same privilege to `trialtab_beta_runtime_01`.
   Without it, Delete Judge returns 503 and nothing changes.
3. **Deploy** the application.
4. **Verify** in the UI that the target Judge shows "Delete Judge", and that
   claimed or assigned Judges do not.

**Rollback:** promote the previous production deployment again. Leave 0003 and
the grant in place: the old code ignores the new columns, and without the
Delete Judge UI the DELETE privilege is not used. While rolled back, the old
code still treats a retired identity's email as taken, so a deleted Judge's
address cannot be invited again until the new code returns.

## Conflict with the local password-auth work

The uncommitted password-auth patch also numbers its migration `0003`. Only one
migration can be `0003`. Whichever lands second must be renumbered to `0004`,
with its checksum, registry entry, and tests updated, before it is deployed.
