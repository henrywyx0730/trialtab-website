# Ranking Engine v3 — Phase 1B: advanced formula research

Status: **research only.** There are no production, database, migration,
deployment or standings changes. The work extends the Phase 1 worktree
(`analysis/ranking-v3`, base `d361027`) and uses the same verified Official
snapshot (SHA-256 `978e5347…1243`).
- Generated outputs that contain NUMT data stay in
  `analysis/ranking-v3/output/`, which is ignored by Git by default.
- How to reproduce: `analysis/ranking-v3/README.md`.

Phase 1 findings are preserved and referenced as **[P1 §n]**
(`docs/ranking/ranking-engine-v3-phase1.md`).

**Errata (2026-11-22):** later owner decisions supersede parts of this report.
The original text is kept as written; read §14 before relying on §0, §4, §8, §9, §10
or §11.

---

## 0. Answers in brief

| # | Question | Answer |
|---|---|---|
| 1 | What useful ranking information exists beyond v2? | **Two small, real sources:**<br>(a) a better use of the opponent graph for within-win-group ordering (ridge-Massey margin rating: **+0.004 ρ**, better in 17 of 18 simulation families, worse in none);<br>(b) judge-calibrated scoring level, which helps only when allowed to cross win groups (**+0.014 ρ** at K = 100), and carries new manipulation and assignment risks.<br>Margins add nothing beyond what v2 already extracts. |
| 2 | Can judge differences be estimated reliably from sparse NUMT data? | **The judges' offsets: partly.** Leniency is large (true SD ≈ 11 points per side), and out-of-sample the estimates explain about 34% of the gap between two judges in a held-out trial.<br>**The team scoring levels left after removing judges: no.** Split-half reliability is 0.08–0.30, and the values are method-dependent. |
| 3 | Which enhancement improves accuracy across multiple simulation families? | **Massey within win groups:** small but uniform.<br>**Option C at K = 100:** larger, but not under adverse judge assignment.<br>The within-win-group calibrated-points options (Option B) are mixed: small gains in benign families, significant losses in others. |
| 4 | What is the smallest meaningful improvement beyond v2? | Practical-significance bar (§9): **+0.01 ρ and +1 percentage point top-4 accuracy, with no simulation family significantly worse and no new manipulation channel. No candidate clears it.** |
| 5 | What should stay a diagnostic rather than a ranking input? | Judge-calibrated scoring level, judge offsets with their reliability, the Massey rating, schedule connectivity, strength of schedule, and a provisional-standings flag. |
| 6 | v3 now, or wait for data? | **Wait.** Keep `opponent_adjusted_v2` for ranking. Phase 2 should ship diagnostics only, plus the 6v6 compatibility version if a 6v6 tournament is planned, and re-evaluate after at least 3 more tournaments against pre-registered criteria. |
| 7 | Which decisions need an owner-defined ranking policy? | Whether scoring may ever overturn Ballot wins, and by how much. Whether judges' absolute scores (not only decisions and margins) should count. 6v6 semantics. Schedule design. Who sees diagnostics. Provisional display. All Loss semantics. See §11. |

**Corrections to the Phase 1 framing:**
- The NUMT 2026 Fall opponent graph is **connected and bipartite**, not
  disconnected. Its algebraic connectivity (3.0) is *higher* than a typical
  random schedule (about 1.8). The limitation is that same-group teams never
  meet directly (§4).
- Phase 1's best simulation result (weighted wins + judge points) came from
  allowing scoring to overturn wins. When scoring is confined to equal-win
  groups, almost all of that gain disappears (§5).

---

## 1. The v2 foundation (baseline, preserved)

The exact v2 definition is in [P1 §1.2]. Phase 1B adds `analysis/ranking-v3/v2param.ts`:
- It is an exact-rational port of v2 with the margin constant `c` as a
  parameter.
- With `c = 20` it is **bit-identical to production**. This is verified on
  NUMT and on 300 random tournaments with ties and All Loss flags
  (`research.test.ts`).

What each v2 property becomes in every option below:

| v2 property | Kept? |
|---|---|
| Official W, fractional (½) ties, All Loss subtracts one W from both teams | Kept unchanged (All Loss semantics flagged as a policy decision, §11) |
| Opponent-adjusted performance: margin × opponent factor | Kept as the within-win-group signal in Options A and C. In Option B it is *supplemented*, not replaced. |
| Nonlinear margin compression `PD/(|PD|+c)` | Kept. Option A only rescales `c` with the field count (§6). |
| Head-to-head exclusion in opponent rate | Kept |
| Per-Ballot averaging | Kept. Every new signal is a per-Ballot mean or a per-team estimate. |
| Deterministic ranking: S, W, OAP, PD, then a shared rank | Kept. New tie-break levels are appended, never inserted above W. |
| Exact arithmetic | Kept for v2 and Option A. Model-based signals (judge calibration, Massey) need floating-point linear algebra, which is deterministic but not exact. |

**Correction vs policy.**
- **Mathematical corrections** (no change in what a tournament values): the
  6v6 constant (§6) and the provisional flag.
- **Policy changes** (change what is rewarded):
  - any use of absolute judge scoring levels;
  - any cross-win-group influence of scoring;
  - replacing the opponent adjustment.

