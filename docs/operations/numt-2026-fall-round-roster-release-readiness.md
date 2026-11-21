# NUMT 2026 Fall Round Roster Release Readiness

Date: November 20, 2026 (America/Chicago)  
Tournament start: November 21, 2026  
Implementation base: `a3424758a040e82cc74ec102909e4800c0a1e52f`  
Working copy: isolated detached worktree; the original checkout and its unfinished password-authentication work were not modified

## Decision

**Conditional GO.** The implementation is a release candidate with no database migration or new runtime privilege requirement. It is safe to deploy before the tournament only after both release conditions below are completed:

1. Confirm that commit `a3424758a040e82cc74ec102909e4800c0a1e52f` is still the intended current `origin/main`, or rebase/reapply this change onto the actual latest `origin/main` and rerun the gates.
2. Run the targeted Playwright suite and the manual two-account verification in an environment that permits a localhost web server.

The managed implementation environment could not resolve the GitHub remote and prohibited binding the Playwright/Next test server to `127.0.0.1:3417`. Those are verification gaps, not observed application failures. Do not deploy if either release condition exposes a regression.

## Audit Findings

### Already implemented

- `TeamMember` is the authoritative participant identity. It stores `teamId`, `name`, optional preferred role, optional side preference, character name, notes, and creation time.
- `RoundRoleAssignment` is the existing round roster model. It relates a `TeamMember` to a pairing, team, side, role, and optional witness slot. No second roster model was needed.
- Pairings already define the tournament, round, prosecution team, and defense team.
- The existing roster endpoints already read and replaced assignments for one pairing/team/side, and the Official Roster page already selected opening, closing, witnesses, and directing attorneys.
- Judge Ballots already store scoring by side, category, and witness slot. Draft saves, automatic saves, formal submission, reopening, administrator correction, optimistic ballot revision checks, complete revision snapshots, and submitted-ballot locking already existed.
- Award nominations remain ballot-owned records containing `teamId`, `studentName`, category, side, rank, and points. They do not currently reference `TeamMember` or `RoundRoleAssignment`.
- Tournament access already uses current Session identity, tournament membership, and role grants rather than browser-stored authority.
- The existing PostgreSQL runtime contract already grants `SELECT, INSERT, DELETE` on `RoundRoleAssignment` and `SELECT` (plus separately released roster-management privileges) on `TeamMember`.

### Missing before this change

- The roster page omitted crossing-attorney selection.
- It supported only two witness slots even for a 6v6 tournament.
- It contained hard-coded witness-character lists unrelated to imported `TeamMember` identities.
- Roster replacement had no stale-write token, so two administrators could overwrite each other.
- Roster mutation still permitted a team participant path, despite the requirement that tournament administrators control round role selection.
- The Judge pairing projection did not include role assignments, so the Ballot could not display participant names.
- Score fields had no explicit mapping from scoring category to roster role.
- Missing assignments were not displayed beside the corresponding Judge score field.

## Implemented Behavior

- Administrators choose from the selected team's imported `TeamMember` roster for each pairing, side, and role.
- The page supports opening, closing, witness performer, directing attorney, and crossing attorney roles for two slots in 4v4 and three slots in 6v6.
- Every field has an explicit `Unassigned` option. Incomplete rosters remain saveable and Judge scoring remains available.
- Roster writes are ADMIN-only and revalidate pairing tournament, side/team ownership, team membership of every selected participant, supported roles, and format-specific witness slots inside the write transaction.
- Each roster read returns a deterministic ETag. Each replacement requires `If-Match`; a stale administrator receives `409 CONCURRENT_MODIFICATION` and cannot overwrite the newer selection.
- Replacement runs in a retryable Serializable transaction. Duplicate role keys, cross-team members, cross-tournament targets, malformed roles, and contradictory pairing/team/side relationships fail closed.
- Authorized Judge pairing reads now return a minimal participant projection: side, role, witness slot, and participant name. Member IDs and unrelated roster data are not exposed.
- Judge scoring categories map to the roster as follows:

