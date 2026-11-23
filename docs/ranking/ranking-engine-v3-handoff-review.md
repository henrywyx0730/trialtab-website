# Ranking Engine v3: continuity handoff review

**Status: research only.** No code, standings, pairing, database, migration or
deployment changes were made. The Phase 1 and Phase 1B reports are preserved as
written. This review records what was checked when the project was handed back
from DeepSeek Harness on 2026-11-22. It also lists the decisions the owner
still has to make.

**Baseline**
- Worktree `.claude/worktrees/ranking-v3`, branch `analysis/ranking-v3`, HEAD
  `d361027`. This equals `origin/main` at the time of review.
- The research files (`docs/ranking/`, `analysis/ranking-v3/`) are untracked.
- Every file in `analysis/ranking-v3/output/` is ignored by its own
  `.gitignore`, which covers the anonymized NUMT Ballot CSV.
- The main checkout (`597dd1f`, with unrelated uncommitted work) was read but
  not modified.

---

## 1. Policy register: verified status

| # | Decision | Status | Correctly recorded in Phase 1B §11? |
|---|---|---|---|
| 1 | Cross-group ranking: Official W always first; Option C and all K > 0 or soft-win variants withdrawn | APPROVED | Yes |
| 2 | Absolute scores: decisions and within-Ballot margins only; B1 withdrawn | APPROVED | Yes |
| 3 | 6v6-specific formula version | DEFERRED | Yes |
| 4 | Diagnostics visibility: ADMIN-only; no public judge-level metrics | APPROVED (policy only; nothing authorized to build) | Yes |
| 5 | Provisional standings indicator; standings are not hidden | APPROVED (policy only) | Yes, but see §4.6 on wording |
| 6 | Forbidding the bipartite structure | REJECTED; strict P/D alternation is intended | Yes in §11, **but contradicted elsewhere in the report** (§4.1) |
| 7 | All Loss semantics | **Recommended to close: current behavior is the rule** (§2) | §11 says "pending verification"; see Phase 1B erratum E5 |
| 8 | B2 evaluation protocol | **CLOSED (owner, 2026-11-22): keep `opponent_adjusted_v2`; B2 not adopted, no ADMIN diagnostic.** The revised protocol was frozen and run: B2 supported under the frozen rule, small effect. See `ranking-engine-v3-b2-simulation-results.md` §6 | §11 says "pending specification" |

## 2. Decision 7: independent All-Loss audit

I confirmed every behavior DeepSeek Harness reported, at the research baseline
`d361027`.

| Behavior | Evidence |
|---|---|
| One `allLossPenalty` input sets both per-side columns, on create and on update | `lib/authorization/critical-admin-mutations.ts:551-552` (create), `:571-572` (update) |
| The legacy per-side request fields collapse to one value | `readCourtroomAllLossPenalty`, `:183-188` |
| Either flag penalizes **both** teams once per flagged pairing | `lib/standings/opponent-adjusted-v2.ts:205-211` |
| Official W = Raw W − penalty count | `opponent-adjusted-v2.ts:255` |
| The penalty applies even when the pairing has zero submitted Ballots, and W can go negative | `tests/versioned-standings.test.ts:263` asserts W = −1 and S = −100 |
| The penalty changes Official W only. The flagged courtroom's margins still count in OAP, and opponent strength uses Raw W | `opponentWinRate` (Raw W), `metadata.ts` "All Loss affects Official W only" |
| Championship pairings are created with both flags false and excluded from standings | `critical-admin-mutations.ts:755-770`, `lib/standings/service.ts:20` |
| `legacy_v1` has the same semantics | `lib/standings/legacy-v1.ts:62-66, 93` |

**Correction to the handoff's citation.** The handoff cites
`critical-admin-mutations.ts:433-434`. Those lines exist only in the main
checkout at `597dd1f`. On the research baseline the same code is at `:551-552`.
The handoff also omits the update path (`:571-572`). The standings line numbers
are correct on both revisions.

**Follow-up audit (owner request, 2026-11-22): the behavior is already defined.**
The six questions this section first put to the owner are answered by the
repository itself. Three sources were checked:

- **Rule source:** the formula explanation published on the Standings page
  (`lib/standings/metadata.ts`, shown by `app/standings/page.tsx:411-422`). No
  other NUMT rule text in the repository mentions All Loss.
- **Intent:** the history. All Loss was added as a per-side penalty
  (`6910c50`). About an hour later, the owner's commit `77241e2` ("tighten
  standings and awards rules") deliberately made it courtroom-wide.