---

## 2. Conditional scoring enhancements: four ways to use judge-calibrated points (J)

Let `a_i` be team i's calibrated scoring level in points per field, net of
judge leniency (§3). Then `J_i = a_i / (|a_i| + 0.5)`, which lies in (−1, 1).

| Approach | Formula | Information beyond v2 | NUMT 2026 Fall | Simulation (mean of 18 families) |
|---|---|---|---|---|
| **A. Tie-breaker** | Order S, W, OAP, **J**, PD | Used only when S, W and OAP are all exactly equal | **No change.** Exact S ties never occurred. | Δρ **0.000** in every family. It almost never acts. |
| **B. Bounded adjustment within equal-win groups** | `S = 100W + 20·((1−φ)·OAP + φ·J)`, φ = 0.25 or 0.5 | Absolute scoring level, judge-corrected. It cannot overturn ½ W. | Reorders only the 1-win group: v2 2 > 8 > 4 becomes **4 > 8 > 2** | φ 0.25: Δρ **+0.001** (11 families better, 2 worse). φ 0.5: −0.001 (6 / 3). |
| **C. Opponent-adjusted calibrated quality (OAQ)** | `S = 100W + 20·OAQ`, with per-Ballot `q_b = ½·m_b + ½·c_b/(|c_b|+0.5)`, `c_b = own_b − μ − β_judge`, weighted by v2's opponent factor | Same as B, but per Ballot and opponent-weighted, inside the v2 architecture | Same reordering (4 > 8 > 2); with robust calibration 4 > 2 > 8 | Δρ **+0.001** (9 / 2) |
| **D. Diagnostic only** | v2 ranking; J reported beside it | None in ranking. It informs ADMINs. | No change | Identical to v2 |

**Unexpected rank reversals.**
- **Pareto violations:** there are zero for every approach on NUMT. No team is
  ranked below one it matches or beats on W, OAP and J at once.
- **Monotonicity:** zero violations for every approach using the
  cross-classified estimator. The check is one random +1-point perturbation per
  simulated tournament: 7,200 checks per approach. It complements the
  exhaustive NUMT check (119 per candidate) [P1 §5.3] and the random-tournament
  property test.
  - The **location-scale** estimator produced one monotonicity violation in
    400 tournaments with adverse judge assignment.
  - Non-linear judge models can therefore break the "more points never hurts"
    property. That disqualifies them as ranking inputs.
- **Within-group reversal:**
  - On NUMT, every J variant reverses v2's order of the three 1-win teams.
  - J's split-half reliability within schedule groups is about 0 (§3.4).
  - That reversal is therefore driven by noise, not by evidence.

**Conclusion.**
- Approach A is harmless and inert.
- B and C add little: about +0.001 ρ. They increase sensitivity to judge
  assignment by about 30%, and they open a new manipulation channel: a team
  that draws permissive judges gains about 0.55 places, versus 0 under v2.
- **D is the only approach the evidence supports today.**

---

## 3. Advanced judge calibration

### 3.1 Estimators

Implemented in `calibration.ts`. Parameter counts are for NUMT.

| Estimator | Idea | Params | Known bias |
|---|---|---|---|
| none | team mean | 10 | Absorbs every judge's leniency |
| centering, no pooling | own − judge mean | 24 | A judge who saw strong teams looks lenient (assignment bias); 1-Ballot judges are fully trusted |
| centering, partial pooling (λ = 4) | judge mean shrunk toward the grand mean | 24 | Same as above, softened |
| cross-classified (λ = 1, 4, 16) | own = μ + a_team + β_judge + γ_side, ridge on β | 25 | Assumes additive leniency |
| robust (Huber IRLS) | same, outlying residuals down-weighted | 25 | Can discount genuine extreme performances |
| reliability-weighted | same, each judge weighted by inverse residual variance (pooled) | 25 | Rewards consistent but biased judges |
| location-scale | own = μ + β_j + s_j·a_team, log s shrunk | 38 | Weakly identified; **non-monotone in tests** |
| within-pairing cross-judge | β from same-trial differences only: `own(j₁,t) − own(j₂,t) = β_j₁ − β_j₂` | 24 | Immune to assignment confounding, but uses about ¼ of the information |
| within-Ballot share | own / (own + other) − ½ | 0 | Scale-free, but only relative (margin-like) information |

### 3.2 Identifiability on NUMT 2026 Fall

- **Connectivity:** the co-judging graph (judges linked when they scored the
  same trial) is a single component of 14 judges, and so is the judge–team
  graph. So all judge offsets are identifiable *in principle*.
- **Judge offsets are large and fairly precise:**
  - true SD of leniency τ ≈ **11.4** points per side, after removing
    estimation noise;
  - unpooled standard errors are 2.6–3.7 for judges with 2–4 Ballots and 5.2
    for 1-Ballot judges;
  - reliability τ²/(τ² + SE²) is 0.90–0.95, or 0.83 for 1-Ballot judges.
- **Team levels after judge removal are not:**
  - true SD of team level ≈ **4.4** points per side, against a team SE of
    about 2.6;
  - overall reliability ≈ 0.74, mostly between the two schedule groups.
