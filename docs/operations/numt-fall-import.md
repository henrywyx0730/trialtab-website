# NUMT Fall guarded import (operator runbook)

`scripts/numt-import.ts` adds Teams, participants (TeamMembers), staged Judges and preliminary Pairings to **one existing Tournament**, in **one named environment** (`beta` or `official`).

It never creates or reconfigures a Tournament. It never updates or deletes an existing row. It never issues Judge invitations or sends email. Every real run needs separate authorization.

## Source files (UTF-8 CSV only)

The header-only templates are in `docs/operations/numt-fall-import-templates/`. Each file needs a header row with these exact column names, in any order. XLSX is not accepted: the installed `xlsx@0.18.x` has published vulnerabilities, so export the spreadsheet to UTF-8 CSV first.

| File | Required columns | Optional columns | Rules |
| --- | --- | --- | --- |
| `teams.csv` | `team_number` | `team_name` | Team numbers are unique and 1–32 characters (letters, digits, space, `-`, `_`, `.`). A blank name never clears a stored name. |
| `participants.csv` | `team_number`, `participant_name` | `preferred_role` (`Attorney`, `Witness`, `Both`) | The team must be in `teams.csv` or already in the Tournament. Names are unique per team, compared case- and whitespace-insensitively. |
| `judges.csv` | `judge_name`, `invitation_email` | `can_judge_final` (`yes`/`no`, default `yes`) | Emails are unique after normalization, using the rule the Judges page applies. |
| `pairings.csv` | `round`, `prosecution_team_number`, `defense_team_number` | — | Preliminary rounds only, `1..rounds`. No team appears twice in a round, no team faces itself, and no matchup repeats. The championship is set up later through its existing workflow. |

All four files are optional, but at least one is required. Limits: 1 MiB and 5,000 data rows per file, strict quoting, and no multi-line fields or control characters.

## Commands

```bash
node --import tsx scripts/numt-import.ts plan   --environment beta --tournament-id <exact id> \
  --expect-format 4v4 --expect-rounds <n> --teams teams.csv --participants participants.csv \
  --judges judges.csv --pairings pairings.csv
node --import tsx scripts/numt-import.ts apply  <same flags> --confirm-plan <digest printed by plan>
node --import tsx scripts/numt-import.ts verify <same flags> [--expect-structure <digest from the other environment>]
```

- **`plan`** (the default) is a dry run in a PostgreSQL `READ ONLY` transaction. It prints counts, the team numbers and pairings it would create, any conflicts with their line numbers, and a **plan digest**.
- **`apply`** re-plans inside one Serializable transaction and writes **only if** the plan still matches the reviewed digest and has no conflicts. If anything changed in the meantime, such as a concurrent run, it stops with `PLAN_CHANGED` and writes nothing. Before committing, it re-reads the Tournament and rolls back unless every source row is present.
- **`verify`** is a read-only reconciliation. It reports what is present, missing or conflicting, gives Tournament totals, and prints a **structure digest**. That digest is built from business identifiers only (team numbers, member counts, preliminary pairings by round and team number), so a mirrored Official and Beta Tournament produce the same value without sharing database IDs.

Output contains counts, team numbers, round numbers, line numbers and codes only. It never contains names, email addresses or raw rows. Exit status 1 means the mode did not complete; nothing was written unless `Result: APPLIED` was printed.

## Target environment (checked before any query)

The script does not load `.env`. The operator supplies:

- `TRIALTAB_DATABASE_BACKEND=postgresql`, plus the runtime-role pooled URL `TRIALTAB_POSTGRES_DATABASE_URL`, the direct URL `TRIALTAB_POSTGRES_DIRECT_URL`, and the `TRIALTAB_POSTGRES_EXPECTED_*` values and `TRIALTAB_POSTGRES_MIGRATION_ENVIRONMENT` / `_CONFIRM`. These are the same target checks the admin bootstrap and Beta test-tournament tools use.
- `TRIALTAB_APPLICATION_MODE` and `TRIALTAB_DATA_PARTITION` equal to `--environment`. Official also needs its exact origin variables.
- `TRIALTAB_NUMT_IMPORT_TARGET_CONFIRM=<migration environment>:<partition>:<branch id>:<database>@<direct host>:<tournament id>`

**Beta** accepts only the pinned Persistent Beta branch, endpoint and runtime role. **Official** must use the `production` migration environment and must never be a Beta, main, checkpoint or disposable branch. After connecting, the database's own identity marker (database, branch, partition, current role) and the role's SELECT/INSERT privileges are verified. Any mismatch stops the run with `TARGET_CONFIGURATION_INVALID`.

## Judges: staged, not invited

Each imported Judge gets a Judge record and an unclaimed JUDGE identity holding the contact email, which are the records `POST /api/judges` creates, but **no activation credential and no email**. The Judges page shows each one as **Not invited**. Sending is a separate, separately authorized ADMIN action: **Send invitation** on that Judge's row.

Judge assignments are not imported. They are made on the Pairings page.

## Real-data procedure

1. Confirm the exact Tournament ID, format and round count in each environment. Never copy an ID from one environment to the other.
2. Run `plan` and review the counts, conflicts and digest. Resolve every conflict in the source or in the UI; the importer never overwrites anything.
3. With authorization, run `apply --confirm-plan <digest>`.
4. Run `verify` and confirm `RECONCILED`.
5. For the Official mirror, run the same steps against Official with its own Tournament ID. Leave `judges.csv` out unless Official needs those Judges. Then run `verify --expect-structure <Beta structure digest>` and confirm `Mirror structure: MATCHES`.
6. Only then, and only with separate authorization, send invitations from the Judges page.