- **Regression tests:** see the "Tests" column below. The research-only file
  `analysis/ranking-v3/all-loss-audit.test.ts` (5/5 pass) asserts the cases the
  repository tests do not.

| Behavior | Documented rule (Standings page) | Verified implementation | Tests |
|---|---|---|---|
| Both teams penalized | "subtracts one Official W from both teams in the courtroom" | Either flag penalizes both teams; create and update write both flags together | `critical-admin-mutations.test.ts:515`; one-flag rows in `dual-mode-scoring-parity.test.ts:73` and `legacy-characterization.test.ts:12`; audit test |
| Deduction size | "one Official W" | A flat −1 per flagged pairing, independent of its Ballot results (a team with 2 Raw W in that courtroom keeps 1 net) | `full-tournament-simulation.test.ts` (2.5 → 1.5, 0 → −1); audit test |
| OAP and PD | "All Loss affects Official W only"; "Opponent strength uses Raw W, not Official W" | The flagged courtroom's margins still count in PD and OAP; nobody's OAP changes | Audit test (OAP, PD unchanged; S changes by exactly −100) |
| Minimum ranking wins | No floor stated | No floor: Official W may be negative | `versioned-standings.test.ts:263` (−1, S = −100); `legacy-characterization.test.ts` (−0.5) |
| No submitted Ballots | Penalty is per courtroom; not tied to Ballots | Applies with zero Ballots, and with only draft or reopened Ballots | `versioned-standings.test.ts:263` ("even with zero ballots"); audit test (drafts) |
| Fractional wins | "Tied judge ballots count as 0.5 Raw W" | Deduction is from Raw W in half units; fractional results are exact | Parity test (0.5 → −0.5); simulation test (2.5 → 1.5) |
| Repeated penalties | Count shown as the "All Loss Penalties" column | Cumulative, once per flagged pairing (a pairing's flag is boolean; rematches are refused) | Audit test (2 penalties → −2), v2 and `legacy_v1` |
| Championship | "Championship ballots are excluded" | Finals are created with both flags false and cannot be flagged; excluded from standings | `critical-admin-mutations.test.ts:632-646` |
| Wins-first (Decision 1) | "A 0.5 Official W advantage cannot be overturned by OAP" | S = 100·Official W + 20·OAP, with OAP in (−1, 1), so post-penalty Official W dominates | `versioned-standings.test.ts` ("a half Official W advantage dominates") |

**Conclusion.** The implementation, the published rule and the regression
tests agree on every point. **Recommend closing Decision 7 as "current
behavior is the rule", with no code or data change.**

**Remaining gaps.** None of these contradicts the rule.

1. **Per-side columns allow a state the rule never produces.**
   - The schema has two booleans with no CHECK constraint that they are equal.
   - The server never writes unequal values.
   - The engine treats a mismatched row as courtroom-wide.
   - The Ballot Entry client rejects a pairing list containing one
     (`admin-ballot-entry-client.ts:143`), so the page fails closed for that
     tournament.
   - Only a direct database edit, or data from the hour of per-side behavior on
     2026-07-06, could create such a row.
   - Optional future hardening: a read-only check. No change proposed.
2. **A test asserts nothing about All Loss.**
   - `tests/pairing-courtrooms.test.ts:226` sends `courtroomAllLossPenalty`,
     which the server ignores.
   - That PATCH is a no-op, so the assertion passes without exercising All
     Loss.
   - The test's purpose (unrelated edits still succeed) is met anyway.
   - A test-only fix would send `allLossPenalty`. Not changed here.
3. **Display of negative Official W is untested in UI and export.** The engine
   tests cover the values; how the Standings page and CSV render −1 or −0.5 is
   not asserted.
4. **The provisional indicator (Decision 5) needs its own rule** for a flagged
   courtroom with zero Ballots. It is a Decision 5 implementation detail, not an
   All Loss ambiguity: the penalty itself is defined.

**External rulebook.** The repository holds no NUMT rulebook beyond the
published explanation. That explanation was authored by the owner and is shown
to every Standings user, so it is treated as the documented rule. If an
external NUMT rulebook ever says otherwise, that would be a new
formula-semantics change. It would need its own versioned formula, because it
changes published standings.

## 3. Decision 8: critical evaluation of the proposed B2 protocol

The proposed thresholds are the Phase 1B §9 bar, which §9 itself says was set
after the first simulation pass. They are reasonable as practical-significance
intent. I do **not** recommend approving them as written, for these reasons.

### 3.1 The simulation families do not represent NUMT's schedule

- `simulate1b.mts` assigns sides by coin flip in every family (`R.next() < 0.5`,
  line 90), so no family follows strict P/D alternation.
- The base family uses **unconstrained power pairing**.
- The "split" and "NUMT-like" families are bipartite, but they pair by random
  rotation (`b[(i + round) % n]` after reshuffling). That is not power-matched
  across groups, and rematches are possible.

So 16 of the 18 families use schedules that Decision 6 rules out. Under the
handoff's own rule, they are not direct evidence about NUMT.

**Proposed fix:**
- Make the primary families alternation-compliant: two fixed groups of n/2,
  where each round pairs group A against group B, sides follow the pattern, and
  there are no rematches. Model the pairing method NUMT actually uses (for
  example, rank-matched across groups after Round 1). The owner should describe
  it.
- Keep the other families as secondary robustness checks.

### 3.2 Whole-ranking thresholds are diluted by Decision 1

- B2 can only reorder teams **within** equal-W groups. Δρ over the whole
  ranking, and top-4 accuracy, also reflect how often equal-W groups occur and
  whether they straddle the cutoff. That depends on field size and round count,
  not on B2.
- So +0.010 ρ may be out of reach for **any** within-W method.

**Proposed fix:**
- Report an **oracle ceiling**: order within each W group by true strength, and
  measure that ordering's gain over v2.
- State B2's gain as a share of that ceiling.
- Make the primary metric pairwise ordering accuracy (or Kendall τ) over
  equal-W pairs only.

### 3.3 "Top-4" has no operational meaning yet

TrialTab does not select finalists from standings automatically; the
Championship workflow is entered by hand. The cutoff that matters should be
specified, for example the number of finalists or award tiers. The metric
should then be measured at that cutoff.

### 3.4 Multiplicity and the "no significant negative" rule

- With 18 families at a two-sided α of 0.05, a method with zero true effect
  shows at least one "significant" negative family about 37% of the time
  (1 − 0.975¹⁸).
- The rule also rewards low power: fewer replicates make passing easier.

**Proposed fix:** a non-inferiority rule. Every family's lower 95% bound for
paired Δ must lie above a stated margin (for example −0.005 ρ), with Holm
adjustment.

### 3.5 Seeds

The proposal reuses Phase 1B's fixed seeds. Re-running them only reproduces
Phase 1B; it is not new evidence. A confirmatory run should use a fresh seed
list, declared and hashed before the run. The old seeds should stay as the
reproduction check.

### 3.6 The real-data criteria do not measure what B2 changes

- **What next-round prediction measures.** Under strict alternation, every
  future Ballot is cross-group. Log-loss on next-round Ballots therefore tests
  cross-group strength estimates, but B2 changes only within-group order.
- **v2 is not probabilistic.** The protocol must fix, in advance, a link from
  each method's scores to probabilities, applied identically to both (for
  example, a one-parameter logistic fitted only on earlier tournaments).