- **Out-of-sample (leave one pairing out):** predicting how far apart the two
  judges of a held-out trial will be.

  | Estimator | Share of variance explained |
  |---|---|
  | centering, partial pooling | **36%** |
  | cross-classified (λ = 4) | 34% |
  | location-scale | 32% |
  | cross-classified (λ = 1) | 29% |
  | cross-classified (λ = 16) | 23% |
  | centering, no pooling | 16% |
  | within-pairing cross-judge | **7%** |

  The confounding-immune estimator is the least predictive, because each judge
  appears in only 1–4 trials.
- **Method sensitivity:** across reasonable estimators, team levels move by
  amounts comparable to the gaps J would be asked to resolve. For example,
  Team 3 ranges from −1.0 to −7.3 and Team 4 from −2.8 to +0.9 points per side.
- **Assignment confounding:** the correlation between a team's Official W and
  the mean offset of the judges it drew is ≈ 0 under every estimator
  (−0.01 to −0.04). NUMT judge assignment was not related to team strength.

### 3.3 Variance structure that limits identifiability

| Limitation | Effect |
|---|---|
| Few Ballots per judge (1–4) | Judge offsets carry SE 2.6–5.2. Shrinkage is required, and it biases toward attributing leniency to the teams a judge saw. |
| Judges assigned to different teams | Separable only through shared teams and co-judged trials. The cross-classified model handles this; centering does not. |
| Different score variances and compression among judges (one judge averaged about 4 per field with compressed spread) | Additive models mis-correct such judges. Scale models are weakly identified and can be non-monotone. |
| Strictness correlated with team strength | Absent in NUMT, but simulated (§5): lenient judges on bottom pairings costs every J option 0.010–0.019 ρ. |
| Bipartite schedule | Within-group comparisons rest on 3 shared opponents per pair, so within-group calibrated levels are not reproducible (§3.4). |

### 3.4 Split-half reliability (the decisive test)

Each signal was computed from two disjoint halves of the rounds (4 Ballots per
team per half; 3 splits), and the halves were correlated across teams:

| Signal | All teams | Within schedule group |
|---|---|---|
| Official W rate | 0.875 | −0.28 |
| mean margin | 0.878 | 0.11 |
| v2 OAP | 0.757 | 0.01 |
| J (any calibration) | **0.08–0.30** | −0.11 to 0.09 |
| within-Ballot share | 0.828 | −0.07 |

Reading:
- Calibrated scoring level is the **least reproducible** team signal in NUMT.
- *Within* groups, nothing is reproducible from 4 Ballots per half. That
  includes v2's own OAP: NUMT simply cannot order teams inside a schedule group
  with confidence.
- This argues against any new within-group ranking input. The current one
  cannot be validated on this data either; it can only be kept as the
  established rule.

**Conclusion.** Judge leniency is real and partly estimable. The team-level
residual signal is not reliable at NUMT's scale. A complex estimator does not
help:
- Location-scale (38 parameters) is no better out-of-sample than simple pooled
  centering, and it breaks monotonicity.
- The confounding-immune paired estimator is the noisiest.

---

## 4. Opponent strength and schedule connectivity

- **Graph structure:**
  - The opponent graph is connected and bipartite: {1, 3, 5, 6, 10} vs
    {2, 4, 7, 8, 9}.
  - Its Fiedler value is **3.0**. Random 4-round schedules of 10 teams average
    1.83, with a 5th–95th percentile of 1.22–2.34.
  - The groups are thoroughly mixed *with each other*. Each same-group pair
    shares exactly 3 opponents and never meets directly.
- **Strength of schedule is a group label.** Correlation with group
  membership is **−0.994**, and with Official W **−0.959**.
- **v2's opponent factor is essentially a group-level rescaling.** OAP minus
  the plain mean margin is −0.10 to −0.18 for group A and +0.11 to +0.18 for
  group B. Within equal-W groups, OAP and the plain margin give the **same
  order** (5 > 3; 2 > 8 > 4). So head-to-head exclusion and the opponent
  factor are *safe*: they did not distort NUMT.
- **A graph rating changes within-group order.**
  - Ridge-Massey on bounded margins orders the 1-win group 8 > 2 > 4.
  - On NUMT it is slightly less stable than OAP: leave-one-round-out r = 0.960
    vs 0.978.
  - In simulation it is consistently but slightly more accurate: +0.004 ρ
    overall, including the bipartite split (+0.005) and disconnected pools
    (+0.002).
  - It never worsened robustness: assignment sensitivity, anomalous Ballots
    and inflation resistance all matched v2.
- **Which problems belong to scheduling, not the Ranking Engine.** In
  simulation, v2's accuracy is ρ 0.787 under a bipartite split vs 0.837 under
  power pairing, at 16 teams. Schedule design is worth about **0.05 ρ**, more
  than any formula change studied, and **no ranking formula can recover
  within-group comparisons that the schedule never made**. Recommendations:
  - power-pair after Round 1;
  - avoid fixed two-pool or two-group splits;
  - report the opponent-graph Fiedler value and the share of same-bracket
    meetings as pairing diagnostics.
