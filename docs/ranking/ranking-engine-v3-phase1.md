# Ranking Engine v3 — Phase 1: audit, design, and backtesting

Status: **analysis only.** No production data, ranking configuration, published
ranking, or Championship pairing was read for writing or changed. The data
source was an Official reconciliation snapshot downloaded by the owner (SHA-256
`978e5347…1243`, generated 2026-11-22 21:58 UTC). Reproduce everything with
`analysis/ranking-v3/` (see its README). Judges are anonymized as J01–J14.

---

## 0. Summary

1. **v2 is reproduced bit-for-bit.** Rank, S, OAP, Official W, Raw W and PD
   match for all 10 teams, computed from the 40 submitted Ballots with the
   production function.
2. **v2 does not rank by wins alone, but wins are lexicographically dominant.**
   `|20·OAP| < 20 < 50`, so OAP can never overturn even half a Ballot win. It
   only orders teams with equal Official W.
3. **Raw total points are not usable as a ranking input.**
   - Judge leniency varies about twice as much as team strength: SD 12.0 vs
     5.1 points per side per Ballot.
   - One trial was scored 79 combined by one judge and 158 by the other.
   - Predicting held-out rounds, raw points got 27.5 of 40 Ballots right;
     every win- or margin-based formula got 35.5.
4. **Within-Ballot margins add almost nothing beyond wins** on NUMT (correlation
   0.985 with win rate) or in simulation.
5. **The only component that carries independent information is judge-adjusted
   points.** It helps in simulation (ρ 0.822 → 0.837–0.857), but only when it is
   allowed to overturn about one Ballot win. On real data it has the weaknesses
   one would predict:
   - judges score 1–4 Ballots, and 2 judges scored only one;
   - judge scales differ multiplicatively;
   - a team that draws new, permissive judges climbs 1–3 places under B, C
     and E, and 0 under v2, A and D.
6. **The proposed exploratory weights don't mean what they say.** The
   components have very different spreads across teams, so 65/25/10 is
   effectively 83/10/7, and 50/30/20 is effectively 71/13/16.
7. **Every candidate agrees on the top six:** 1, 10, 5, 3, 6, 9. Top 2 = {1, 10}
   and top 4 = {1, 10, 5, 3} under all of them. Only the three 1-win teams
   (2, 4, 8) reorder. Weighted formulas put Team 6 above Team 3 (a 1-win gap)
   only once the wins weight falls to 0.50–0.60.
8. **Recommendation.** The data does **not** justify a new set of weights. Keep
   `opponent_adjusted_v2` for NUMT 2026 Fall.
   - The only change the evidence fully supports is a format-consistency fix:
     scale the margin constant per scored field, so 6v6 behaves like 4v4. It
     changes nothing for 4v4.
   - Whether scoring may overturn Ballot wins is a **policy decision**,
     quantified in §6.3. If wanted, collect judge-adjusted points as a
     preview-only metric across more tournaments before adopting it.

---

## 1. Audit of the existing engine

### 1.1 Where ranking lives

| Concern | Implementation |
|---|---|
| Formula versions | `legacy_v1`, `opponent_adjusted_v2` (`lib/standings/types.ts`; Prisma **enum** `RankingFormulaVersion`, default `opponent_adjusted_v2`) |
| Dispatch | `lib/standings.ts` → `calculateLegacyV1Standings` / `calculateOpponentAdjustedV2Standings` |
| Runtime policy | `lib/scoring/official-scoring-policy.ts`: both Official and Beta **refuse anything but `opponent_adjusted_v2`** (legacy_v1 cannot be served) |
| Inputs | `lib/authorization/protected-tournament-reads.ts`: Ballots with `submitted = true AND lifecycleStatus = SUBMITTED`; Championship pairings excluded (`lib/standings/service.ts`) |
| Persistence / caching | **None.** Standings are recomputed on every read from the counted Ballots |
| Shared ranks | `lib/standings/ranking.ts`: equal rank only when S, Official W, OAP and PD are all identical; Team Number orders display only |
| Displays and exports | Standings page, homepage, standings CSV (`rank, …, OAP, PD, S, opponents`), Ballot CSV, reconciliation snapshot (pinned to `opponent_adjusted_v2` in `snapshot-format.ts`) |
| Championship | Separate pairings and Ballots. **No automatic qualification or seeding:** an ADMIN picks both teams on the Championship page |

### 1.2 `opponent_adjusted_v2`, exactly

For team *i* with *B* counted preliminary Ballots *b*:

- **Raw W:** 1 per Ballot won, ½ per tied Ballot.
  - **Official W** = Raw W − (number of pairings with an All Loss flag).
  - If either side's All Loss flag is set, **both** teams in that courtroom
    lose one Official W. This is documented behavior; no flags are set in
    NUMT 2026 Fall.
- **Per-Ballot margin:** PD_b = own total − opponent total, and
  `m_b = PD_b / (|PD_b| + 20)`, which lies in (−1, 1).
- **Opponent strength:** `r(i, j)` = opponent j's Raw W ÷ its Ballot count,
  **excluding every head-to-head Ballot against i**. It is 0.5 when j has no
  other Ballots.
- **Opponent factor:** `o_b = (0.5 + r)/1.5` if PD_b ≥ 0, else
  `(1.5 − r)/1.5`. It lies in [⅓, 1]: a win counts more against a strong
  opponent, a loss counts less.
- **Opponent-adjusted performance:** `OAP = (1/B) Σ m_b·o_b`, in (−1, 1).
  It is computed with exact rational arithmetic, so equal results are
  bit-identical.
- **Score:** `S = 100·OfficialW + 20·OAP`.
- **Order:** S, then Official W, then OAP, then cumulative PD, then a shared
  rank (Team Number for display only).

### 1.3 Ballot states

| State | Effect on standings |
|---|---|
| Draft | Excluded |
| Submitted | Counted |
| Submitted with missing totals | The read fails with a data-integrity error; no silent zero |
| Reopened | Excluded until resubmitted, so a team temporarily has fewer counted Ballots |
| ADMIN-corrected | Counted with the corrected totals |
| Deleted | Gone |
| Tied Ballot | ½ W each, PD 0, so OAP contribution is 0 |

### 1.4 Audit findings

1. **The margin constant 20 is in raw points and is not scaled by format.**
   - 6v6 Ballots have 14 scored fields per side instead of 10, so margins are
     about 1.4× larger and saturate sooner.
   - This doesn't affect 4v4 rankings.
2. **There is no "provisional" signal.** While a Ballot is reopened or a round
   is partly entered, standings silently use fewer Ballots.
3. **Opponent strength uses Raw W, and excludes head-to-head Ballots.** This is
   good: a team's own result never inflates its opponent's strength.
4. **The schedule split NUMT 2026 Fall into two groups** (see §2). This limits
   what any opponent-strength measure can learn.

---

## 2. Dataset and reconciliation

| Check | Result |
|---|---|
| Source | Official mode, `trialtab.org`, format 4v4, `opponent_adjusted_v2` |
| Scope | 10 teams, 20 preliminary pairings (5 per round), 0 Championship pairings |
| Ballots | 40 counted Ballots, all `SUBMITTED`; 0 drafts, 0 reopened, 0 All Loss flags |
| Integrity | Every Ballot's totals equal the sum of its 20 field scores |
| Coverage | Every team has 8 Ballots (4 opponents × 2 judges) |
| Judges | 14 judges, 20 PRESIDING + 20 SCORING; each pairing has exactly two |
| Points and PD | Match the owner's reference table exactly |
| **Wins** | **Correction to the reference table:** Team 9 has **1.5** and Team 10 **7.5** Ballot wins (one tied Ballot, R3 9v10, 41–41). The table showed 1 and 7. |

The full per-Ballot dataset (round, pairing, P team, D team, anonymized judge,
position, totals, winner, PD) is in
`analysis/ranking-v3/output/numt-2026-fall-ballots-anonymized.csv` and
`output/analysis.md` §1.

**Schedule structure.** The opponent graph is bipartite. Every pairing matched a
team from {1, 3, 5, 6, 10} against one from {2, 4, 7, 8, 9}, and no two teams
in the same group ever met.
- Consequences:
  - Strength of schedule mostly encodes group membership: about 0.04–0.17 for
    group A and 0.83–0.96 for group B.
  - Order within a group can only be inferred through shared opponents.
- Any opponent-strength method has little to work with in this event.

---

## 3. Judge scoring-scale analysis

All figures are in points per side per Ballot. A Ballot side is 10 fields, so
the maximum is 100.

| Quantity | Value |
|---|---|
| SD of team effects (two-way model, unshrunk) | **5.1** |
| SD of judge leniency effects (unshrunk) | **12.0** (range −23.9 to +15.0) |
| Residual SD | 7.4 |
| Prosecution-side effect | +0.2 (negligible) |
| Same trial, two judges: median gap in combined totals | 15 points; largest ratio **2.0×** (79 vs 158) |
| Same trial, two judges: split decisions | 5 of 20 pairings |
| Implied single-judge noise | SD(PD) ≈ 5.2; SD(combined total) ≈ 19 |
| Ballots per judge | 1–4 (2 judges scored a single Ballot) |
| Correlation of judge level with judge spread | 0.18 (level and spread vary independently) |

