// Phase 1B — judge-calibration estimators and identifiability diagnostics.
// All quantities are per scored field (see metrics.ts). Every estimator
// returns a team "calibrated scoring level" a_team (centered) and, where
// applicable, judge effects. Nothing here affects any production ranking.
import { ridge, solve } from "./linalg";
import type { Obs } from "./metrics";

export type Calibration = Readonly<{
  method: string;
  a: Map<string, number>; // team calibrated level, per field, centered
  beta: Map<string, number>; // judge additive offset, per field (0 when not modeled)
  scale: Map<string, number>; // judge multiplicative scale (1 when not modeled)
  mu: number;
  parameters: number; // estimated parameters (complexity)
}>;

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const center = (m: Map<string, number>) => { const c = mean([...m.values()]); return new Map([...m].map(([k, v]) => [k, v - c])); };
const teamsOf = (obs: readonly Obs[]) => [...new Set(obs.map((o) => o.team))].sort();
const judgesOf = (obs: readonly Obs[]) => [...new Set(obs.map((o) => o.judge))].sort();
const ones = (keys: string[]) => new Map(keys.map((k) => [k, 1]));
const zeros = (keys: string[]) => new Map(keys.map((k) => [k, 0]));

// 1. No calibration: team mean level.
export function noCalibration(obs: readonly Obs[]): Calibration {
  const teams = teamsOf(obs), judges = judgesOf(obs);
  const mu = mean(obs.map((o) => o.own));
  return { method: "none", a: center(new Map(teams.map((t) => [t, mean(obs.filter((o) => o.team === t).map((o) => o.own))]))), beta: zeros(judges), scale: ones(judges), mu, parameters: teams.length };
}

// 2/3. Judge centering (lambda = 0: no pooling; lambda > 0: partial pooling
// of each judge mean toward the grand mean). Ignores who the judge saw, so a
// judge who happened to see strong teams looks lenient (assignment bias).
export function judgeCentering(obs: readonly Obs[], lambda: number): Calibration {
  const teams = teamsOf(obs), judges = judgesOf(obs);
  const mu = mean(obs.map((o) => o.own));
  const beta = new Map(judges.map((j) => {
    const mine = obs.filter((o) => o.judge === j).map((o) => o.own);
    return [j, (mine.reduce((a, b) => a + b, 0) + lambda * mu) / (mine.length + lambda) - mu];
  }));
  const a = center(new Map(teams.map((t) => [t, mean(obs.filter((o) => o.team === t).map((o) => o.own - beta.get(o.judge)!))])));
  return { method: lambda === 0 ? "center:noPool" : `center:pool(${lambda})`, a, beta, scale: ones(judges), mu, parameters: teams.length + judges.length };
}

// 4. Cross-classified additive model own = mu + a_team + beta_judge + gamma·side,
// ridge on beta (partial pooling), optional per-observation weights.
export function crossClassified(obs: readonly Obs[], lambda: number, weights?: number[], method = `crossClassified(${lambda})`): Calibration & { gamma: number; residuals: number[] } {
  const teams = teamsOf(obs), judges = judgesOf(obs);
  const p = 2 + teams.length + judges.length;
  const ti = new Map(teams.map((t, i) => [t, 1 + i])), ji = new Map(judges.map((j, i) => [j, 1 + teams.length + i]));
  const rows = obs.map((o) => { const r = new Array(p).fill(0); r[0] = 1; r[ti.get(o.team)!] = 1; r[ji.get(o.judge)!] = 1; r[p - 1] = o.side === "P" ? 0.5 : -0.5; return r; });
  const w = weights ?? obs.map(() => 1);
  const coef = ridge(rows.map((r, i) => r.map((v) => v * Math.sqrt(w[i]))), obs.map((o, i) => o.own * Math.sqrt(w[i])), [0, ...teams.map(() => 1e-6), ...judges.map(() => lambda), 0]);
  const fitted = rows.map((r) => r.reduce((s, v, j) => s + v * coef[j], 0));
  const aRaw = new Map(teams.map((t) => [t, coef[ti.get(t)!]]));
  const bRaw = new Map(judges.map((j) => [j, coef[ji.get(j)!]]));
  const aMean = mean([...aRaw.values()]), bMean = mean([...bRaw.values()]);
  return {
    method, a: center(aRaw), beta: new Map([...bRaw].map(([k, v]) => [k, v - bMean])), scale: ones(judges),
    mu: coef[0] + aMean + bMean, gamma: coef[p - 1], parameters: p - 1,
    residuals: obs.map((o, i) => o.own - fitted[i]),
  };
}