- **Disconnected pools** (teams in different pools never meet): every formula,
  v2 included, can compare pools only through W. A graph model with ridge
  centers each pool at 0, which is arbitrary. This must be prevented by
  scheduling, or flagged by a connectivity check. It must not be "solved" by
  a model.

---

## 5. Expanded simulation and stress testing

**Design** (`simulate1b.mts`; configuration written to
`output/simulation1b-config.json`):
- 18 scenarios, 400 tournaments each, 4 rounds, 2 judges per pairing, fixed
  seeds.
- Base: 16 teams, power pairing, additive judge leniency SD 8, scale SD 10%,
  random assignment, 4v4.
- One factor changed at a time:
  1. weak judges;
  2. strong additive judges;
  3. multiplicative judges;
  4. judge-specific compression;
  5. judge × team bias;
  6. lenient judges on top or bottom pairings;
  7. random pairing, bipartite split, disconnected pools;
  8. 10 and 24 teams;
  9. small (about 4 Ballots per judge) and large (about 1.3) panels;
  10. 6v6, with and without strong judges;
  11. plus a NUMT-like scenario.
- Families include ones that **violate the cross-classified model** (3, 4, 5,
  6), so judge-model candidates are not tested only under favorable
  assumptions.

**Metrics** (with 95% intervals; paired differences against v2 on the same
tournaments):
- Spearman ρ with true strength;
- top-4 accuracy (exactly 4 teams);
- mean rank displacement;
- rank shift when one round's judges are re-drawn;
- rank shift from one anomalous Ballot;
- a weak team's gain from a biased judge (+1.5 per field);
- its gain from drawing permissive judges;
- monotonicity violations.

**Averages over the 18 scenarios:**

| Architecture | ρ | Top-4 | Displacement | Judge re-assignment | Anomalous Ballot | Biased-judge gain | Permissive-judge gain | Better / worse scenarios (paired Δρ) |
|---|---|---|---|---|---|---|---|---|
| **v2** | 0.819 | 72.1% | 1.99 | 0.24 | 0.34 | 2.05 | **0.00** | — |
| A: v2 with c = 2F | 0.819 | 72.1% | 1.99 | 0.25 | 0.34 | 2.05 | 0.00 | 0 / 0 |
| J-A tie-breaker | 0.819 | 72.1% | 1.99 | 0.24 | 0.34 | 2.05 | 0.00 | 0 / 0 |
| J-B φ 0.25 | 0.820 | 72.2% | 1.98 | 0.31 | 0.33 | 2.03 | 0.55 | 11 / 2 |
| J-B φ 0.5 | 0.818 | 71.9% | 1.99 | 0.32 | 0.33 | 2.03 | 0.61 | 6 / 3 |
| J-C OAQ | 0.820 | 72.1% | 1.98 | 0.31 | 0.30 | 1.97 | 0.55 | 9 / 2 |
| C K25 | 0.818 | 71.9% | 1.99 | 0.32 | 0.33 | 2.03 | 0.62 | 4 / 4 |
| C K50 | 0.820 | 72.0% | 1.98 | 0.33 | 0.33 | 2.03 | 0.76 | 8 / 2 |
| **C K100** | **0.833** | 72.8% | 1.91 | 0.39 | 0.36 | 2.06 | **1.28** | 17 / 1 |
| C K50, robust | 0.820 | 72.0% | 1.99 | 0.34 | 0.28 | 1.97 | 0.78 | 6 / 3 |
| C K50, location-scale | 0.821 | 72.2% | 1.98 | 0.36 | 0.35 | 2.00 | 0.80 | 10 / 1 (1 monotonicity violation) |
| C soft wins (margin only) | 0.813 | 71.5% | 2.02 | 0.25 | 0.35 | 2.16 | 0.00 | 0 / 18 |
| **Massey (within-W graph rating)** | **0.823** | 72.5% | 1.96 | 0.24 | 0.35 | 1.96 | **0.00** | **17 / 0** |
| Wins only | 0.777 | 68.7% | 2.25 | 0.24 | 0.26 | 2.06 | 0.00 | 0 / 18 |
| Raw points | 0.712 | 64.9% | 2.49 | 1.21 | 0.40 | 1.70 | 6.41 | 3 / 14 |

**Key families** (paired Δρ vs v2):
- **Lenient judges on bottom pairings.** Every J option is significantly worse
  (−0.009 to −0.019), C K100 included (−0.012). Massey is better (+0.004).
  Raw points collapse (ρ ≈ 0).
- **Judge × team interaction bias.** J options gain +0.007 to +0.026. Here
  absolute scores carry extra signal because the bias averages out.
- **6v6 with strong judges.** J-B and C K25/K50 are significantly worse
  (−0.003 to −0.007). C K100 is +0.009, Massey +0.005.
- **NUMT-like.** Everything is within ±0.006 of v2 except C K100 (+0.015).
  Massey is +0.006.

**Formula complexity vs benefit.**
- v2 and Option A estimate nothing.
- Massey solves a small linear system.
- J options fit 25–38 parameters per tournament, with a tuning constant λ.
- The only J option with a material accuracy gain (C K100) roughly doubles
  manipulation exposure and is a policy change: scoring overturning wins.

