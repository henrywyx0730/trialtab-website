# Ranking Engine v3: B2 confirmatory simulation results

Date: 2026-11-22. Research only: no production code, ranking, data or pairing
changes. Protocol: `ranking-engine-v3-b2-simulation-protocol.md`, frozen
before any result was computed (SHA-256 `638f8e67…19e4f`, verified by the
script at run time). Full tables: `analysis/ranking-v3/output/simulation2-b2.md`
(generated, ignored by Git). Reproduce:

```bash
npx tsx analysis/ranking-v3/simulate2-b2.mts smoke
```
```bash
for f in P1 P2 P3 P4 P5 P6 P7 S1 S2 S3 S4 S5 S6 S7 S8 S9 S10; do npx tsx analysis/ranking-v3/simulate2-b2.mts run $f 2000; done
```
```bash
npx tsx analysis/ranking-v3/simulate2-b2.mts report
```

## 1. What was run

- 17 families × 2,000 tournaments = 34,000 tournaments, 4 rounds each, 2 judges
  per pairing, fresh SHA-256-derived seeds.
- Every schedule follows NUMT's observed format: two fixed groups, every round
  cross-group, strict P/D alternation, no rematches (checked by the smoke run).
- v2 and B2 are compared on identical Ballots in every tournament.

## 2. Result under the frozen rule

**Verdict: SUPPORTED FOR ADOPTION** (all four conditions pass).

| Condition | Result |
|---|---|
| 1. Within-W ordering (M1), pooled primary: Δ ≥ +2.0 pp, lower bound > 0 | PASS: v2 74.59% → B2 77.31%, Δ **+2.71 pp [2.44, 2.99]** |
| 2. M1 non-inferior (−1 pp) in each primary family (Holm) | PASS: Δ positive in all 7 (+1.29 to +3.49 pp) |
| 3. Finalist accuracy (M2) non-inferior (−1 pp) in each primary family (Holm) | PASS: Δ between −0.05 and +0.43 pp |
| 4. Guardrails (upper bound ≤ +0.10 places; 0 violations) | PASS: all within ±0.02 places; biased-judge gain slightly *lower* with B2; 0 monotonicity or wins-dominance violations in 34,000 tournaments |

Secondary families: B2 is ahead on M1 in 16 of 17 families. The exception is
S4 (judge×team interaction), where it is neutral (+0.35 pp [−0.39, 1.08]).

## 3. How large the effect is in practice

For the NUMT-sized family P1 (10 teams, schedule as observed):

| Measure | Value |
|---|---|
| Within-W ordering accuracy | 74.7% → 77.0% (+2.31 pp [1.47, 3.15]); 9.1% of the gain an oracle could reach |
| Tournaments where any published rank would differ | 29.5% (typically 2 teams swap inside an equal-W group) |
| Tournaments where the finalist pair would differ | 3.3% |
| Net effect on finalists | +0.55 correct finalists per 100 tournaments (roughly B2 right in 58% of the swaps, if each swap involves one true finalist) |
| Tournaments where first place would differ | 3.6%; on the same assumption, B2 right in roughly 60% of those |

Read plainly: B2 is a consistent but **small** improvement. It changes the
published order in about 3 of 10 NUMT-sized tournaments. It changes who
reaches the final in about 1 of 30, and in those cases it is right somewhat
more often than v2, not always.

The NUMT-as-observed family on its own (P1) has a point estimate above +2.0 pp
but a lower bound of +1.47 pp. The rule is evaluated on the pooled primary
families, as frozen, and the 16-team families contribute more equal-W pairs
to the pool.

## 4. Deviations and limits

1. **The thresholds were proposed by the analyst**, written and frozen before
   the run, but not approved by the owner in advance. If the owner prefers a
   different bar, every estimate is in the full tables, but a rule chosen now
   would be post hoc.
2. **A descriptive measure was added after the first run** (§3: how often
   standings would differ). This changed the script, so all 17 families were
   re-run on the same seeds. The decision tables of both runs are
   byte-identical.
3. **Synthetic data.** The score model is the Phase 1B model, calibrated on
   one NUMT tournament. Real-data checks still matter. On NUMT 2026 Fall, B2's
   leave-one-round-out stability was 0.960 versus v2's 0.978. Only the 1-win
   group would change (8 > 2 > 4).
4. **Not measured here:** explainability to coaches. OAP can be explained in a
   sentence; θ needs a "rating from all margins" explanation.
5. The Championship is selected by hand; "finalist accuracy" assumes the top 2
   of the standings would be chosen.

## 5. Owner decision still required

The simulation answers "is B2 better on NUMT-format schedules?": yes, slightly
and consistently, with no new risk found. It does not decide whether a small
gain is worth a published-formula change (a new version, an explanation for
teams, and standings that differ from v2 in about 30% of tournaments).
Options:
- **Adopt B2 as a new formula version** for future tournaments, with v2 kept
  for past ones.
- **Keep v2**, recording that B2 is slightly better but not enough to change
  the published formula.
- **Show B2 as an ADMIN-only diagnostic** (Decision 4) and decide after real
  tournaments.

## 6. Owner decision (2026-11-22)

**Keep v2. B2 is not adopted and is not built as an ADMIN diagnostic.**

Sequence:
1. The owner first chose the ADMIN-only comparison and an implementation plan
   was written (`ranking-engine-v3-b2-admin-comparison-plan.md`, now
   superseded; nothing was implemented).
2. After reviewing the full B2 definition, the owner found it too complex and
   asked whether a simpler, much fairer formula could be designed from scratch.
3. The existing results answer that question. Under Decision 1 (Official W
   always first), even an oracle that orders every equal-W group by true
   strength reaches only 72.0% finalist accuracy (M2) in the NUMT-sized family
   P1, against 69.6% for v2 and 69.9% for B2. Most finalist error comes from
   noisy Ballot decisions, which no within-W tie-break can remove. A much
   fairer result would need a policy change to Decision 1 or more information
   per tournament (for example more Judges per pairing or more rounds), not a
   new tie-break formula. Neither was requested.
4. The owner chose to keep v2.

Recorded reason: B2's gain is real but small, and its explanation (a rating
solved from all margins at once) is materially harder to give teams than
OAP's one-sentence description. No formula version, migration, policy change
or diagnostic follows from Decision 8.

RESEARCH ONLY — B2 SUPPORTED UNDER THE FROZEN RULE — NOT ADOPTED: OWNER KEPT V2 (2026-11-22) — NO PRODUCTION CHANGES