Findings:
- **Totals are not comparable across judges.** Leniency is about 2× the
  team-to-team spread. One judge's four Ballots averaged 40 per side (4 per
  field); another's averaged 77.
- **Same-Ballot comparisons are far more reliable.** Additive leniency cancels
  exactly in wins and PD, which is why every win- or margin-based formula is
  invariant to "judge X +15 on every side" (§5.3).
- **Per-judge standard deviations or z-scores are not supportable.** Eight or
  fewer numbers per judge give a 95% interval of roughly 0.6× to 2× the
  estimate. Any judge correction must be shrunk. The analysis uses ridge
  shrinkage, λ = 4 observations.
- **Scale differences are not purely additive.** The strictest judge also
  compressed scores, so a single additive correction is still wrong for such
  judges.
- **Assignment confounding exists but is modest.** Teams' average drawn
  leniency ranged from −4.2 to +2.0 points per side. Team 3's low raw total is
  partly one round: the R2 3v2 trial was scored 26–30 and 34–30. After judge
  adjustment Team 3 is still below average (−4.0 per side). It wins
  consistently by small margins.
- **Judge-mean normalization introduces bias.** It treats a judge who happened
  to see strong teams as "lenient" and penalizes them. The two-way model avoids
  that by using the pairing structure, but only as far as the judge graph is
  connected and samples allow.

---

## 4. Candidate formulas

Units. Totals and PDs are divided by **F = scored fields per side** (10 in 4v4,
14 in 6v6), giving `pd_b = PD_b / F`. Win rate is `w = OfficialW / B`.

| Component | Definition | Range |
|---|---|---|
| **cW** (wins) | `2w − 1` | [−1, 1] |
| **M** (margin) | `(1/B) Σ pd_b / (|pd_b| + 2)`; equals v2's margin factor in 4v4 | (−1, 1) |
| **J** (judge-adjusted points) | `a_i / (|a_i| + 0.5)`, where `a_i` is team i's effect in the two-way model `own_b = μ + a_team + β_judge + γ_side + e`, with β ridge-shrunk (λ = 4) and effects centered | (−1, 1) |
| **θ** (opponent-adjusted margin) | Ridge least-squares fit of `m_b = θ_P − θ_D` over all Ballots (λ = 1, centered). One linear solve: no iteration, no circularity | — |
| **SoS** | v2's head-to-head-excluded opponent win rate (reported) | [0, 1] |

| Key | Formula | Can scoring overturn Ballot wins? |
|---|---|---|
| **V2** | `S = 100W + 20·OAP` (production) | No |
| **A** | `S = 100W + 20·M` | No |
| **B** | `C = 0.65·cW + 0.25·M + 0.10·J` (effective 83/10/7 on NUMT) | Yes, in principle up to about 4 Ballot wins |
| **C** | `C = 0.50·cW + 0.30·M + 0.20·J` (effective 71/13/16) | Yes |
| **D** | `S = 100W + 20·clamp(θ, −1, 1)` | No |
| **E** | `S = 100W + 20·(0.75·M + 0.25·J)` | No |

- **Tie-breaks:**
  - **A, B, C, E:** score, then W, then M, then PD.
  - **D:** score, then W, then θ, then PD.
  - Exact equality on all of them shares the rank.
- **Implementation:** `analysis/ranking-v3/metrics.ts`.

---

## 5. Backtest results

### 5.1 Side-by-side standings

