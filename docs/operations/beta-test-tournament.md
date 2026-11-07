# Persistent Beta acceptance-test Tournament

Operator-only tool that adds one isolated Tournament to the Persistent Beta
database so Judge invitation and activation can be tested without touching a
real tournament. There is no API or UI for this; the application's Tournament
creation endpoint stays disabled.

## What it creates

Exactly one `Tournament` row, and nothing else:

| Field | Value |
|---|---|
| `id` | `trialtab-beta-acceptance-test` |
| `name` | `TrialTab Beta Acceptance Test` |
| `rounds` | `1` |
| `format` | `4v4` |
| `rankingFormulaVersion` | `opponent_adjusted_v2` |

No Judges, teams, participants, memberships, or administrator grants. The
existing administrator-bootstrap workflow grants the first ADMIN afterward.

## Safety properties

- Target pinned to Persistent Beta: branch `br-sweet-bonus-b8zw7grz`, endpoint
  `ep-hidden-glade-b85kc0qk`, database `neondb`, partition `beta`, role
  `trialtab_beta_runtime_01`. Neon main, the recovery checkpoint, the owner
  role, production, and the official partition are refused.
- Reuses the administrator-bootstrap target checks and requires the extra
  `TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM` value.
- Before any operation, verifies the server's own database identity marker
  (database, branch, partition) and current role, and that the role holds
  `SELECT` and `INSERT` on `Tournament`. The pinned endpoint matters because a
  copy of Persistent Beta carries the same marker.
- Uses the least-privileged runtime role, which already holds
  `SELECT, INSERT` on `Tournament` and `SELECT` on every other table. Owner
  credentials are not needed.
- `preflight` runs in a read-only transaction and writes nothing.
- `create` requires `--confirm CREATE_BETA_TEST_TOURNAMENT`, takes the same
  advisory lock as First-Tournament provisioning, and commits only if the
  Tournament count rose by exactly one and every other table's row count is
  unchanged.
- The fixed ID makes repeated or concurrent runs converge: a second run
  reports `already exists` and writes nothing. A different Tournament using the
  fixed ID or name is refused.
- Does not load `.env`.

## Commands

```bash
node --import tsx scripts/beta-test-tournament.ts preflight
node --import tsx scripts/beta-test-tournament.ts create --confirm CREATE_BETA_TEST_TOURNAMENT
```

Both need the pinned runtime-role environment (pooled and direct URLs,
`TRIALTAB_POSTGRES_EXPECTED_*`, `TRIALTAB_POSTGRES_MIGRATION_CONFIRM`, and
`TRIALTAB_BETA_TEST_TOURNAMENT_TARGET_CONFIRM`). Supply the password through a
hidden prompt that sets the environment; never put it in arguments, files, or
shell history.

Then grant the first ADMIN with the existing workflow:

```bash
node --import tsx scripts/admin-bootstrap.ts create --tournament-id trialtab-beta-acceptance-test --email <your admin email>
```

Enter the printed bootstrap selector at `/admin/bootstrap` on
`staging.trialtab.org`. The selector is shown once; keep it private.

## Removal

There is no supported delete path. Leave the Tournament in place, clearly
named; revoke test Judge access from the Judges page when testing is done.