**Bias check.** The simulation's "truth" is the ability that generates
points. That favors any use of points, so the K100 result is an *upper bound*
for J-based methods. Massey's gain does not depend on that: it uses only
within-Ballot margins.

---

## 6. The 6v6 compatibility correction (separate issue)

- **What v2 does.** v2 compresses margins with
  `m = PD/(|PD| + 20)` in every format. With F scored fields per side
  (10 in 4v4, 14 in 6v6), and per-field margin `pd = PD/F`, this is
  `m = pd/(|pd| + 20/F)`. The constant is 2.0 per field in 4v4 but **1.43 in
  6v6**, so the same per-field superiority is compressed less in 6v6.
- **The correction.** Use `c = 2F`: 20 in 4v4, 28 in 6v6. Diminishing returns
  then begin at the same per-field margin in both formats.
- **Is it justified?**
  - Mathematically, yes, for format consistency, assuming systematic margins
    scale with the number of scored fields.
  - Empirically: there is no 6v6 data. In simulation the effect on accuracy is
    **0.000 ρ** in both 6v6 scenarios.
  - The constant shapes the curve but almost never changes order within a
    tournament. It is a semantics and compatibility fix, **not an accuracy
    improvement**.
- **Historical safety.**
  - For 4v4, `c = 2F = 20` is the *identical* computation. This is proved
    algebraically and verified bit-for-bit on random tournaments.
  - It would change results only for 6v6 tournaments. To keep history
    reproducible it must ship as a **new formula version**, never as a silent
    change to `opponent_adjusted_v2`.
- **Not sufficient for v3.** This is an independent compatibility item. It
  should be scheduled only if a 6v6 tournament is planned.

---

## 7. Architectural options (formal specifications)

Shared definitions follow [P1 §1.2]:
- W: Official W; B: counted Ballots; `PD_b`; F: fields per side;
- `r(i, j)`: head-to-head-excluded opponent Raw W rate;
- `o_b`: v2 opponent factor.

### Option A — Conservative v2 evolution (`opponent_adjusted_v2_1`, name for illustration)

**Definition**
- `S = 100·W + 20·OAP_c`, where
  `OAP_c = (1/B) Σ_b [PD_b/(|PD_b| + 2F)]·o_b`.
- Order: S, W, OAP_c, PD, then a shared rank.

**Additions that do not affect ranking**
- A provisional flag when any preliminary pairing has fewer counted Ballots
  than assigned judges, or any Ballot is reopened.
- Diagnostics (Option D of §2): calibrated points J with judge reliability,
  judge offsets, Massey rating, strength of schedule, schedule Fiedler value.

**Invariants**
- Every v2 invariant holds.
- Bit-identical to v2 for 4v4.
- W lexicographic (|20·OAP| < 20 < 50).
- Monotone in own points and wins.
- Exact rational arithmetic.

**Assessment**

| | |
|---|---|
| Advantages | Format-consistent margins. No new estimation. Diagnostics build evidence for later decisions. |
| Failure modes | Same as v2: within-group order rests on margins against shared opponents. |
| Assumptions | Systematic margins scale with the number of scored fields. |
| Backward compatibility | Complete for 4v4. 6v6 tournaments must opt in to the new version. |
| Format behavior | 4v4 unchanged; 6v6 compression constant 28. |
| Backtest | NUMT identical to v2. Simulation Δρ 0.000 in every family. |
| Complexity and risk | Minimal: one constant, one enum value, the diagnostics UI. |

### Option B — Win-preserving scoring enhancement

There are two variants. Both keep W dominant.

**B1 — calibrated scoring within equal-win groups**
- `S = 100·W + 20·[(1 − φ)·OAP + φ·J]`, with φ = 0.25 and
  `J = a/(|a| + 0.5)`.
- `a` comes from the cross-classified model with partial pooling (λ = 4), in
  points per field.
- Order: S, W, OAP, PD.

**B2 — graph-based opponent adjustment within equal-win groups**
- `S = 100·W + 20·clamp(θ, −1, 1)`.
- θ minimizes `Σ_b (m_b − θ_P + θ_D)² + λ Σ θ²`, with
  `m_b = pd_b/(|pd_b| + 2)` and λ = 1, centered.
- Order: S, W, θ, PD.

**Invariants (both)**
- No team is ranked above a team with more Official W (tested).
- Monotone in own points (tested; B1 only with the additive estimator).

**Assessment**

| | B1 | B2 |
|---|---|---|
| Advantages | Uses absolute scoring information | Uses the whole schedule graph. No judge model. Exactly invariant to additive judge shifts. |
| Failure modes | Lenient judges assigned to weak teams (−0.010 to −0.016 ρ). Permissive judges move teams (+0.55 places). Within-group J is unreliable on NUMT. Results depend on the estimator. | Slightly less stable than OAP on NUMT (LORO r 0.960 vs 0.978). Arbitrary across disconnected pools. Less explainable than OAP. Adds a tuning λ. |
| Assumptions | Additive, partially pooled judge leniency | Margins are comparable across Ballots |
| Backward compatibility | New version | New version |
| Format behavior | Per-field units, so format-neutral | Per-field units, so format-neutral |
| NUMT backtest | Only the 1-win group changes: 4 > 8 > 2 | Only the 1-win group changes: 8 > 2 > 4 |
| Simulation | Δρ +0.001 (11 / 2) | Δρ **+0.004 (17 / 0)**; top-4 +0.4 pp |
| Complexity and risk | 25-parameter fit per standings read; λ choice; hard to explain | Small linear solve; λ choice; moderate to explain |