| Ballot category | Round roster role |
| --- | --- |
| Opening Statement | `opening` |
| Directing Attorney | `direct_attorney` |
| Witness on Direct | `witness` |
| Witness on Cross | `witness` |
| Crossing Attorney | `cross_attorney` |
| Closing Argument | `closing` |

- The Judge Ballot displays the selected participant name under each score label, or `Unassigned participant` when no assignment exists.
- Ballot payloads, score values, comments, award nominations, automatic save behavior, submission validation, revision handling, reopen/correction behavior, and submitted locking were not changed.

## Exact Files Changed

Application:

- `app/rosters/page.tsx` — format-aware administrator role selection, crossing attorneys, explicit unassigned state, and ETag conflict handling.
- `app/judge/judge-portal.tsx` — participant names and unassigned indicators beside scoring categories.
- `lib/authorization/admin-roster-client.ts` — versioned roster saves and conflict result handling.
- `lib/authorization/judge-pairing-reads.ts` — validated minimal Judge roster projection.
- `lib/authorization/protected-tournament-reads.ts` — roster ETag response.
- `lib/authorization/roster-mutations.ts` — ADMIN-only authorization, format validation, ownership checks, Serializable replacement, and stale-write rejection.
- `lib/authorization/round-roster-version.ts` — canonical roster ETag generation and `If-Match` validation.
- `lib/ballots/judge-ballot-portal.ts` — strict role-assignment parsing and score-to-participant mapping.

Tests:

- `tests/admin-roster-client.test.ts`
- `tests/admin-roster-routes.test.ts`
- `tests/e2e/judge-ballot-smoke.spec.ts`
- `tests/judge-ballot-portal.test.ts`
- `tests/judge-pairing-reads.test.ts`
- `tests/participant-roster-mutations.test.ts`
- `tests/participant-roster-routes.test.ts`

Release documentation:

- `docs/operations/numt-2026-fall-round-roster-release-readiness.md`

## Database and Privileges

No Prisma schema, SQL migration, production data, seed data, or backfill was changed.

No new privilege is required. The workflow uses the existing runtime operations:

- `TeamMember`: `SELECT`
- `RoundRoleAssignment`: `SELECT`, `INSERT`, `DELETE`

The current Official and Persistent Beta privilege contracts already contain these grants. The existing `TeamMember` roster-management release may also grant `UPDATE` and `DELETE`, but this change does not require them.

No award migration was introduced. Connecting `AwardNomination` to `TeamMember` would require historical-data profiling, a separately reviewed migration, and an explicit backfill policy. This release deliberately leaves existing award rows and name-based award entry unchanged and introduces no second identity-matching path.

## Verification Results

| Gate | Result |
| --- | --- |
| Focused roster/Judge tests | PASS — 35/35 |
| Relevant roster, ballot lifecycle, awards, Official/Beta, and PostgreSQL audit tests | PASS — 128 passed, 1 intentional skip |
| Full TypeScript test inventory | 1,054 passed, 6 skipped; 7 environment-only failures in the process-group migration harness because `ps` is prohibited by the sandbox |
| TypeScript `--noEmit` | PASS |
| ESLint | PASS |
| SQLite Prisma validation | PASS |
| PostgreSQL Prisma validation | PASS |
| Production configuration smoke tests | PASS — 26/26 |
| Next production build with webpack | PASS — compiled, type-checked, and generated all 63 pages |
| Repository-default Turbopack production build | BLOCKED BY ENVIRONMENT — Turbopack attempted an internal localhost bind and received `EPERM`; no source error was reported |
| Targeted Playwright roster and Judge Ballot suite | BLOCKED BY ENVIRONMENT before test execution — Next test server bind to `127.0.0.1:3417` received `EPERM` |
| Production writes/deployment | NOT PERFORMED |

The focused coverage includes participant selection and replacement, distinct selections across rounds, side/role mapping, unassigned roles, 4v4/6v6 slot validation, Judge display mapping, pre-existing saved score restoration, submitted-ballot locking, stale administrator conflicts, unauthorized writes, cross-team/cross-tournament IDOR, award integrity, and existing ballot save/submit/correction behavior.

## Risks for NUMT 2026 Fall