| Team | W–L (ties) | Points | PD | SoS | OAP | M | J | θ | V2 | A | B | C | D | E | Raw pts rank |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 8–0 | 523 | +79 | 0.146 | 0.1364 | 0.319 | 0.514 | 0.191 | 1 | 1 | 1 | 1 | 1 | 1 | 3 |
| 10 | 7.5–0 (1) | 596 | +81 | 0.167 | 0.1396 | 0.314 | 0.652 | 0.193 | 2 | 2 | 2 | 2 | 2 | 2 | 1 |
| 5 | 7–1 | 570 | +46 | 0.104 | 0.0814 | 0.206 | 0.535 | 0.089 | 3 | 3 | 3 | 3 | 3 | 3 | 2 |
| 3 | 7–1 | 454 | +37 | 0.104 | 0.0497 | 0.149 | −0.442 | 0.046 | 4 | 4 | 4 | 4 | 4 | 4 | 8 |
| 6 | 6–2 | 498 | +33 | 0.042 | 0.0446 | 0.145 | 0.136 | 0.016 | 5 | 5 | 5 | 5 | 5 | 5 | 5 |
| 9 | 1.5–6 (1) | 494 | −34 | 0.958 | −0.0531 | −0.159 | −0.250 | −0.026 | 6 | 6 | 6 | 6 | 6 | 6 | 6 |
| 2 | 1–7 | 433 | −50 | 0.854 | −0.0836 | −0.212 | −0.612 | −0.113 | 7 | 7 | 9 | 9 | 8 | 9 | 10 |
| 8 | 1–7 | 448 | −61 | 0.896 | −0.0853 | −0.233 | −0.399 | −0.108 | 8 | 8 | 7 | 8 | 7 | 7 | 9 |
| 4 | 1–7 | 499 | −73 | 0.896 | −0.1078 | −0.283 | −0.297 | −0.143 | 9 | 9 | 8 | 7 | 9 | 8 | 4 |
| 7 | 0–8 | 491 | −58 | 0.833 | −0.1066 | −0.246 | −0.310 | −0.143 | 10 | 10 | 10 | 10 | 10 | 10 | 7 |

- **No exact ties** under any candidate.
- **Teams 5 and 3** (7 W each) are separated by the score term in every
  candidate.
- **Teams 2, 4 and 8** (1 W each) are separated only by the scoring term. That
  is where candidates disagree.
- **Agreement with v2 (Kendall τ):** A 1.000, D 0.956, B 0.911, E 0.911,
  C 0.867. Raw points 0.422 with 10 W inversions; raw PD 0.867.
- **Top 2 is {1, 10} and top 4 is {1, 10, 5, 3} under every candidate**, so
  Championship qualification would be the same.

Full tables with composite scores, rank changes and tie notes are in
`output/analysis.md` §3.

### 5.2 Where points and wins disagree

| Team | Official W (rank) | Raw points (rank) | Judge-adjusted points per side (rank) |
|---|---|---|---|
| 3 | 7 (3=) | 454 (8) | −4.0 (9) |
| 4 | 1 (7=) | 499 (4) | −2.1 (6) |
| 7 | 0 (10) | 491 (7) | −2.3 (7) |

- **Team 4's high raw points** come partly from lenient judges (+1.0 per side
  drawn). After adjustment it is mid-table.
- **Team 3's low points survive adjustment.** It wins narrowly and
  consistently.
- **Teams 3 and 6 are not ordered by any tuning.** No candidate ranks Team 6
  above Team 3 unless scoring is allowed to overturn a full Ballot win (§5.3,
  weight sweep).

### 5.3 Sensitivity and robustness

| Test | Result |
|---|---|
| **Weight sweep** (wW 1.0 → 0.4, M:J ratios 1:0, 3:1, 1:1, 1:3) | With no J, the order is identical to v2 at every weight. Any J > 0 reorders only Teams 2, 4 and 8. A team is first ranked above one with more W at wW = 0.50 (M:J = 1:1) or wW = 0.60 (1:3): Team 6 passes Team 3. At wW = 0.40 (1:3), Team 10 passes Team 1. |
| **Leave one round out** | Largest rank change: V2 3, A 3, B 3, C 3, D 3, E 3. Dropping R2 gives the lowest agreement for v2 and A (τ 0.689); the others are disturbed most by R1 or R3. |
| **Out-of-sample prediction** (score from 3 rounds predicts each Ballot of the 4th) | V2, A, B, C, D, E, wins, PD: **35.5 / 40**. Raw points: **27.5 / 40**. |
| **Drop one judge** (worst case) | V2, A, B, D, E: 3; C: 4; raw points: 7 |
| **One judge +15 on every side** | V2, A, D: **0** (exactly invariant); B, C, E: 1; raw points: 3 |
| **One judge's scores × 1.5** | A: 0; others: 1; raw points: 4 |
| **Normalization method** (bounded / relative / judge-spread / raw margin × fixed-effects / judge-mean / raw points, λ ∈ {1, 4, 16}; margin and points constants) | A never changes. B and E change only among Teams 2, 4 and 8; D reorders 2, 4 and 8 when κ changes. C is the most fragile: with raw points it puts Team 10 above Team 1, and with a tighter points constant (κ = 0.25) it puts Team 6 above Team 3. |
| **Monotonicity** (119 perturbations each: +1 point on one side of one Ballot, or a loss turned into a win) | 0 cases where a team's own score fell or its rank worsened, for every candidate |
| **Team draws permissive new judges** (both sides +10, winners unchanged) | V2, A, D: no team moves. B: Teams 2 and 4 up 1–2. C: up to +3 (Team 7). E: up to +2. Raw points: up to +5. |
| **Noise re-draw** (2000×, PD SD 5.2, total SD 9.5) | Complete order reproduced in 0.3–0.5% of re-draws under every candidate. Team 1 stays in the top 2 in 86–88% and Team 10 in 79–86%, for every candidate. Differences between candidates are much smaller than the noise. This re-draw adds noise on top of already noisy data, so it overstates uncertainty somewhat. |
| **Missing Ballot** (each of 40 dropped) | Every candidate stays defined (per-Ballot averages); largest rank change 3 |
| **Uniform ×1.4 or +10 on all scores** | V2, A, B, D, E: invariant. C: 1 change under ×1.4. |

