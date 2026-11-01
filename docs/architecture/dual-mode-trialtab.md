# TrialTab dual-mode architecture

TrialTab has two deliberately separate operating modes built from the same Git
repository:

- **Official Scoring** uses the tab-room interface and workflow order recovered
  from commit `dcc0ba0e66d15ed697ef50a8c01e30bb3f1d800b` (July 7, 2026).
- **Beta Testing** uses the current October 2026 TrialTab application.

The historical source boundary is intentional. July 7 is the final early-July
snapshot containing the active-tournament checklist, separate courtroom
schedule, editable paper Ballots, Ballot review, standings/export, awards, and
championship workflow. The July 14 commit is a later mid-tournament patch and is
not the recovered interface baseline.

## One scoring implementation

Official Scoring does not contain a copied July standings implementation. Both
modes call the current APIs and current shared modules for:

- `opponent_adjusted_v2` standings;
- 0.5/0.5 tied Ballots;
- Courtroom All Loss penalties;
- submitted-versus-Draft and Reopened lifecycle inclusion;
- individual attorney and witness nominations;
- 4v4 twenty-score and 6v6 twenty-eight-score mappings; and
- per-Score comments.

Every authoritative standings and standings-export request rejects a Tournament
configured with `legacy_v1`, in both modes. Historical records remain intact for
audit and low-level compatibility tests, but they are read-only until an
authorized conversion procedure changes the Tournament configuration. The
application never silently rewrites the Tournament or recalculates it with the
retired formula.

The July schema is an operational subset of the current schema. Its Tournament,
Team, Pairing, Ballot, Score, Judge, JudgeAssignment, roster, award, All Loss,
and championship fields remain present. Current identity, Session, provenance,
lifecycle, ownership, and revision records are additive. No schema fork or data
conversion is required for the recovered interface.

## Isolation boundary

Mode selection is navigation between isolated deployments, never an in-process
database switch. A deployment has exactly one mode and one matching data
partition.

| Boundary | Official Scoring | Beta Testing |
| --- | --- | --- |
| Application mode | `official` | `beta` |
| Data partition | `official` | `beta` |
| HTTPS origin | Dedicated official origin | Dedicated beta origin |
| Vercel project | Dedicated project | Dedicated project |
| Neon database/branch | Official only | Beta only |
| Session records and host-only cookie | Official origin only | Beta origin only |
| CSRF, OTP, activation keyrings | Independent | Independent |
| Upstash resource and namespace | Independent | Independent |
| Resend sender/webhook configuration | Independent | Independent |

The two projects may use the same private GitHub repository and commit. They
must not share a database URL, Neon branch, Upstash namespace, authentication
keyring, activation keyring, webhook secret, or `NUMT_PUBLIC_APP_ORIGIN`.

`resolveApplicationModeConfiguration` fails a deployed application before the
database client is selected unless all of these agree:

- `TRIALTAB_APPLICATION_MODE`;
- `TRIALTAB_DATA_PARTITION`;
- `NEXT_PUBLIC_TRIALTAB_APPLICATION_MODE`;
- `NUMT_PUBLIC_APP_ORIGIN`; and
- the selected exact origin from `NEXT_PUBLIC_TRIALTAB_OFFICIAL_ORIGIN` or
  `NEXT_PUBLIC_TRIALTAB_BETA_ORIGIN`.

The PostgreSQL runtime compares its pooled connection with
`TRIALTAB_POSTGRES_EXPECTED_DATABASE`, `TRIALTAB_POSTGRES_EXPECTED_HOST`,
`TRIALTAB_POSTGRES_EXPECTED_ROLE`, and
`TRIALTAB_POSTGRES_EXPECTED_BRANCH_ID`. The expected host is the direct Neon
host; the runtime derives and requires its exact `-pooler` counterpart. Those
values are supplied by the same deployment environment and therefore do **not**
prove physical isolation by themselves.

A deployed database must also own one strict JSON identity comment containing
its exact database name, Neon branch ID, and `official` or `beta` partition.
TrialTab reads the comment with `shobj_description()` and verifies every field
before the first Prisma model operation, in readiness, and before guarded
migrations. A missing, malformed, inherited, or mismatched marker fails closed.
This is database metadata, not a Prisma schema migration, and must be applied
and verified independently on each newly provisioned or restored database
before application credentials are attached.

Official and Beta must use different writable roles as well as different Neon
branches or databases. The marker prevents an accidentally swapped URL from
becoming writable under the other mode; distinct least-privilege credentials
limit the blast radius of a deployment-secret mistake.

The Official and Beta origins must be distinct exact HTTPS origins. Wildcards,
paths, query strings, fragments, credentials, and HTTP production origins are
rejected.

## Local validation

Local development remains Beta Testing when no mode variables are present. To
exercise both modes, run two separately configured local processes on different
ports with two disposable databases. Each process must have matching mode,
partition, current origin, and public-origin variables. Never point either
process at a staging or production URL for local validation.

## Release gate

Before either mode is deployed:

1. Complete local unit, regression, build, and disposable browser validation.
2. Obtain Claude Code's independent visual/UX and functional/security audit.
3. Provision separate Official and Beta projects and databases.
4. Set and read back each database-owned identity comment using its direct
   operator connection, then reconnect before runtime validation. A restored or
   cloned branch must receive a new comment with its own branch ID.
5. Apply the existing PostgreSQL baseline independently to each authorized
   target through the guarded direct-connection migration workflow.
6. Verify mode/partition fail-closed behavior, host-only cookies, exact-origin
   CSRF, Redis failure behavior, email links, and cross-origin separation.
7. Rehearse a beta write and prove it does not appear in Official Scoring.
8. Rehearse backup and recovery independently for the Official database.

No mode should be exposed to users until these live isolation checks pass.
