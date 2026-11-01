# Official and Beta release checklist

Use this checklist before the first real tournament on Official Scoring. It
assumes no cloud resource exists yet. Every item marked **Operator** requires an
authorized person with access to Vercel, Neon, Upstash, or Resend. Nothing in
this repository performs these steps automatically.

Local test results prove application behavior only. They do not prove that
the cloud resources below are physically separate.

## 1. Official hosting and database

- [ ] **Operator.** Create a dedicated Vercel project for Official Scoring on
      its own production domain. Do not use Preview deployments for Official.
- [ ] **Operator.** Create a dedicated Neon database (or branch) and a
      dedicated least-privilege writable role used only by Official.
- [ ] **Operator.** Using the direct operator connection, set the canonical
      database identity comment with the exact Official database name, Neon
      branch ID, and `official` partition; reconnect and read it back as
      documented in `vercel.md`.
- [ ] **Operator.** Apply the committed PostgreSQL baseline through the
      guarded migration workflow. Never point that workflow at Beta.
- [ ] **Operator.** Configure every variable in the production table of
      `vercel.md`, including `TRIALTAB_POSTGRES_EXPECTED_DATABASE`, `_HOST`,
      `_ROLE`, and `_BRANCH_ID`, and a rate-limit namespace ending in
      `:official`.
- [ ] **Operator.** Use an Official-only Upstash database or namespace, an
      Official-only Resend sender, webhook, and secret, and Official-only CSRF,
      OTP, and activation keyrings.
- [ ] Deploy, then confirm `/api/health/ready` returns ready. A wrong or missing
      database identity marker, mode, origin, build/runtime mode mismatch, or
      namespace suffix must make readiness or sign-in fail.

## 2. Beta hosting and database

- [ ] **Operator.** Repeat section 1 with a separate Vercel project, domain,
      Neon database or branch, role, marker value `'beta'`, Upstash namespace
      ending in `:beta`, Resend configuration, and keyrings.
- [ ] Set a new Beta identity comment using the Beta database name, its exact
      branch ID, and `beta`. Never accept an inherited source-branch comment.
- [ ] Confirm that no value is shared between projects, especially database
      URLs, keyrings, webhook secrets, `NUMT_PUBLIC_APP_ORIGIN`, and the
      rate-limit namespace.
- [ ] Sign in to each origin separately and confirm the other origin still
      requires its own sign-in. Session cookies are host-only (`__Host-` prefix)
      and cannot cross origins.
- [ ] Negative test, using only a disposable Neon branch: set an identity
      comment with the wrong mode or source branch ID, point a disposable
      deployment of that same environment at it, and confirm readiness fails.
      Never copy Official credentials into the Beta project, even temporarily.

## 3. Caldecott's Judge invitation (Official)

Caldecott participates as a real **Judge**, not as an ADMIN. Use the intended
address `caldecottyuan@gmail.com`.

- [ ] Confirm the correct Official tournament exists and uses the
      opponent-adjusted formula.
- [ ] Confirm Caldecott's account does not already hold ADMIN in that
      tournament. A membership has exactly one role per tournament, so a claim
      by an account with a different role fails with a conflict.
- [ ] An Official ADMIN opens **Judges**, selects **Invite Judge**, enters
      Caldecott's name and `caldecottyuan@gmail.com`, and selects **Send
      invitation**. TrialTab creates a Judge identity bound to that address and
      sends an activation link through Official's Resend configuration.
- [ ] Caldecott opens the link, signs in or creates an account with the same
      email address, and verifies the one-time code. The claim succeeds only for
      an account that owns the invited address. It creates a JUDGE membership
      and rotates his Session.
- [ ] Confirm the Judges page shows the invitation as claimed. If the email
      bounces or expires, use the resend action; do not create a second Judge.
- [ ] Do not grant Caldecott ADMIN. If he also tests Beta, Beta is a separate
      deployment with separate accounts and memberships; nothing carries over.

## 4. Exact-tournament Judge assignment

- [ ] In **Judges**, assign Caldecott to the exact pairing and position
      (Presiding or Scoring) with **Assign**.
- [ ] Ask Caldecott to open the Judge Portal and confirm he sees only that
      tournament and that assignment.
- [ ] To remove access, use **Revoke access**. An open Draft is cleared from
      his Portal on the next read; his submitted Ballots remain on record.

## 5. Rehearsal Ballot in each environment

- [ ] Create a clearly named disposable rehearsal tournament in each
      environment. Never rehearse in the real tournament.
- [ ] Official: Caldecott saves a Draft, submits a Ballot with per-score
      comments, and an ADMIN reopens it once and sees the revision history.
- [ ] Beta: the project owner enters the same Ballot as a paper Ballot.
- [ ] Remove or archive the rehearsal data according to the operations policy.

## 6. Per-pairing reconciliation

- [ ] Official: **Standings / Export → Reconciliation snapshot**. Enter a
      passphrase of at least 12 characters and download the snapshot yourself.
      The file is unsigned. Never accept a snapshot file from someone else as
      evidence of Official results.
- [ ] Beta: **Scoring reconciliation**. Choose the Beta tournament, the
      Official file, and the same passphrase, then select **Load and check**.
- [ ] Review **Tournament correspondence**. Both tournament names, formats,
      rounds, and team mappings must be the intended event. Confirm explicitly
      only if they are.
- [ ] Review **Calculation integrity** for both datasets. Investigate any
      **Calculation mismatch** before relying on either dataset.
- [ ] In **Scoring agreement**, resolve every **Ambiguous correspondence** by
      selecting the corresponding Ballots, and review **Missing or incomplete**
      records.
- [ ] Treat **Independent scoring differences** as expected when different
      Judges scored the pairing. They are not errors. Corrections are made only
      in Official, by an authorized ADMIN, through the normal Ballot workflow,
      and only when the paper record shows Official is wrong.
- [ ] Delete downloaded snapshot files when finished. See
      `docs/operations/scoring-reconciliation.md` for categories and limits.

## 7. Official standings and exports

- [ ] After each round, confirm every Official Ballot is submitted, then check
      **Standings / Export** in Official itself. Official's live standings are
      the results; reconciliation never replaces them.
- [ ] Confirm the Official dataset shows **Calculations verified** in
      reconciliation, as one additional consistency check of the exported data.
- [ ] Confirm the standings CSV and image exports match the Official Standings
      page exactly.

## 8. Rollback and incidents

- **Bad deployment.** Use Vercel's instant rollback to the previous production
  deployment of the affected project only. Never redeploy one environment's
  build into the other project.
- **Configuration failure.** If readiness fails after a variable change, the
  application is failing closed. Restore the previous variable values and
  redeploy; do not bypass the checks.
- **Database incident.** Follow `docs/deployment/backup-recovery.md`. Restore
  into a new branch first, replace any inherited identity comment with the new
  branch ID, verify the complete marker, and only then reattach.
- **Judge access problem.** Revoke or restore access from Judges. For a Judge
  who cannot submit online, follow
  `docs/operations/revoked-judge-paper-ballot-contingency.md`.
- **Reconciliation disagreement.** Official remains authoritative. Investigate
  the specific field, correct Official only if the paper record shows Official
  is wrong, and record the reason in the Ballot revision.