- **Power.** Three tournaments give about 120 Ballots, and few of those bear on
  within-W ordering. "Intervals exclude zero" is very unlikely to be met even
  if B2 is truly better. If that conservatism is intended, the protocol should
  say so. Otherwise, run a power calculation before approving.
- **Stability.** Requiring within-group rank stability to *improve* conflicts
  with current evidence: on NUMT, B2's leave-one-round-out stability was 0.960
  versus v2's 0.978. A constant ordering would also maximize stability.
  Stability should be a non-inferiority guardrail, not a requirement to beat
  v2.

### 3.7 The protocol is self-blocking as specified

- B2 currently fails thresholds 1 (+0.004 versus +0.010) and 2 (+0.4 pp versus
  +1.0 pp).
- The future evaluation also requires that "simulated improvements continue
  satisfying the agreed criteria".
- On the same simulation, B2 can therefore never be adopted, whatever the real
  data show.
- The owner should decide whether that is the intent ("keep v2 unless
  something clearly better appears"), or whether the thresholds should be
  restated against the corrected families and the oracle ceiling (§3.1–3.2).

### 3.8 Points that are sound as proposed

- Paired comparison against v2 on identical tournaments.
- Fixed, recorded configuration.
- Families that violate the judge model.
- The manipulation and anomalous-Ballot tests.
- Excluding Option C.

**Monotonicity in a team's own margin holds for B2 by construction.**
- Ridge-Massey solves (L + λI)θ = Xᵀy, where L is the opponent-graph Laplacian
  and λ > 0. Raising one of team i's bounded margins against j adds current at
  i and removes it at j.
- By the discrete maximum principle for L + λI, i's rating rises at least as
  much as any other team's rating.
- So i cannot fall relative to anyone.
- The property tests should still check this empirically.

## 4. Research inconsistencies found

1. **The Phase 1B schedule recommendations contradict Decision 6.**
   - Passages: §4 ("power-pair after Round 1; avoid fixed two-pool or two-group
     splits"), §8 ("a scheduling issue worth about 0.05 ρ"), §9 recommendation
     5, and §10's last bullet.
   - The "≈ 0.05 ρ" figure compares coin-flip-side schedules and is not
     evidence against NUMT's schedule.
   - **Done:** Phase 1B erratum E1 (§14), approved by the owner on 2026-11-22.
2. **§9 is titled "Pre-registered bar"**, but its own text says it is not a
   true pre-registration. Addressed by erratum E2: the heading is
   kept, and the erratum says to read it as "Practical-significance bar (post hoc)".
3. **Option C remnants.** §0 rows 1, 3 and 6 and §9 recommendation 4 still
   describe Option C as a possible future path. That is historically accurate,
   but it is moot under Decision 1. Addressed by erratum E3.
4. **The handoff's All-Loss line citation** refers to the main checkout, not the
   research baseline (§2).
5. **The application does not enforce alternation.**
   - `createPairing` checks same-round conflicts, preliminary rematches and
     courtroom conflicts only. There is no side-pattern check.
   - Decision 6's premise therefore depends on ADMIN discipline.
   - This is an observation only; no change is proposed here.
6. **Decision 5 wording and definitions differ.**
   - §11 says "incomplete or reopened"; the handoff adds "missing".
   - "Missing" needs a definition of how many Ballots are expected per pairing.
     For example, it could be the count of active JudgeAssignments, or a fixed
     panel size. Paper-entered pairings may have no JudgeAssignments at all.
   - A flagged All-Loss pairing with zero Ballots needs a rule too (§2 point 5).
7. **Diagnostic scope versus Decision 2.**
   - Phase 1B §12 lists J (judge-calibrated scoring level) as an ADMIN
     diagnostic.
   - That is compatible with Decisions 2 and 4 only if it is labeled
     "not used for ranking" and kept ADMIN-only. §12 already says both.
8. **Provenance.**
   - The validated snapshot is gone, and the reports keep only an abbreviated
     SHA-256 (`978e5347…1243`).
   - Any new historical run needs a fresh validated snapshot with its full
     SHA-256 recorded.
   - The ignored anonymized CSV must not be treated as a verified substitute.
   - No new run was needed for this review.

## 5. Owner decisions outstanding

1. **Decision 7.** Nothing to decide on behavior. Acknowledge closure as
   "current behavior is the rule" (§2). Optionally approve the test-only fix
   in §2, gap 2.
2. **Decision 8, protocol questions:**
   - Should the primary simulation families be alternation-compliant?
     Describe NUMT's real pairing method.
   - Which cutoff replaces "top-4": the number of finalists, or award tiers?
   - Should the whole-ranking Δρ threshold become a within-W metric measured
     against an oracle ceiling?
   - Should "no significant negative" become a non-inferiority rule, and with
     what margin?
   - Fresh seeds for the confirmatory run?
   - Is the intent "keep v2 unless clearly better", which would accept the
     self-blocking design, or a genuinely attainable adoption path?
3. **Decision 5 detail.** Define "missing" Ballots and the zero-Ballot
   All-Loss case.
4. **Errata.** Done: the owner approved appending them, and they are Phase 1B §14
   (E1–E4). The original Phase 1B text is unchanged.

## 6. Recommendation for the next activity

**Policy completion first; diagnostics planning second.**
- Decision 7 is resolved by repository evidence and only needs acknowledging.
  Its semantics (§2) are what any diagnostic, provisional flag or future
  formula must reproduce.
- Decision 8 determines which evidence the diagnostics pipeline must store
  (Phase 1B §12.3). Planning that pipeline before the protocol is settled risks
  collecting the wrong signals.
- Once both are closed, an ADMIN-only diagnostics **plan**, not an
  implementation, is the natural next step.

RESEARCH HANDOFF VERIFIED — DECISION 7 RECOMMENDED FOR CLOSURE — DECISION 8 PENDING — NO PRODUCTION CHANGES