1. **Browser release gate remains outstanding.** Route and UI source tests pass, but a real browser could not be started in this environment. Complete the targeted Playwright and manual checks before deployment.
2. **Remote freshness was not independently verified.** The isolated worktree uses the locally cached `origin/main` at `a3424758...`; network DNS was unavailable. Integrate only after comparing it with the real remote.
3. **Participant labels are a live roster projection, not a ballot snapshot.** Submitted Ballot rows and revision history are immutable, but a later administrator roster correction changes the participant label shown when that pairing is reloaded. For this tournament, finalize and verify both sides' rosters before Judges submit. Treat any post-submission roster correction as an explicit tab-room operation and re-review affected Ballots. A permanent historical participant snapshot would require a separately designed schema migration.
4. **Round roster changes do not have their own audit-log table.** Serializable writes and ETags prevent accidental stale replacement, but they do not create a durable administrator change history. Avoid nonessential roster edits after scoring begins.
5. **Existing award nominations are name-based.** This release preserves them and does not add inconsistent matching, but it also does not solve historical duplicate-name ambiguity.

## Exact Manual Owner Verification

Perform these steps first in Beta or an isolated preview using test identities and a disposable pairing. Do not use a live submitted Ballot for destructive testing.

1. Confirm the integration base against the remote:

   ```text
   git fetch origin
   git rev-parse origin/main
   ```

   If the result is not `a3424758a040e82cc74ec102909e4800c0a1e52f`, rebase or reapply the change and rerun every gate.

2. In a normal development environment that permits localhost servers, run:

   ```text
   npm ci
   npx prisma validate
   npx prisma validate --config prisma/postgresql/prisma.validation.config.ts
   npx tsc --noEmit
   npm run lint
   npm test
   npm run build
   node --import tsx scripts/e2e/run-playwright.ts tests/e2e/admin-rosters.spec.ts tests/e2e/admin-rosters-tournament.spec.ts tests/e2e/judge-ballot-smoke.spec.ts
   ```

3. Sign in as a tournament ADMIN. Open **Official Roster** for **NUMT 2026 Fall**. Confirm exactly five Round 1 pairings appear and that each side lists only members of the correct team.
4. For one disposable/test pairing, select different people for opening, closing, witness performer, directing attorney, and crossing attorney. Save, reload, and confirm every selection persists.
5. Leave at least one role unassigned. Save and confirm it reloads as `Unassigned` without blocking the rest of the roster.
6. Set a different participant for the same role in another round. Return to Round 1 and confirm its participant did not change.
7. Open the same roster in two administrator tabs. Save a change in tab A, then attempt a different save in stale tab B. Confirm tab B reports that the roster changed and does not overwrite tab A.
8. Sign in as the Judge assigned to that pairing. Confirm every score category shows the correct participant, including that the crossing attorney belongs to the side receiving the `cross_exam` score and the witness name appears for both witness performance scores.
9. Confirm an incomplete role displays `Unassigned participant` and all existing score/comment controls still work.
10. Save a draft, reload it, and confirm scores, per-score comments, general comments, award nominations, and participant labels remain correct.
11. Submit the Ballot. Confirm all scoring controls are locked and a direct resave is refused. Use the existing administrator reopen/correction workflow on disposable data and confirm its revision history remains intact.
12. Verify a participant, Judge-only account, and administrator from another tournament cannot change the roster. The server must return a bounded denial and the roster must remain unchanged.
13. Before opening Judge scoring in Official, perform a read-only count check for NUMT 2026 Fall: 10 teams, 46 `TeamMember` rows, and five Round 1 pairings. Review every pairing's prosecution and defense roster selections with the tournament administrator.
14. After deployment, monitor the first roster save and first Judge draft in each mode. If participant labels are missing or mismatched, stop roster edits, preserve the existing Ballots, and roll back the application release; no database rollback is required for this change.

## Release Boundary

No files were staged or committed. No branch was pushed. No deployment, migration, privilege change, backfill, or production write was performed.

## Verification Addendum — November 20, 2026 (independent verification)

This addendum supersedes the "Conditional GO" conditions above. Both conditions were completed in a normal local environment. Nothing was staged, committed, pushed, deployed, migrated, granted, or written to production.

