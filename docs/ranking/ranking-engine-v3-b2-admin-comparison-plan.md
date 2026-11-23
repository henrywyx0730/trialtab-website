# Ranking Engine v3 — B2 ADMIN Comparison: Implementation Plan

Status: **SUPERSEDED (2026-11-22) — not approved, not implemented.** The owner
later chose to keep v2 without a B2 diagnostic; see
`ranking-engine-v3-b2-simulation-results.md` §6. Kept for the record only.
Date: 2026-11-22
Branch/worktree: `analysis/ranking-v3` (base `d361027` = origin/main)

## 1. Decision being implemented

Decision 8, path 3 (owner choice, 2026-11-22): keep `opponent_adjusted_v2` as
the only official formula, and show the B2 ordering beside it, read-only, to
ADMIN only, so the owner can watch how often and where the two differ over
several real tournaments before deciding whether to adopt B2.

This is a Decision 4 diagnostic (ADMIN-only, team-level, labeled "not used for
ranking"). It is not a formula change.

## 2. What does NOT change (hard boundaries)

| Area | Guarantee |
| --- | --- |
| Official ranking | `calculateStandings`, `calculateTournamentStandings`, `rankStandings`, sort order and tie rules are untouched. |
| `/api/standings` payload | Byte-identical. B2 is served by a separate endpoint. |
| Standings image export and `/api/export/standings` CSV | Unchanged; B2 never appears in them. |
| Reconciliation snapshot | Unchanged; format stays locked to v2. |
| Awards, championship, pairings, ballots, All Loss | Unchanged. |
| Database | No schema change, no migration, no new enum value, no stored B2 results. B2 is recomputed on request from the same submitted Ballots. |
| `RankingFormulaVersion` / metadata registry | B2 is not registered as a formula version. |
| Official scoring policy | `assertOfficialScoringPolicy` still accepts only v2. |
| Who can see it | ADMIN of that tournament only (same check as `/api/standings`). Not PARTICIPANT, not JUDGE, not public. |

## 3. The B2 calculation (must match the research definition exactly)

Inputs: the same preliminary pairings (championship excluded) and the same
submitted Ballots (`submitted = true`, `lifecycleStatus = SUBMITTED`) that the
official Standings use.

1. Per Ballot, integer `PD = prosecutionTotal − defenseTotal`, `F` = scored
   fields per side (4v4: 10).
   Bounded margin `m = PD / (|PD| + 2F)` (equals the research
   `pd/(|pd|+2)` with `pd = PD/F`). This is a rational number.
2. Ridge-Massey: find θ minimizing `Σ_ballots (θ_P − θ_D − m)² + 1·Σ_teams θ²`
   (λ = 1). Teams with no submitted Ballot are excluded from the solve and
   shown with θ = 0 and "no Ballots". θ is centered (mean 0) over the solved
   teams, as in `analysis/ranking-v3/metrics.ts` `masseyRating(obs, 2, 1)`.
3. `S_B2 = 100·W + 20·clamp(θ, −1, 1)`, where W is the Official W from v2
   (Raw W − All Loss count, unchanged semantics). θ ignores All Loss, like OAP.
4. Order: `S_B2`, then W, then θ, then PD. Teams equal on all four share a
   rank; display order inside a tie is Team Number (same as v2).

Exactness: the solve is done with exact fractions (BigInt), reusing the
approach already used for OAP in `lib/standings/opponent-adjusted-v2.ts`, so
equal inputs give bit-identical θ and genuine ties are never split by
floating-point noise. With ≤ ~40 teams this is cheap.

Format: **4v4 only.** For 6v6 tournaments the section says "Not available for
6v6 (Decision 3 deferred)" and computes nothing.

## 4. What the ADMIN sees

A collapsed section at the bottom of the existing Standings page, below
"Team Ranking", closed by default and fetched only when opened:

> **Ranking comparison: B2 (diagnostic — not official, not used for ranking)**

Contents when opened:
- One sentence: "Official ranking is the table above. This compares it with
  candidate formula B2 for research only."
- A summary line: "Same order as official" or "N teams placed differently;
  finalists (top 2) same / different".
- A dense table, same styling as Team Ranking: Team, Official W, Official rank,
  B2 rank, change (e.g. "↑1", "—"), OAP, θ, PD. Rows that differ are marked
  with text (not color alone).
- Based-on line: number of submitted Ballots used.

No new navigation entry, no new page, no CSV/image export of B2.

## 5. Files expected to change

New:
- `lib/standings/b2-comparison.ts` — pure calculation (no Prisma, no I/O).
- `app/api/standings/comparison/route.ts` — `GET`, thin wrapper like
  `app/api/standings/route.ts`.
- `components/standings-b2-comparison.tsx` — the collapsed section.
- `tests/b2-ranking-comparison.test.ts` — calculation tests.

Edited:
- `lib/authorization/protected-tournament-reads.ts` — add
  `getRankingComparison` handler: authenticate, `requireTournamentAdmin`,
  reuse `loadTournamentForStandings`, compute v2 via
  `calculateTournamentStandings` and B2 via the new module, return
  `private, no-store` JSON.
- `lib/authorization/protected-tournament-reads.server.ts` — export it.
- `app/standings/page.tsx` — render the new component below Team Ranking
  (one import, one element).
- `tests/protected-tournament-reads.test.ts` and/or
  `tests/protected-tournament-read-routes.test.ts` — authorization cases.

Not touched: Prisma schemas, migrations, `lib/standings.ts`,
`lib/standings/metadata.ts`, `lib/standings/types.ts` (RankingFormulaVersion),
`lib/scoring/official-scoring-policy.ts`, reconciliation code, export code,
navigation.

The main checkout's uncommitted work does not touch any of these files
(checked 2026-11-22).

## 6. Tests (written first)

Calculation (`tests/b2-ranking-comparison.test.ts`):
1. Golden values: θ and ranks on small hand-built fixtures, with expected
   values computed independently (exact fractions) and checked against the
   research `masseyRating(obs, 2, 1)`.
2. Wins first: no θ value can move a team above one with more Official W
   (including half-wins and negative W from All Loss).
3. All Loss: changes W only; θ identical with and without the flag.
4. Championship pairings and unsubmitted / non-SUBMITTED Ballots are ignored.
5. Teams with no Ballots: θ = 0, flagged, no crash; zero-Ballot tournament
   returns an empty comparison.
6. Input-order independence: shuffled pairings/Ballots give identical output.
7. Exact ties share a rank.
8. 6v6 returns "not available", computes nothing.
9. Official v2 output is unchanged: existing `versioned-standings`,
   `standings-service`, `standings-api`, reconciliation and parity tests pass
   without edits.

Authorization: ADMIN gets 200; PARTICIPANT, JUDGE and non-members get 403;
unauthenticated gets 401; missing `tournamentId` gets 400; responses are
`private, no-store`.

Parity check (analysis side, not a re-evaluation): a script under
`analysis/ranking-v3/` compares the production module with the research
`masseyRating` + `"Massey"` architecture on randomly generated NUMT-format
tournaments and reports the maximum θ difference and any rank disagreement.
This only proves the port is faithful; it does not re-run the D8 evaluation.

Optional acceptance (needs owner): export a fresh reconciliation snapshot of
NUMT 2026 Fall from Official (existing read-only ADMIN feature), record its
full SHA-256, and confirm the comparison shows exactly the known result
(v2: team 2 = 7th, team 8 = 8th; B2: team 8 = 7th, team 2 = 8th; all else
equal). The ignored anonymized CSV is not used as a substitute.

## 7. Checks before reporting done

- `npx tsx --test tests/b2-ranking-comparison.test.ts` and the auth tests
- `npm test` (full unit suite)
- `npm run lint`
- `npm run build` (webpack, not Turbopack)
- Local manual check of the Standings page: section closed by default, opens,
  official table and image export unchanged, keyboard-accessible disclosure.
- Prisma commands are not needed (no schema change).

Before writing the route, read the Route Handler guide in
`node_modules/next/dist/docs/01-app/` as AGENTS.md requires.

## 8. Risks

- Owner confusion between the two orders. Mitigation: closed by default,
  "not official" in the heading, no export, official table stays first.
- Port drift from the research definition. Mitigation: golden tests plus the
  parity script.
- Extra server work per open. Negligible (one small exact solve).
- The comparison inherits Decision 5's open detail: during a tournament both
  orders are provisional in the same way; no separate handling is added.

## 9. Owner decisions needed before implementation

1. Placement: collapsed section on the Standings page (recommended) or a
   separate page.
2. 6v6: show "not available" (recommended) or compute it anyway.
3. Optional acceptance with a fresh Official snapshot: yes / skip.
4. Approve this plan for implementation in this worktree (production changes
   kept separate from the untracked research files so they can be committed
   on their own).
