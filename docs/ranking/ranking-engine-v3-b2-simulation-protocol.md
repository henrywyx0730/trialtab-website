# Ranking Engine v3: B2 confirmatory simulation protocol

Status: **frozen before any result was computed** (2026-11-22). The SHA-256
of this file is recorded in the simulation output. Any later change to the
rules below must be reported as a deviation.

Requested by the owner ("a complete simulation") as the response to Decision 8.
It addresses the critique in `ranking-engine-v3-handoff-review.md` §3.
This is research only: no production code, ranking, data or pairing changes.

## 1. Question

B2 reorders teams **only within equal Official W groups**:
`S = 100·W + 20·clamp(θ, −1, 1)`, order S, W, θ, PD, where θ is the ridge
Massey rating on bounded margins `pd/(|pd| + 2)` per field, λ = 1, centered.
Production `opponent_adjusted_v2` (`S = 100·W + 20·OAP`) is the comparator.

Does B2 order equal-W teams by true strength better than v2, on schedules that
follow NUMT's real format, without new weaknesses?

## 2. Schedule model (from repository evidence, not assumed)

The NUMT 2026 Fall Ballot data (`output/numt-2026-fall-ballots-anonymized.csv`)
shows:
- 10 teams in two fixed groups of 5. Every round pairs group A against group B.
- Strict side alternation: group A is Prosecution in rounds 1 and 3 and
  Defense in rounds 2 and 4.
- No rematches. Each team meets 4 of the 5 opposite teams; each missed
  opponent is distinct (a Latin-square schedule).
- Pairings do not follow standings (rank correlation between paired teams is
  near zero or negative in rounds 2–4).
- 2 judges per pairing.

The repository has no pairing generator; pairings are entered by hand. The
Championship is one pairing (2 teams), entered by hand.

Pairing methods simulated, all with fixed groups and strict alternation:
- **latin** (NUMT as observed): a random Latin-square schedule drawn before
  Round 1.
- **rankMatched** (a plausible future practice): Round 1 latin; later rounds
  pair the i-th team of group A with the i-th of group B by current
  (W, PD) order, minimizing Σ|rank difference| without rematches
  (assignment problem).

## 3. Families

The score model is the Phase 1B model (team strength SD 5.1 points per side,
shared pairing noise SD 6.4, side noise SD 3.65, judge additive / scale /
compression / interaction / assignment parameters), plus an optional side
advantage. Groups are a random split unless stated.

Primary families (the decision rests on these):

| Key | Teams | Pairing | Change from base |
|---|---|---|---|
| P1 | 10 | latin | base (judge additive SD 8) |
| P2 | 10 | latin | strong additive judges (SD 12) |
| P3 | 10 | rankMatched | base |
| P4 | 16 | latin | base |
| P5 | 16 | rankMatched | base |
| P6 | 10 | latin | imbalanced groups (group A drawn by strength + noise) |
| P7 | 10 | latin | Defense advantage of 3 points per side |

Secondary families (robustness; reported, not decisive), all 10 teams, latin:
S1 weak judges; S2 multiplicative judge scale; S3 judge compression;
S4 judge×team interaction; S5 lenient judges on top pairings; S6 lenient
judges on bottom pairings; S7 small judge panel; S8 large judge panel;
S9 12 teams; S10 6v6 format (informational: Decision 3 is deferred).

Repetitions: 2,000 tournaments per family, 4 rounds each.

## 4. Seeds

Fresh seeds, unrelated to Phase 1B: the seed of repetition r in family k is
the first 4 bytes (big-endian) of
`SHA-256("trialtab-ranking-v3|b2-confirmatory|2026-11-22|" + k + "|" + r)`.
Phase 1B seeds are not reused.

## 5. Metrics (per tournament, paired: v2 and B2 on the same Ballots)

Primary:
- **M1 within-W pairwise accuracy.** Over all pairs of teams with equal
  Official W, the share ordered correctly by true strength (a tie in rank
  counts 0.5). Pooled estimate Σcorrect / Σpairs; paired difference B2 − v2
  with a ratio-estimator 95% interval over tournaments.
- **Oracle ceiling.** An oracle orders within W groups by true strength, so its
  M1 is 1. B2's **share of the attainable gain** is
  (M1_B2 − M1_v2) / (1 − M1_v2).
- **M2 finalist accuracy.** Share of the true top 2 (by strength) among each
  method's top 2 (ties broken by team number). Also reported for the oracle.

Secondary: full-ranking Spearman ρ; top-1 accuracy; share of tournaments where
the top-2 boundary falls inside an equal-W group (how often within-W order
matters for the final).

Guardrails (reused from Phase 1B): mean rank shift after re-drawing one
round's judges; after one anomalous Ballot; a weak team's rank gain from one
biased judge (+1.5 per field) and from permissive judges (+1 per field both
sides); monotonicity violations (+1 point must never lower a team's rank);
wins-dominance violations (a team ranked above one with more Official W).

## 6. Decision rule (proposed; adoption remains the owner's decision)

B2 is reported as **"supported for adoption"** only if all hold:
1. **Superiority (M1):** pooled over the primary families, the 95% lower bound
   of the M1 difference is above 0, and the point estimate is at least
   **+2.0 percentage points**.
2. **Consistency (M1):** in every primary family, M1 is non-inferior with
   margin −1.0 pp (Holm-adjusted one-sided α = 0.025 across the 7 families).
3. **Finalists (M2):** in every primary family, M2 is non-inferior with margin
   −1.0 pp (Holm-adjusted as above).
4. **Guardrails:** pooled over primary families, for each of the four rank
   guardrails the upper 95% bound of the paired difference (B2 − v2) is at
   most +0.10 rank places (lower is better for every one of them); and zero
   monotonicity and zero wins-dominance violations in every family.

Conditions 2 and 3 are two separate Holm families of 7 tests each. Each
test's null is "B2 − v2 ≤ −1.0 pp", with a one-sided normal p-value from the
paired estimate and its standard error.

Otherwise B2 is reported as **"not supported"** (if 1 fails with an upper
bound below +2.0 pp, or any of 2–4 fails) or **"inconclusive"** (if 1 fails
only because the interval straddles +2.0 pp).

The +2.0 pp and −1.0 pp margins are practical-significance proposals made
before seeing results. The owner may reject them; if so, the report still
gives every estimate and interval so a different rule can be applied, but
that would be a post hoc rule and must be labeled as such.

## 7. Limits stated in advance

- Synthetic tournaments; the score model is the Phase 1B model, calibrated on
  one NUMT tournament.
- Real-data out-of-sample checks (§3.6 of the handoff review) are not part of
  this run: only one tournament exists.
- No pilot run with metric output was made before freezing. Smoke runs check
  schedule invariants and timing only.