// 5. Robust cross-classified model (Huber IRLS on residuals, MAD scale).
export function robustCrossClassified(obs: readonly Obs[], lambda: number): Calibration {
  let fit = crossClassified(obs, lambda);
  for (let it = 0; it < 12; it++) {
    const s = 1.4826 * median(fit.residuals.map(Math.abs)) || 1;
    const k = 1.345 * s;
    const w = fit.residuals.map((r) => (Math.abs(r) <= k ? 1 : k / Math.abs(r)));
    fit = crossClassified(obs, lambda, w, `robustHuber(${lambda})`);
  }
  return fit;
}

// 6. Reliability-weighted: observations weighted by the inverse of their
// judge's (pooled) residual variance from a first additive fit.
export function reliabilityWeighted(obs: readonly Obs[], lambda: number, pool = 4): Calibration {
  const first = crossClassified(obs, lambda);
  const global = mean(first.residuals.map((r) => r * r)) || 1;
  const varByJudge = new Map<string, number>();
  for (const j of judgesOf(obs)) {
    const r = obs.map((o, i) => (o.judge === j ? first.residuals[i] ** 2 : NaN)).filter((x) => !Number.isNaN(x));
    varByJudge.set(j, (r.reduce((a, b) => a + b, 0) + pool * global) / (r.length + pool));
  }
  return crossClassified(obs, lambda, obs.map((o) => global / varByJudge.get(o.judge)!), `reliabilityWeighted(${lambda})`);
}

// 7. Location-scale judge model: own = mu + beta_j + s_j · a_team + e,
// log s_j ridge-shrunk toward 0 (lambdaScale), beta_j ridge (lambda).
// Alternating least squares; mean(log s) = 0, mean(a) = 0.
export function locationScale(obs: readonly Obs[], lambda: number, lambdaScale: number): Calibration {
  const teams = teamsOf(obs), judges = judgesOf(obs);
  const fit = crossClassified(obs, lambda);
  let a = new Map(fit.a), beta = new Map(fit.beta), mu = fit.mu;
  let logS = zeros(judges);
  for (let it = 0; it < 30; it++) {
    // scale per judge: regress (own - mu - beta) on a, shrink log s toward 0
    for (const j of judges) {
      const mine = obs.filter((o) => o.judge === j);
      const sxx = mine.reduce((s, o) => s + a.get(o.team)! ** 2, 0);
      const sxy = mine.reduce((s, o) => s + a.get(o.team)! * (o.own - mu - beta.get(j)!), 0);
      const raw = sxx > 1e-9 ? Math.max(0.2, Math.min(5, sxy / sxx)) : 1;
      const n = mine.length;
      logS.set(j, (n * Math.log(raw)) / (n + lambdaScale));
    }
    const ls = mean([...logS.values()]);
    logS = new Map([...logS].map(([k, v]) => [k, v - ls]));
    // team levels given scales: weighted LS
    const aNew = new Map(teams.map((t) => {
      const mine = obs.filter((o) => o.team === t);
      const num = mine.reduce((s, o) => s + Math.exp(logS.get(o.judge)!) * (o.own - mu - beta.get(o.judge)!), 0);
      const den = mine.reduce((s, o) => s + Math.exp(2 * logS.get(o.judge)!), 0);
      return [t, den > 0 ? num / den : 0];
    }));
    a = center(aNew);
    // judge offsets given a, s: ridge-shrunk mean residual
    const mus: number[] = [];
    for (const j of judges) {
      const mine = obs.filter((o) => o.judge === j);
      const r = mine.map((o) => o.own - mu - Math.exp(logS.get(j)!) * a.get(o.team)!);
      beta.set(j, r.reduce((s, x) => s + x, 0) / (mine.length + lambda));
      mus.push(...r.map((x) => x - beta.get(j)!));
    }
    const bm = mean([...beta.values()]);
    beta = new Map([...beta].map(([k, v]) => [k, v - bm]));
    mu = mean(obs.map((o) => o.own - beta.get(o.judge)! - Math.exp(logS.get(o.judge)!) * a.get(o.team)!));
  }
  return { method: `locationScale(${lambda},${lambdaScale})`, a, beta, scale: new Map([...logS].map(([k, v]) => [k, Math.exp(v)])), mu, parameters: teams.length + 2 * judges.length };
}

