# Ranking Engine v3 — Phase 1 analysis harness

Analysis only. Nothing here is imported by the application, and nothing writes
to any database. The findings are in `docs/ranking/ranking-engine-v3-phase1.md`.

## Input

An Official reconciliation snapshot, downloaded by an ADMIN from
Official → Standings / Export → Reconciliation snapshot.

- It is validated by the application's own strict parser
  (`lib/reconciliation/snapshot-format.ts`).
- It contains no database IDs and no Comment text.
- It does contain judge names. The harness replaces them with aliases J01…Jnn,
  in order of first appearance, and never writes the names out.
- Keep the snapshot file outside the repository.

## Run

```bash
npx tsx analysis/ranking-v3/reconcile.mts <snapshot.json>   # counts, totals, per-team checks
```
```bash
npx tsx analysis/ranking-v3/analyze.mts <snapshot.json>     # full analysis → output/analysis.md
```
```bash
npx tsx analysis/ranking-v3/simulate.mts 400                # simulation study → output/simulation.md
```

Phase 1B (advanced formula research; report `docs/ranking/ranking-engine-v3-phase1b.md`):

```bash
npx tsx analysis/ranking-v3/research1b.mts <snapshot.json>  # calibration, identifiability, connectivity, J approaches → output/research1b.md
```
```bash
npx tsx analysis/ranking-v3/simulate1b.mts 400              # 18-scenario stress test → output/simulation1b.md (+ config JSON)
```
```bash
npx tsx --test analysis/ranking-v3/research.test.ts         # property tests (v2 bit-identity, 6v6 constant, invariants)
```

Every script is deterministic (seeded). `analyze.mts` asserts that its v2
reproduction, which uses the production function
`calculateOpponentAdjustedV2Standings`, is bit-identical to the official
standings rows in the snapshot.

## Files

| File | Purpose |
|---|---|
| `data.ts` | Snapshot loader, flat Ballot records, judge anonymization |
| `metrics.ts` | Components (wins, bounded margin, judge-adjusted points, SoS, ridge-Massey), the candidates, ranking and tie notes |
| `linalg.ts` | Small dense ridge least squares |
| `reconcile.mts` | Dataset reconciliation |
| `baseline.mts` | Quick v2 reproduction and component dump |
| `analyze.mts` | Judge analysis, standings, and every sensitivity analysis |
| `simulate.mts` | Synthetic tournaments with known strength |
| `v2param.ts` | Exact rational port of v2 with the margin constant as a parameter (c = 20 is production; c = 2F is the field-adjusted variant) |
| `calibration.ts` | Judge-calibration estimators (centering, cross-classified, robust, reliability-weighted, location-scale, within-pairing cross-judge, within-Ballot share) and identifiability diagnostics |
| `architectures.ts` | Options A/B/C and the four ways to use judge-calibrated points |
| `research1b.mts` | Phase 1B NUMT research |
| `simulate1b.mts` | Phase 1B multi-family simulation and stress tests |
| `research.test.ts` | Phase 1B property tests |
| `output/` | Generated: anonymized Ballot CSV, `analysis.md`, `simulation.md`. These contain NUMT team numbers and Ballot totals and are ignored by Git by default (`output/.gitignore`). |
