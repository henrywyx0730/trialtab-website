# Judge availability (operator runbook)

Judge availability limits which rounds and which positions (Presiding, Scoring) a Judge can be assigned to in one Tournament.

## How it works

- **Storage:** the existing `Judge.preferences` column holds a versioned JSON document, for example `{"trialtabJudgeAvailability":1,"rounds":[2,4],"positions":["PRESIDING"],"championship":false}`. Each Judge row belongs to exactly one Tournament, so availability is tournament-scoped. **No schema change or migration is involved.**
- **Unrestricted by default:** if the column is empty, or holds text that is not an availability document, the Judge is available for every round and both positions.
- **Restricted:** the Judge is available only for preliminary Pairings in the listed rounds, and only in the listed positions. A restricted Judge is not available for the championship unless `championship` is `true`.
- **Fail-closed:** if an availability document is corrupt, the Judge is available for nothing until it is corrected.
- **Pairings page:** the Presiding and Scoring dropdowns each list only the Judges available for that Pairing's round and that position.
- **Server:** `POST /api/judge-assignments` (create) and `PATCH` (reactivate) reject an unavailable Judge with `409 JUDGE_UNAVAILABLE`, even if the request bypasses the UI. Deleting an assignment is never blocked. Ballot submission and access revocation are not affected.
- **Existing assignments:** assignments made before a restriction was set stay as they are. The tool reports them and never modifies them.

## Source file (JSON, UTF-8, up to 256 KiB)

Keep real source files in the gitignored `data/` directory (for example, `data/judge-availability/numt-2026-fall.json`). Judge names never enter git that way.

```json
{
  "version": 1,
  "judges": [
    { "name": "Judge Name", "rounds": [2, 4], "positions": ["PRESIDING"] },
    { "name": "Other Judge", "rounds": [1, 3] },
    { "name": "Final Judge", "rounds": [4], "championship": true },
    { "name": "Freed Judge", "unrestricted": true },
    { "name": "Same Name", "email": "judge@example.org", "rounds": [1] }
  ]
}
```

- `positions` defaults to both positions. `championship` defaults to `false`.
- `"unrestricted": true` clears an existing restriction.
- Names are matched within the Tournament, ignoring case and extra whitespace. Each entry must match exactly one Judge. Add `email` (the legacy email or the invitation contact email) only to tell apart Judges who share a name.
- Judges the file does not list are left unchanged.

## Commands

The script does not load `.env`. It needs the same target variables as `scripts/numt-import.ts` (see `numt-fall-import.md`, section "Target environment"), plus its own confirmation variable:

```
TRIALTAB_JUDGE_AVAILABILITY_TARGET_CONFIRM=<migration environment>:<partition>:<branch id>:<database>@<direct host>:<tournament id>
```

An import confirmation never authorizes this tool. After connecting, the tool verifies the database identity marker and the runtime role's privileges:

- `plan` needs SELECT on Tournament, Judge, TournamentIdentity, JudgeAssignment and Pairing.
- `apply` with the runtime role also needs UPDATE on `Judge.preferences`. Where the runtime role lacks it (Official), use the owner apply below. Do not grant the runtime role anything.

```bash
node --import tsx scripts/judge-availability.ts plan  --environment official --tournament-id <exact id> --source data/judge-availability/numt-2026-fall.json
node --import tsx scripts/judge-availability.ts apply --environment official --tournament-id <exact id> --source data/judge-availability/numt-2026-fall.json --confirm-plan <digest printed by plan>
```

- **`plan`** (the default) is a dry run inside a PostgreSQL `READ ONLY` transaction. For each entry (identified by its position in the file, never by name) it prints one status:
  - `SET`, `CLEAR` or `UNCHANGED`;
  - or a conflict: `JUDGE_NOT_FOUND`, `JUDGE_AMBIGUOUS`, `JUDGE_MATCHED_TWICE`, `ROUND_OUT_OF_RANGE`, `PREFERENCES_OCCUPIED` (the column holds other free text, which is never overwritten).

  It also lists any current assignments that the new availability would not allow, and prints a plan digest.
- **`apply`** re-plans inside one Serializable transaction. It writes only if the plan still matches the reviewed digest and has no conflicts. Each write is a compare-and-set on the exact reviewed column value. Before committing, it re-reads every entry and rolls back unless all of them match. If current assignments fall outside the new availability, `apply` stops unless `--allow-existing-assignments-outside-availability` is passed. Those assignments are still left unchanged.
- **Idempotent:** after a successful apply, `plan` reports every entry `UNCHANGED` with `Result: ALREADY_APPLIED`, and another `apply` writes nothing.

Exit status 1 means the mode did not complete. Nothing was written unless `Result: APPLIED` was printed.

## Owner apply (when the runtime role has no UPDATE)

Official's runtime role (`trialtab_official_runtime_01`) has SELECT but not UPDATE on `Judge.preferences`, and it keeps it that way. For that case, `scripts/judge-availability-owner-apply.ts` applies a plan that was already reviewed with the runtime role, through an existing database-owner connection.

```bash
node --import tsx scripts/judge-availability-owner-apply.ts --environment official --tournament-id <exact id> \
  --source data/judge-availability/numt-2026-fall.json --confirm-plan <digest from the runtime-role plan> --expect-writes <n>
```

- **Same target guard.** The same runtime-role target variables and `TRIALTAB_JUDGE_AVAILABILITY_TARGET_CONFIRM` are required, unchanged.
- **Owner connection string:** typed at a hidden TTY prompt only. It is never accepted from environment variables, arguments or files, and it is never printed, logged or saved. Do not store it in Vercel, `.env` files or the shell history. It must:
  - point at exactly the guarded **direct** (non-pooler) host and database;
  - not use the runtime role;
  - include `sslmode=require` or `verify-full`, with no other parameters except `channel_binding`.
- **Typed confirmation:** the operator must type `APPLY <tournament id> <n>`.
- **Checks after connecting:**
  - the database identity marker (database, branch, partition) and the owner role are verified;
  - the owner must be able to UPDATE `Judge.preferences`.
- **The write:** the unchanged apply service runs in one Serializable transaction. It requires all of the following:
  - the reviewed digest;
  - zero conflicts;
  - exactly `--expect-writes` Judge writes;
  - a compare-and-set on each reviewed value;
  - a full-row check that rolls back if anything other than the planned Judges' `preferences` changed;
  - a final re-read.
- **Runtime role unchanged:** its privileges on `Judge` are read before and after the write and must be identical. The tool never runs GRANT or REVOKE.
- **Re-runs:** after success, the runtime-role `plan` reports `ALREADY_APPLIED`, and the old digest is refused with `PLAN_CHANGED`.

## What the tool never does

Neither tool changes anything except `Judge.preferences`. It never creates or deletes Judges. It never changes identities, roles, memberships or invitations, and never sends email. It never touches assignments, Ballots or scores.