### 5.4 Simulation study (not NUMT-specific)

Setup:
- Synthetic tournaments with known team strength, 4 rounds, 2 judges per
  pairing, about 3 Ballots per judge.
- Calibrated to the §3 estimates: team SD 5.1, judge leniency SD 8 or 12,
  judge scale SD 15%, single-judge PD noise 5.2, shared Ballot noise 6.4.
- Pairings: NUMT-like split, random, and power-paired.
- Sizes: 10, 16 and 24 teams; 400 tournaments per scenario.

Mean Spearman ρ with true strength across the six scenarios:

| V2 | A | B | C | D | E | Wins only | Raw points | Raw PD | W50/M50 | W50/J50 | 100W + 200·(M+J)/2 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0.822 | 0.816 | 0.830 | **0.850** | 0.826 | 0.823 | 0.791 | 0.705 | 0.836 | 0.818 | **0.857** | 0.837 |

Reading:
- **Margins on top of wins do nothing:** W50/M50 scores 0.818 against v2's
  0.822, and `100W + K·M` is flat for K from 20 to 200.
- **All the gain comes from J:** C, W50/J50, and the K = 200 dial, which
  overturns about one Ballot win.
- **But this test favors J by construction.** The simulation's judges are
  randomly assigned and score with exactly the additive structure J corrects.
  Real NUMT data showed compression, judges with a single Ballot, and the
  permissive-judge exploit.
- **"True strength" here means point-generating ability.** Formulas that
  respect judges' decisions (wins first) are necessarily scored lower by this
  metric. It cannot settle the policy question.
- **Small differences are noise:** treat gaps below about 0.01 ρ as
  negligible.

---

## 6. Recommendation and specification

### 6.1 Decision

- **Keep `opponent_adjusted_v2` for NUMT 2026 Fall.** Change nothing in
  published standings.
- **Do not adopt B or C as written.** Their weights are not what they appear
  to be. On real data their scoring terms mainly reorder 1-win teams, and they
  are sensitive to small judge samples and permissive judges.
- **Raw total points must not be a ranking input** under any version.

### 6.2 `opponent_adjusted_v3`: the change the evidence supports

This is mathematically identical to v2 for every 4v4 tournament
(`pd/(|pd|+2)` with `pd = PD/10` equals `PD/(|PD|+20)`). It is a consistency fix for 6v6 plus auditability additions.

**Formula**
- `S = 100·W + 20·OAP3`.
- `OAP3 = (1/B) Σ_b (pd_b / (|pd_b| + 2)) · o_b`, where `pd_b = PD_b / F`
  and F = 10 (4v4) or 14 (6v6). `o_b` is exactly as in v2.

**Variables**
- W: Official W (Raw W minus All Loss, unchanged).
- B: counted Ballots.
- Score range: the scoring term is in (−20, 20). It cannot overturn ½ W.

**Tie-break order**
S, then W, then OAP3, then cumulative raw PD, then a shared rank. Team Number is
display only.

**Ballots and edge cases**
- **Points, margins and penalties:** only within-Ballot PD enters. Raw totals
  are displayed, never ranked. All Loss is unchanged and documented.
- **Corrected or invalidated Ballots:** handled as in v2. Corrections count
  with their corrected totals; reopened Ballots are excluded until
  resubmitted; deleted Ballots disappear.
- **Small samples:** if a team has 0 counted Ballots, OAP3 = 0. If an opponent
  has no other Ballots, r = 0.5 (as in v2).