### Option C — Performance-sensitive ranking (bounded cross-group influence)

**Definition**
- `S = 100·W + 20·OAP + K·J`, with J as in B1.
- K is the owner's policy dial: the maximum overturn is about
  `K·|ΔJ|/100` Ballot wins.
  - K = 25: never more than ½ W in practice.
  - K = 50: up to about 1 W.
  - K = 100: up to about 2 W.
- Order: S, W, OAP, PD.

**Invariants**
- Monotone in own points with the additive estimator.
- W can be overturned by at most K/50 Ballot wins.
- Every component is bounded.

**Assessment**

| | |
|---|---|
| Advantages | Rewards teams that score strongly but lose close Ballots. Largest simulated accuracy gain (K100: +0.014 ρ; better in 17 of 18 families). |
| Failure modes | Lenient-to-bottom assignment (−0.012 ρ). Permissive judges move a weak team +1.28 places (K100). Sensitivity to judge assignment +60%. Depends on the estimator. Changes what the tournament rewards. |
| Assumptions | Additive leniency estimable from 1–4 Ballots per judge; absolute scores comparable across judges after calibration. On NUMT, contradicted by split-half reliability ≤ 0.30. |
| Backward compatibility | New version; changes outcomes across win groups |
| Format behavior | Format-neutral (per-field units) |
| NUMT backtest | K25 to K100 change only the 1-win group (4 > 8 > 2). No cross-group moves on this data. |
| Complexity and risk | High. It needs a published policy, judge-sample minimums, and auditing of judge offsets. |

### Side-by-side

| | v2 | A | B1 | B2 | C (K100) |
|---|---|---|---|---|---|
| W dominant | yes | yes | yes | yes | **no** |
| Uses judges' absolute scores | no | no | yes | no | yes |
| Simulated Δρ vs v2 | — | 0.000 | +0.001 | **+0.004** | +0.014 |
| Families better / worse | — | 0 / 0 | 11 / 2 | **17 / 0** | 17 / 1 |
| Permissive-judge gain (places) | 0 | 0 | 0.55 | 0 | 1.28 |
| NUMT changes | — | none | 1-W group | 1-W group | 1-W group |
| Policy change | — | no | yes (absolute scores) | mild (new opponent model) | **yes (scoring overturns wins)** |

---

## 8. Side-by-side with Phase 1

| Phase 1 finding | Phase 1B result |
|---|---|
| v2 reproduced exactly | Re-verified with an independent exact port (300 random tournaments) |
| Raw points unreliable | Confirmed: 3 better / 14 worse families; collapses (ρ ≈ 0) under adverse judge assignment; permissive judges move a team 6.4 places |
| Margins redundant beyond wins | Confirmed: margin-based soft wins are worse than v2 in **all** 18 families. But v2's within-group margin use is valuable: wins only is 0.04 ρ worse. |
| Judge-adjusted points informative but fragile | Refined: informative only across win groups (C K100); within groups its gain is ≈ 0.001 ρ. On NUMT it is the least reproducible signal (split-half ≤ 0.30). |
| Disconnected bipartite schedule | Corrected: **connected** bipartite, well mixed across groups, no within-group meetings. A scheduling issue worth about 0.05 ρ. |
| 6v6 constant warrants study | Field-adjusted constant justified for consistency; accuracy effect 0.000; safe for 4v4 (identical); must be a new version. |
| Weights not justified | Still true. Moreover, no *architecture* clears the pre-defined improvement bar without a policy change. |

---

## 9. Pre-registered bar and recommendation