// 8. Within-pairing cross-judge calibration. In each pairing two judges score
// the SAME performances, so own(j1, t) − own(j2, t) = beta_j1 − beta_j2 + noise.
// Judge offsets come only from these same-performance differences, which makes
// them immune to judge/team assignment confounding. Identified up to one
// constant per connected component of the co-judging graph.
export function pairedCrossJudge(obs: readonly Obs[], lambda: number): Calibration {
  const teams = teamsOf(obs), judges = judgesOf(obs);
  const ji = new Map(judges.map((j, i) => [j, i]));
  const byKey = new Map<string, Obs[]>();
  for (const o of obs) { const k = `${o.ballot.pairing}|${o.team}`; (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(o); }
  const rows: number[][] = [], y: number[] = [];
  for (const group of byKey.values()) {
    for (let x = 0; x < group.length; x++) for (let z = x + 1; z < group.length; z++) {
      const r = new Array(judges.length).fill(0); r[ji.get(group[x].judge)!] = 1; r[ji.get(group[z].judge)!] -= 1;
      rows.push(r); y.push(group[x].own - group[z].own);
    }
  }
  const b = rows.length ? ridge(rows, y, judges.map(() => lambda)) : judges.map(() => 0);
  const beta = center(new Map(judges.map((j, i) => [j, b[i]])));
  const mu = mean(obs.map((o) => o.own - beta.get(o.judge)!));
  const a = center(new Map(teams.map((t) => [t, mean(obs.filter((o) => o.team === t).map((o) => o.own - beta.get(o.judge)!))])));
  return { method: `pairedCrossJudge(${lambda})`, a, beta, scale: ones(judges), mu, parameters: teams.length + judges.length };
}

// 9. Scale-free within-Ballot share: own / (own + other) − 1/2. Cancels any
// multiplicative judge scale, but carries only relative (margin-like) information.
export function withinBallotShare(obs: readonly Obs[]): Calibration {
  const teams = teamsOf(obs), judges = judgesOf(obs);
  const a = new Map(teams.map((t) => [t, mean(obs.filter((o) => o.team === t).map((o) => (o.own + o.other > 0 ? o.own / (o.own + o.other) - 0.5 : 0) * 13))]));
  return { method: "withinBallotShare", a: center(a), beta: zeros(judges), scale: ones(judges), mu: 0, parameters: 0 };
}

export const CALIBRATIONS: Record<string, (obs: readonly Obs[]) => Calibration> = {
  none: noCalibration,
  "center:noPool": (o) => judgeCentering(o, 0),
  "center:pool4": (o) => judgeCentering(o, 4),
  "cross:λ1": (o) => crossClassified(o, 1),
  "cross:λ4": (o) => crossClassified(o, 4),
  "cross:λ16": (o) => crossClassified(o, 16),
  robustHuber: (o) => robustCrossClassified(o, 4),
  reliabilityWeighted: (o) => reliabilityWeighted(o, 4),
  locationScale: (o) => locationScale(o, 4, 8),
  pairedCrossJudge: (o) => pairedCrossJudge(o, 1),
  withinBallotShare,
};

// ------------------------------------------------------------ diagnostics
export function components(nodes: string[], edges: Array<[string, string]>) {
  const parent = new Map(nodes.map((n) => [n, n]));
  const find = (x: string): string => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
  for (const [a, b] of edges) parent.set(find(a), find(b));
  const groups = new Map<string, string[]>();
  for (const n of nodes) (groups.get(find(n)) ?? groups.set(find(n), []).get(find(n))!).push(n);
  return [...groups.values()];
}

// Posterior standard errors of the cross-classified model's team and judge effects.
export function crossClassifiedStandardErrors(obs: readonly Obs[], lambda: number, sigma: number) {
  const teams = teamsOf(obs), judges = judgesOf(obs);
  const p = 2 + teams.length + judges.length;
  const ti = new Map(teams.map((t, i) => [t, 1 + i])), ji = new Map(judges.map((j, i) => [j, 1 + teams.length + i]));
  const xtx = Array.from({ length: p }, () => new Array(p).fill(0));
  for (const o of obs) {
    const r = new Array(p).fill(0); r[0] = 1; r[ti.get(o.team)!] = 1; r[ji.get(o.judge)!] = 1; r[p - 1] = o.side === "P" ? 0.5 : -0.5;
    for (let a = 0; a < p; a++) if (r[a]) for (let b = 0; b < p; b++) xtx[a][b] += r[a] * r[b];
  }
  const pen = [0, ...teams.map(() => 1e-6), ...judges.map(() => lambda), 0];
  for (let i = 0; i < p; i++) xtx[i][i] += pen[i];
  // Contrast variances: team t vs the average team; judge j vs the average judge.
  const contrastSe = (index: number, group: number[]) => {
    const c = new Array(p).fill(0); c[index] += 1; for (const g of group) c[g] -= 1 / group.length;
    const v = solve(xtx.map((row) => [...row]), c);
    return Math.sqrt(Math.max(0, c.reduce((s, ci, i) => s + ci * v[i], 0))) * sigma;
  };
  const teamIdx = teams.map((t) => ti.get(t)!), judgeIdx = judges.map((j) => ji.get(j)!);
  return {
    team: new Map(teams.map((t) => [t, contrastSe(ti.get(t)!, teamIdx)])),
    judge: new Map(judges.map((j) => [j, contrastSe(ji.get(j)!, judgeIdx)])),
  };
}