- **Incomplete tournaments:** standings are flagged **provisional** whenever any
  preliminary pairing in a round with entries has fewer counted Ballots than
  assigned judges, or any Ballot is reopened. Values are still computed from
  counted Ballots only.

**Computation and versioning**
- **Live or stored:** computed live, as today. No stored rankings.
  Exports and snapshots record the version string.
- **Version selection:** per tournament through `Tournament.rankingFormulaVersion`.
  Existing tournaments stay on v2.
- **Reproducibility:** exact rational arithmetic as in v2, plus a golden test
  on the anonymized NUMT dataset.
- **Championship:** unchanged. Teams are still chosen by an ADMIN; standings
  are informational for that choice.

**Informational column (not ranked)**
Judge-adjusted points J (λ = 4) is shown to ADMINs in preview with each team's
judge sample sizes. This builds the out-of-sample evidence needed in §6.3.

### 6.3 Policy option for the owner: let scoring performance overturn Ballot wins

If the owner decides that strong scoring should be able to outrank a team with
more Ballot wins, the cleanest single-parameter form is:

`S = 100·W + K·(M + J)/2`

K sets the maximum overturn, in Ballot wins, at roughly `K·0.5 / 100` for
realistic spreads. K = 20 is v2-like; K ≈ 200 overturns up to about one win.

| K | Simulated ρ | NUMT effect | Risk |
|---|---|---|---|
| 20–100 | 0.822–0.825 | Reorders Teams 2, 4 and 8 only | Low |
| 200 | 0.837 | Can move a team past one with 1 more W | Permissive-judge exploit, judges with a single Ballot, multiplicative scales |

**Not recommended yet.** Adopting it responsibly needs:
- at least 2 more tournaments of preview data showing better out-of-sample
  prediction than v2;
- a minimum judge sample, or full shrinkage, for judges with fewer than 3
  Ballots;
- a written rule that this is intended to happen.

Without those, the uncertainty is larger than the improvement.

---

## 7. Risks and limitations

1. **Small data.** One tournament, 10 teams, 40 Ballots and 14 judges. Rank
   differences between candidates are smaller than the noise (§5.3 re-draw).
2. **Bipartite schedule.** Group membership drives every opponent-strength
   metric, so NUMT cannot validate opponent-adjustment methods.
3. **The simulation reflects its assumptions.** It favors judge-adjusted points
   because its judges are additive and randomly assigned.
4. **Judge scale is multiplicative for some judges.** No simple per-judge
   correction is reliable with 1–4 Ballots each.
5. **The reference table was wrong on two teams.** Ties: Team 9 has 1.5 W and
   Team 10 has 7.5 W.
6. **The policy question (decisions vs points) is not statistical.** The owner
   must decide it explicitly.

---

## 8. Phase 2 implementation proposal

This is not started, and needs explicit owner approval of §6.

1. **Schema (needs migration approval).**
   - `RankingFormulaVersion` is a Prisma or PostgreSQL **enum**. Adding
     `opponent_adjusted_v3` needs a migration (`ALTER TYPE … ADD VALUE`) on
     SQLite, Official and Persistent Beta.
   - Do it in the registry style of 0004, with no default change.
2. **Engine.**
   - Add `lib/standings/opponent-adjusted-v3.ts` as a copy of v2 with per-field
     scaling, plus metadata and dispatch.
   - Do not touch v2's code path. Its golden test must keep passing
     bit-for-bit.
3. **Policy gate.** Extend `assertOfficialScoringPolicy` to allow v3 only for
   tournaments explicitly set to it. Every existing tournament stays on v2.
4. **Admin preview.** A read-only side-by-side v2 / v3 table, with the
   provisional flag and the informational J column. Publishing or switching a
   tournament's version needs a separate confirmed ADMIN action, and is blocked
   once Championship pairings exist.
5. **Exports and snapshots.**
   - The standings CSV already carries the version.
   - The reconciliation snapshot schema must accept v3: bump the version, and
     keep parsing v2.
6. **Tests.**
   - Golden: the anonymized NUMT dataset gives exact v2 and v3 rows.
   - Properties: monotonicity, invariance to additive judge shifts, format
     scaling (6v6), ties, missing or reopened Ballots, All Loss.
   - Regression: the existing standings, reconciliation and E2E suites.
7. **Scope guard.** No change to Ballot entry, lifecycle, awards or Championship
   logic.

**READY FOR OWNER FORMULA REVIEW — NO PRODUCTION CHANGES**