### Release conditions

1. Remote freshness: `git fetch origin` succeeded; `origin/main` is still `a3424758a040e82cc74ec102909e4800c0a1e52f`, so no rebase is needed.
2. Browser gate: completed in Beta and Official mode against disposable SQLite databases (see results).

### Defects found and fixed during verification

- The two Official Roster browser specs still addressed the Opening selector as the third form `select`. The removed hard-coded witness selectors shifted it to the first. Test-only fix.
- The new Judge participant-label browser test assumed seed-only roster state. An earlier roster spec in the same run also assigns Closing, so the test now asserts by field key. Test-only fix.
- Judge pairing reads previously returned `409 AUTHORIZATION_CONFLICT` for the whole Judge Portal when any stored roster row was invalid or duplicated. A single bad row would have blocked every Ballot for that Judge. There are no database constraints on `RoundRoleAssignment`. Invalid rows (wrong team or side, out-of-format slot, blank name) and every row of a duplicated role are now omitted. The affected field shows "Unassigned participant"; no name is guessed and no cross-team name is ever shown.

### Judge Ballot UI, comments, alignment, and export

- Visual refinement on the Judge Ballot only:
  - consistent `rounded-lg` controls and lighter borders;
  - a black top rule for Prosecution and a TrialTab-blue top rule for Defense;
  - clearer label, participant, and score hierarchy;
  - the cross-side note now sits on the label line, so paired inputs align.
- Comments (per score and general) use `components/auto-size-textarea.tsx`:
  - grow with typed, pasted, and reopened text, with no inner scrolling and no character limit;
  - the caret position is preserved;
  - the field re-measures when the layout width changes.
- Alignment: the witness ("case-in-chief") blocks no longer have the `border-l pl-4` left rule and indent. They align exactly with Opening Statement on desktop and mobile.
- Export: the Ballot had no export feature; Judges printed or saved the page as PDF. A real Chromium PDF of the old page showed:
  - General comments clipped to the visible textarea (6 of 14 lines);
  - unfilled scores printed as the "0–10" placeholder;
  - form controls split across pages.

  The reported missing scores and award rankings did not reproduce in Chromium. Form-control printing differs by browser, so the fix does not depend on it. "Print / Save PDF" (and any browser print) now renders `components/judge-ballot-print-record.tsx`, a plain-text record built from the same editor state:
  - every score, with a genuine 0 shown as "0" and empty fields shown as "Not scored";
  - per-score comments and full General comments;
  - all award ranks, with empty ranks shown as "Not ranked";
  - participant, side, round, courtroom, Judge, status, and revision;
  - a warning when it includes unsaved edits.

  The record exists in the DOM only while printing, so it adds no duplicate text for screen readers. It creates no endpoint and writes nothing.

### Verification results

| Gate | Result |
| --- | --- |
| Focused roster, Judge, and UI unit tests | PASS — 65/65 |
| Full TypeScript unit suite | PASS — 1,076 passed, 6 skipped, 0 failed (process-supervision tests now run) |
| Production configuration smoke tests | PASS — 26/26 |
| TypeScript (`tsc --noEmit`, excluding iCloud duplicate build artifacts) | PASS |
| ESLint (full) | PASS |
| Prisma validate (SQLite and PostgreSQL) | PASS |
| Default production build (Turbopack) | PASS — 63 pages |
| Official-mode production build | PASS — 63 pages |
| Browser, Beta mode (admin ballots, Official Roster, Judge Ballot smoke, Judge Ballot UI and print) | PASS — 32/32, plus runner database verification |
| Browser, Official mode (same, plus `official-mode.spec.ts`) | PASS — 41/41, plus runner database verification |
| Rendered PDF inspection (draft and submitted) | PASS — text extracted and pages rendered; matches saved Ballot |

### Remaining limitations

- Pre-existing, unchanged: a per-score comment is stored only with its score. Saving a draft drops comments on fields that have no score yet; they disappear on reload. Submitted Ballots are unaffected, because submission requires every score. Advise Judges to enter the score before its comment.
- Print output was verified in Chromium (real PDF) only, not in Safari or iOS print.
- Browser tests used SQLite. The PostgreSQL browser suite needs an explicitly confirmed disposable PostgreSQL target and was not run. Persistence code was not changed.
- This worktree lives in `~/Documents`, which iCloud syncs. Sync created ` 2` duplicates of generated files (`.next`, `app/generated`, `node_modules/.bin`). Tracked source files are unaffected.