**Bar for "meaningful improvement."** This is a practical-significance
judgment. It was set during this analysis, after the first simulation pass and
before the corrected re-run, so it is **not** a true pre-registration. A
candidate must meet all of:
1. mean Δρ ≥ +0.01 over the 18 families;
2. mean top-4 accuracy ≥ +1 percentage point;
3. no family significantly worse;
4. no new manipulation channel (permissive-judge gain ≤ v2's);
5. monotone.

| Candidate | (1) | (2) | (3) | (4) | (5) | Verdict |
|---|---|---|---|---|---|---|
| A | ✗ (0.000) | ✗ | ✓ | ✓ | ✓ | Correction only |
| B1 | ✗ (+0.001) | ✗ | ✗ | ✗ | ✓ | Reject |
| B2 (Massey) | ✗ (+0.004) | ✗ (+0.4 pp) | ✓ | ✓ | ✓ | Promising but below the bar; collect evidence |
| C K100 | ✓ (+0.014) | ✗ (+0.7 pp) | ✗ (lenient-to-bottom) | ✗ (+1.28) | ✓ | Reject as a default; policy-only option |

**Recommendation**

For future decisions, the owner should approve criteria *before* new data
arrives (§11, item 8).

1. **Retain `opponent_adjusted_v2`** as the ranking formula for current and
   upcoming 4v4 tournaments. No published standings change.
2. **Phase 2 should deliver diagnostics, not a new ranking.** That means an
   ADMIN-only, read-only panel showing:
   - J with judge sample sizes and reliability;
   - judge offsets;
   - the Massey (B2) rating and the order it would imply;
   - strength of schedule;
   - schedule connectivity;
   - the provisional flag.
3. **Prepare Option A as a separate version only when a 6v6 tournament is
   planned.** It is a compatibility correction and does not justify a
   "Ranking Engine v3."
4. **Re-evaluate B2 after at least 3 more tournaments**, using pre-registered
   out-of-sample criteria:
   - next-round Ballot prediction (log-loss) and within-group rank stability
     must beat v2, with intervals excluding 0;
   - the simulation bar must still hold.

   Option C should be considered only if the owner decides, as policy, that
   scoring may overturn Ballot wins.
5. **Fix the biggest lever outside the engine: schedule design.** Use power
   pairing, avoid fixed group splits, and run connectivity checks.

---

## 10. Risks and limitations

- **One real tournament.** NUMT has 10 teams and 40 Ballots, and within-group
  questions are statistically underpowered (§3.4).
- **The simulations are not reality.** The DGP families were chosen to
  include unfavorable cases, but reality may differ: for example, correlated
  judge pools or systematic panel effects.
- **"True strength" in simulation is point-generating ability.** This favors
  points-based methods (§5, bias check).
- **The model-based signals depend on tuning constants** (λ, κ). They were
  fixed in advance, not tuned on NUMT.
- **Every within-group ordering, v2's included, is weakly supported by data
  of NUMT's size.** That is an argument for schedule design and transparency,
  not for a more complex formula.

---

## 11. Owner decisions needed before Phase 2

1. **Cross-group policy. DECIDED by the owner, 2026-11-22: wins always come
   first.**
   - Scoring performance may never outrank a team with more Official Ballot
     wins.
   - **Option C is withdrawn**, along with every K > 0 variant and C soft wins.
   - Any future version must satisfy the invariant "no team is ranked above a
     team with more Official W". It is already enforced by the
     `winsDominant` property test.
   - Remaining candidates: Option A (6v6 compatibility) and B2 (Massey within
     equal-win groups). **Option B1 is withdrawn by decision 2.**
2. **Absolute scores. DECIDED by the owner, 2026-11-22: decisions and
   within-Ballot margins only.**
   - Judges' absolute scoring levels must not be introduced as an independent
     ranking component, including within equal-win groups.
   - The existing use of within-Ballot point differentials, nonlinear margin
     compression, and opponent adjustment is preserved unchanged.
   - **Option B1 is withdrawn.** Option A (6v6 compatibility) and Option B2
     (Massey within equal-win groups) remain research candidates only.
3. **6v6. DEFERRED by the owner, 2026-11-22.** Do not introduce a 6v6-specific
   formula version until a concrete 6v6 tournament requires it.
4. **Diagnostics visibility. APPROVED by the owner, 2026-11-22: ADMIN-only for
   the initial implementation.** Do not publicly display judge-level strictness
   estimates or individual judge calibration metrics.
5. **Provisional standings. APPROVED by the owner, 2026-11-22.** Show an
   explicit provisional indicator when relevant Ballots are incomplete or
   reopened. Do not automatically hide all standings.
6. **Schedule policy. REJECTED by the owner, 2026-11-22: the proposal to forbid
   the bipartite schedule structure is rejected.** NUMT requires strict
   round-by-round Plaintiff/Defense alternation (P-D-P-D or D-P-D-P), which
   necessarily creates two complementary groups where same-pattern teams cannot
   meet. This is an intended tournament constraint, not a pairing defect. Any
   future pairing research must preserve strict alternation and all applicable
   matchup constraints.
7. **All Loss. PENDING VERIFICATION.** Audit the exact existing All-Loss penalty
   implementation and applicable rules before confirmation. Do not change.
8. **Evaluation protocol. PENDING SPECIFICATION.** Present the exact proposed
   thresholds, simulation families, uncertainty methodology, and adoption
   criteria (excluding the withdrawn Option C) before approval.

---

## 12. Proposed Phase 2 scope (not implemented)

Contingent on the decisions in §11.

1. **Diagnostics (no ranking change, no migration).**
   - Server-side computation of J (cross-classified, λ = 4), judge reliability,
     the Massey rating, strength of schedule, the Fiedler value and the
     provisional flag, in a read-only ADMIN Standings tab.
   - Exports labeled "diagnostic — not used for ranking".
   - Unit tests for invariants (monotonicity, determinism, additive-shift
     invariance of B2).
2. **Option A (only if 6v6 is planned).**
   - Add the enum value `opponent_adjusted_v2_1` (a migration on SQLite,
     Official and Persistent Beta, with approval).
   - Add `lib/standings/opponent-adjusted-v2-1.ts`, a parameterized copy of
     v2 using c = 2F.
   - Extend the policy gate to allow the new version per tournament. Existing
     tournaments stay on v2.
   - Extend the reconciliation snapshot schema to accept the new version.
   - Golden tests: NUMT gives identical v2 rows, and 4v4 identity is a property
     test.
3. **Evidence pipeline.** Store, per tournament, the diagnostic signals and
   the next-round prediction scores. This makes the §9 evaluation possible
   without new data requests.
4. **Out of scope:** any change to v2's code path, published standings,
   Championship selection, Ballot entry or awards.

---

## 13. Reproducibility

| Item | Location |
|---|---|
| Exact v2 port | `analysis/ranking-v3/v2param.ts` |
| Calibration estimators and diagnostics | `calibration.ts` |
| Options and J approaches | `architectures.ts` |
| NUMT research | `research1b.mts` → `output/research1b.md` |
| Simulation | `simulate1b.mts` (400 reps: about 3 minutes) → `output/simulation1b.md`, `output/simulation1b-config.json` |
| Property tests (6/6 pass) | `npx tsx --test analysis/ranking-v3/research.test.ts` |
| Type-check and lint | `npx tsc --noEmit` and `npx eslint analysis/ranking-v3` are clean |

## 14. Errata (2026-11-22, continuity handoff review)

These notes were added after the owner decisions in §11. The original text above
is unchanged. Where they conflict, these notes take precedence. Supporting
detail: `docs/ranking/ranking-engine-v3-handoff-review.md`.

**E1. Schedule recommendations are superseded by Decision 6.**
- These recommendations are withdrawn:
  - §4: "power-pair after Round 1; avoid fixed two-pool or two-group splits";
  - §8: "a scheduling issue worth about 0.05 ρ";
  - §9, recommendation 5;
  - the schedule-design point in §10's last bullet.
- NUMT requires strict round-by-round P/D alternation. The two complementary
  groups follow from that rule, so they are not a pairing defect. Do not
  propose removing them.
- The "≈ 0.05 ρ" figure compares schedules in `simulate1b.mts` that assign
  sides by coin flip (line 90). It is not evidence against NUMT's schedule.
- 16 of the 18 simulation families use unconstrained or random pairing. The
  "split" and "NUMT-like" families are bipartite but pair by random rotation,
  not by rank across groups.
- All simulation results in §5 are therefore evidence about the formulas under
  those schedules. They are not direct evidence about NUMT-compliant schedules.
- The connectivity and same-bracket statistics in §4 remain valid as
  descriptive diagnostics.

**E2. §9 is a post hoc practical-significance bar, not a pre-registration.**
- The heading "Pre-registered bar" is inaccurate: §9 itself states the bar was
  set after the first simulation pass.
- Read the heading as "Practical-significance bar (post hoc)".
- The bar is not an approved adoption protocol. That remains §11 item 8,
  pending owner approval.

**E3. Option C and Option B1 are withdrawn.**
- Under Decisions 1 and 2, the Option C and B1 material in §0 (rows 1, 3, 6),
  §7 and §9 is kept only as a historical research record.
- §9 recommendation 4's sentence about considering Option C as policy is moot.
- Neither option is an eligible future candidate unless the owner explicitly
  reopens those decisions.

**E4. Status of §11 items 7 and 8.**
- **Item 7 (All Loss):** the implementation has been verified at `d361027`.
  - The single `allLossPenalty` input sets both per-side flags:
    `critical-admin-mutations.ts:551-552` on create and `:571-572` on update.
  - Either flag costs both teams 1 Official W per flagged pairing:
    `opponent-adjusted-v2.ts:205-211, 255`.
  - The penalty applies even with zero Ballots, and W can go negative.
  - The penalty affects Official W only, not OAP and not opponent strength.
  - The status is now **pending owner confirmation of the intended NUMT rule.**
    Code consistency does not approve it.
- **Item 8 (evaluation protocol):** still **pending owner approval.** The
  handoff review recommends revising it before approval, for these reasons:
  - the simulation families are not alternation-compliant;
  - whole-ranking thresholds are diluted when only within-win-group ordering
    can change;
  - "top-4" needs an operational cutoff;
  - a non-inferiority rule should replace "no significant negative";
  - a confirmatory run needs fresh seeds;
  - the real-data criteria do not measure within-group ordering;
  - as written, the thresholds make B2 impossible to adopt.

**E5. Item 7 (All Loss) is resolved by repository evidence (supersedes E4's
item 7 status).**
- The published Standings rule, the implementation and the regression tests
  agree on every point:
  - both teams in the courtroom lose a flat 1 Official W per flagged pairing,
    whatever the Ballot results;
  - Official W only, so PD and OAP keep the courtroom's margins and opponent
    strength uses Raw W;
  - no floor, so Official W may be negative;
  - it applies with zero, draft or reopened Ballots;
  - fractional wins stay exact;
  - penalties accumulate per flagged pairing;
  - finals cannot be flagged.
- The courtroom-wide scope was a deliberate owner change (`77241e2`, from
  per-side `6910c50`).
- **Recommended status: closed, current behavior is the rule, with no change.**
- Evidence: `docs/ranking/ranking-engine-v3-handoff-review.md` §2 and
  `analysis/ranking-v3/all-loss-audit.test.ts`.

---

READY FOR OWNER V3 ARCHITECTURE REVIEW — NO PRODUCTION CHANGES