## Addendum 2 — Judge Portal navigation and award candidates (November 20, 2026)

### Classic audit

- `/judge` has been a single page since its first commit (`b4aa426`, October 17), with an "Assigned pairings" sidebar beside the Ballot.
- The Classic interface (`components/official-scoring-home.tsx`) linked Judges to the same `/judge` page.
- Before October 17 there was no Judge Portal at all; administrators entered paper Ballots.
- No separate Classic round-landing Judge Portal exists in any branch, commit, or local copy.
- The reusable Classic mechanism is the award picker in Paper Ballot Entry (`app/ballots/page.tsx`):
  - candidates come from both teams' TeamMember lists, filtered by side and preferred role;
  - names already ranked in the same category are excluded;
  - the stored value is the plain `studentName`.

### Changes

- **Navigation**, inside the existing `JudgePortal` component (loading, saving, submission, and guards unchanged):
  - the Judge Portal landing lists Round 1–N and Championship, with each assigned pairing's Ballot status, and "No assignment" for other rounds;
  - opening a pairing shows a full-width Ballot with "Back to Judge Portal" and no sidebar;
  - the URL carries `pairingId`, so refresh reopens the Ballot and browser Back and Forward move between the portal and the Ballot;
  - unsaved-change prompts cover the Back button, browser Back, Home, and sign-out.
- **Award candidates:**
  - Judge pairing reads now include `teamMembers` (side, name, preferred role) for the two teams of each assigned pairing only;
  - the Judge award field uses the Classic picker, with this round's performers listed first; choosing a student fills in the side;
  - a saved name that is no longer listed stays selectable;
  - pairings with no imported members keep the previous free-text field;
  - persistence is unchanged; no migration and no new privilege (`TeamMember` SELECT already granted).

### Verification

- Unit tests: 1,078 passed, 6 skipped, 0 failed.
- TypeScript, full lint, and Prisma validation: PASS.
- Default and Official production builds: PASS.
- Browser, Beta mode: 34/34. Browser, Official mode: 43/43. Both include the runner's database verification.
- Screenshots reviewed: portal landing (desktop and mobile), full-width Ballot, and Ballot layouts.
- The draft PDF was re-inspected.

### Correction — award candidates (owner decision, November 20, 2026)

The NUMT 2026 Fall workbook has no reliable role classification, so the role filtering inherited from Classic Paper Ballot Entry was removed:

- Both award pickers (Outstanding Attorneys and Outstanding Witnesses) list the complete imported rosters of both teams in the pairing. Nothing is filtered by preferred role, Round roster, or side.
- Each option shows the name and team, for example "Name — Team 101 · Prosecution".
- Choosing a student sets the side; the side control is locked to the student's team, except for a saved name no longer on the list.
- A student already ranked in a category is excluded from that category's other ranks. The same student may be ranked in both categories.
- Persistence is unchanged: `category`, `side`, `rank`, and `studentName`.
- Verification:
  - unit tests: 1,079 passed, 6 skipped;
  - browser, Beta mode: 34/34; browser, Official mode: 43/43;
  - the browser test adds a Witness-preferred Defense member and proves both pickers list both teams' members.

### Integration audit fix (November 20, 2026)

- `tests/e2e/admin-pairing-judge-assignments.spec.ts`: after a Judge reload, the test now expects the reopened "Round 2 Ballot" instead of clicking a Round 2 button. With the new Judge Portal, refresh reopens the Ballot named by `pairingId` in the URL. Test-only change.
- Combined with the Pairings round URL change in a disposable integration preview:
  - full browser suites: Beta 78 passed / 10 skipped, Official 76 passed / 12 skipped;
  - unit tests: 1,083 passed.
- The spec's Ballot Review "Reopen for Judge" status assertion is intermittently flaky. It also fails on untouched `a342475`, so it is not caused by this change.
