// Ranking Engine v3 — Phase 1 analysis only. Not imported by the application.
//
// Units. Totals and differentials are converted to points PER SCORED FIELD
// (F fields per side: 10 in 4v4, 14 in 6v6) so every constant below means the
// same thing in both formats. v2's "PD / (|PD| + 20)" equals
// "pd / (|pd| + 2)" in per-field units for 4v4 (F = 10).
import { calculateOpponentAdjustedV2Standings } from "../../lib/standings/opponent-adjusted-v2";
import type { PairingForStandings } from "../../lib/standings/types";
import type { BallotRecord } from "./data";
import { ridge } from "./linalg";

export type Format = "4v4" | "6v6";
export const fieldsPerSide = (format: Format) => (format === "4v4" ? 10 : 14);

export type Obs = Readonly<{
  ballot: BallotRecord;
  team: string;
  opp: string;
  own: number; // per-field
  other: number; // per-field
  pd: number; // per-field, own - other
  win: number; // 1, 0.5, 0
  judge: string;
  round: number;
  side: "P" | "D";
}>;

export function observations(ballots: readonly BallotRecord[], format: Format): Obs[] {
  const f = fieldsPerSide(format);
  return ballots.flatMap((b) => {
    const p = b.pTotal / f;
    const d = b.dTotal / f;
    const pw = b.pTotal > b.dTotal ? 1 : b.pTotal < b.dTotal ? 0 : 0.5;
    return [
      { ballot: b, team: b.pTeam, opp: b.dTeam, own: p, other: d, pd: p - d, win: pw, judge: b.judge, round: b.round, side: "P" as const },
      { ballot: b, team: b.dTeam, opp: b.pTeam, own: d, other: p, pd: d - p, win: 1 - pw, judge: b.judge, round: b.round, side: "D" as const },
    ];
  });
}

export const bounded = (x: number, k: number) => x / (Math.abs(x) + k);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// ---------------------------------------------------------------- v2 baseline
export function v2Standings(ballots: readonly BallotRecord[], teams: readonly string[]) {
  const pairings = new Map<string, PairingForStandings>();
  for (const b of ballots) {
    if (!pairings.has(b.pairing)) {
      pairings.set(b.pairing, {
        id: b.pairing,
        prosecutionId: b.pTeam,
        defenseId: b.dTeam,
        prosecutionAllLossPenalty: b.pAllLoss,
        defenseAllLossPenalty: b.dAllLoss,
        ballots: [],
      });
    }
    pairings.get(b.pairing)!.ballots.push({ id: b.id, submitted: true, prosecutionTotal: b.pTotal, defenseTotal: b.dTotal });
  }
  return calculateOpponentAdjustedV2Standings(
    teams.map((t) => ({ id: t, teamNumber: t, name: null })),
    [...pairings.values()]
  );
}

// ------------------------------------------------------- judge-effect model
// Two-way additive model on per-field team scores:
//   own = mu + alpha_team + beta_judge (+ gamma_side) + e
// alpha is (almost) unpenalized; beta is ridge-shrunk toward 0 with strength
// lambdaJudge (in "observations": a judge with n team-scores keeps roughly
// n / (n + lambda) of its raw deviation). lambdaJudge = Infinity disables the
// judge adjustment (alpha = team mean minus grand mean).
export type JudgeModel = Readonly<{
  alpha: Map<string, number>;
  beta: Map<string, number>;
  side: number; // P minus D, per field
  residualSd: number;
}>;

export function judgeModel(obs: readonly Obs[], lambdaJudge: number, withSide = true): JudgeModel {
  const teams = [...new Set(obs.map((o) => o.team))].sort();
  const judges = [...new Set(obs.map((o) => o.judge))].sort();
  const p = 1 + teams.length + judges.length + (withSide ? 1 : 0);
  const huge = 1e9;
  const penalty = [0, ...teams.map(() => 1e-6), ...judges.map(() => (Number.isFinite(lambdaJudge) ? lambdaJudge : huge)), ...(withSide ? [0] : [])];
  const x = obs.map((o) => {
    const row = new Array(p).fill(0);
    row[0] = 1;
    row[1 + teams.indexOf(o.team)] = 1;
    row[1 + teams.length + judges.indexOf(o.judge)] = 1;
    if (withSide) row[p - 1] = o.side === "P" ? 0.5 : -0.5;
    return row;
  });
  const coef = ridge(x, obs.map((o) => o.own), penalty);
  const alphaRaw = teams.map((_, i) => coef[1 + i]);
  const alphaMean = mean(alphaRaw);
  const betaRaw = judges.map((_, i) => coef[1 + teams.length + i]);
  const betaMean = mean(betaRaw);
  const fitted = x.map((row) => row.reduce((s, v, j) => s + v * coef[j], 0));
  const resid = obs.map((o, i) => o.own - fitted[i]);
  const dof = Math.max(1, obs.length - teams.length - judges.length - 1);
  return {
    alpha: new Map(teams.map((t, i) => [t, alphaRaw[i] - alphaMean])),
    beta: new Map(judges.map((j, i) => [j, betaRaw[i] - betaMean])),
    side: withSide ? coef[p - 1] : 0,
    residualSd: Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / dof),
  };
}

// ------------------------------------------- opponent-adjusted margin rating
// Ridge "Massey" rating on bounded per-ballot margins: m_b = theta_i - theta_j.
// One linear solve, no iteration, no circular dependency. lambda shrinks
// ratings toward 0 (small samples, sparse schedules).
export function masseyRating(obs: readonly Obs[], kappa: number, lambda: number) {
  const teams = [...new Set(obs.map((o) => o.team))].sort();
  const rows: number[][] = [];
  const y: number[] = [];
  for (const o of obs) {
    if (o.side !== "P") continue; // one row per Ballot
    const row = new Array(teams.length).fill(0);
    row[teams.indexOf(o.team)] = 1;
    row[teams.indexOf(o.opp)] = -1;
    rows.push(row);
    y.push(bounded(o.pd, kappa));
  }
  const theta = ridge(rows, y, teams.map(() => lambda));
  const m = mean(theta);
  return new Map(teams.map((t, i) => [t, theta[i] - m]));
}

// v2-style strength of schedule: opponents' Raw W rate excluding head-to-head.
export function strengthOfSchedule(obs: readonly Obs[]) {
  const teams = [...new Set(obs.map((o) => o.team))];
  const sos = new Map<string, number>();
  for (const t of teams) {
    const rates = obs
      .filter((o) => o.team === t)
      .map((o) => {
        const others = obs.filter((x) => x.team === o.opp && x.opp !== t);
        return others.length ? mean(others.map((x) => x.win)) : 0.5;
      });
    sos.set(t, mean(rates));
  }
  return sos;
}

// --------------------------------------------------------------- components
export type Options = Readonly<{
  format: Format;
  kappaMargin: number; // per-field; 2 == v2's 20 in 4v4
  kappaPoints: number; // per-field
  lambdaJudge: number;
  lambdaMassey: number;
  marginMethod: "bounded" | "relative" | "judgeSpread" | "raw";
  pointsMethod: "fixedEffects" | "judgeMean" | "raw";
}>;

export const DEFAULT_OPTIONS: Options = {
  format: "4v4",
  kappaMargin: 2,
  kappaPoints: 0.5,
  lambdaJudge: 4,
  lambdaMassey: 1,
  marginMethod: "bounded",
  pointsMethod: "fixedEffects",
};

export type TeamMetrics = {
  team: string;
  ballots: number;
  W: number; // Official W (Raw W minus All Loss)
  rawWins: number;
  losses: number;
  ties: number;
  points: number; // raw total points
  PD: number; // raw cumulative PD
  winRate: number;
  cW: number; // 2w - 1 in [-1, 1]
  cM: number; // margin component in (-1, 1)
  cJ: number; // judge-adjusted points component in (-1, 1)
  alpha: number; // judge-adjusted points per field vs average
  sos: number;
  theta: number; // opponent-adjusted margin rating
  OAP: number; // v2
  S2: number; // v2 S
};

export function teamMetrics(ballots: readonly BallotRecord[], teams: readonly string[], options: Options): TeamMetrics[] {
  const f = fieldsPerSide(options.format);
  const obs = observations(ballots, options.format);
  const v2 = new Map(v2Standings(ballots, teams).map((s) => [s.teamNumber, s]));
  const model =
    options.pointsMethod === "fixedEffects"
      ? judgeModel(obs, options.lambdaJudge)
      : judgeModel(obs, Infinity, false);
  const sos = strengthOfSchedule(obs);
  const theta = masseyRating(obs, options.kappaMargin, options.lambdaMassey);

  // Judge spread (mean |pd| per judge), shrunk toward the tournament mean.
  const globalSpread = mean(obs.filter((o) => o.side === "P").map((o) => Math.abs(o.pd))) || 1;
  const spread = new Map<string, number>();
  for (const j of new Set(obs.map((o) => o.judge))) {
    const mine = obs.filter((o) => o.judge === j && o.side === "P").map((o) => Math.abs(o.pd));
    const n0 = 4;
    spread.set(j, (mine.reduce((a, b) => a + b, 0) + n0 * globalSpread) / (mine.length + n0));
  }
  // Judge mean level, shrunk toward the grand mean (for the naive method).
  const grand = mean(obs.map((o) => o.own));
  const judgeLevel = new Map<string, number>();
  for (const j of new Set(obs.map((o) => o.judge))) {
    const mine = obs.filter((o) => o.judge === j).map((o) => o.own);
    judgeLevel.set(j, (mine.reduce((a, b) => a + b, 0) + options.lambdaJudge * grand) / (mine.length + options.lambdaJudge));
  }

  return teams.map((team) => {
    const mine = obs.filter((o) => o.team === team);
    const s2 = v2.get(team)!;
    const marginTerms = mine.map((o) => {
      switch (options.marginMethod) {
        case "bounded": return bounded(o.pd, options.kappaMargin);
        case "relative": return bounded((o.pd / ((o.own + o.other) / 2)) * grand, options.kappaMargin);
        case "judgeSpread": return bounded((o.pd / spread.get(o.judge)!) * globalSpread, options.kappaMargin);
        case "raw": return o.pd / 10; // linear, unbounded in principle (|pd| <= 10)
      }
    });
    const alpha =
      options.pointsMethod === "judgeMean"
        ? mean(mine.map((o) => o.own - judgeLevel.get(o.judge)!))
        : model.alpha.get(team) ?? 0;
    const W = s2.rankingWins;
    const winRate = mine.length ? W / mine.length : 0.5;
    return {
      team,
      ballots: mine.length,
      W,
      rawWins: s2.rawWins,
      losses: s2.rawLosses,
      ties: mine.filter((o) => o.win === 0.5).length,
      points: Math.round(mine.reduce((a, o) => a + o.own * f, 0)),
      PD: s2.PD,
      winRate,
      cW: 2 * winRate - 1,
      cM: mean(marginTerms),
      cJ: bounded(alpha, options.kappaPoints),
      alpha,
      sos: sos.get(team) ?? 0.5,
      theta: theta.get(team) ?? 0,
      OAP: s2.OAP,
      S2: s2.S,
    };
  });
}

// ---------------------------------------------------------------- candidates
export type Candidate = Readonly<{
  key: string;
  name: string;
  formula: string;
  lexicographicWins: boolean;
  score: (m: TeamMetrics) => number;
  tieBreak: Array<(m: TeamMetrics) => number>;
}>;

export const weighted = (wW: number, wM: number, wJ: number) => (m: TeamMetrics) => wW * m.cW + wM * m.cM + wJ * m.cJ;

export const CANDIDATES: Candidate[] = [
  {
    key: "V2",
    name: "Baseline v2 (opponent_adjusted_v2)",
    formula: "S = 100W + 20·OAP",
    lexicographicWins: true,
    score: (m) => m.S2,
    tieBreak: [(m) => m.W, (m) => m.OAP, (m) => m.PD],
  },
  {
    key: "A",
    name: "A — Wins + normalized differential",
    formula: "S = 100W + 20·M,  M = mean_b pd_b/(|pd_b|+2), pd per field",
    lexicographicWins: true,
    score: (m) => 100 * m.W + 20 * m.cM,
    tieBreak: [(m) => m.W, (m) => m.cM, (m) => m.PD],
  },
  {
    key: "B",
    name: "B — 65% wins / 25% differential / 10% judge-adjusted points",
    formula: "C = 0.65·(2w−1) + 0.25·M + 0.10·J",
    lexicographicWins: false,
    score: weighted(0.65, 0.25, 0.1),
    tieBreak: [(m) => m.W, (m) => m.cM, (m) => m.PD],
  },
  {
    key: "C",
    name: "C — 50% wins / 30% differential / 20% judge-adjusted points",
    formula: "C = 0.50·(2w−1) + 0.30·M + 0.20·J",
    lexicographicWins: false,
    score: weighted(0.5, 0.3, 0.2),
    tieBreak: [(m) => m.W, (m) => m.cM, (m) => m.PD],
  },
  {
    key: "D",
    name: "D — Wins + opponent-adjusted margin rating (ridge Massey)",
    formula: "S = 100W + 20·clamp(θ, −1, 1),  θ: ridge LS fit of m_b = θ_i − θ_j",
    lexicographicWins: true,
    score: (m) => 100 * m.W + 20 * Math.max(-1, Math.min(1, m.theta)),
    tieBreak: [(m) => m.W, (m) => m.theta, (m) => m.PD],
  },
  {
    key: "E",
    name: "E — Wins + 75% margin / 25% judge-adjusted points (lexicographic)",
    formula: "S = 100W + 20·(0.75·M + 0.25·J)",
    lexicographicWins: true,
    score: (m) => 100 * m.W + 20 * (0.75 * m.cM + 0.25 * m.cJ),
    tieBreak: [(m) => m.W, (m) => m.cM, (m) => m.PD],
  },
];

export const REFERENCES: Candidate[] = [
  { key: "WINS", name: "Wins only (reference)", formula: "W", lexicographicWins: true, score: (m) => m.W, tieBreak: [] },
  { key: "PTS", name: "Raw total points (reference)", formula: "Σ points", lexicographicWins: false, score: (m) => m.points, tieBreak: [] },
  { key: "PD", name: "Raw point differential (reference)", formula: "Σ PD", lexicographicWins: false, score: (m) => m.PD, tieBreak: [] },
];

export type Ranked = { rank: number; metrics: TeamMetrics; score: number; tieNote: string };

export function rankBy(candidate: Candidate, metrics: readonly TeamMetrics[]): Ranked[] {
  const eps = 1e-9;
  const keys = (m: TeamMetrics) => [candidate.score(m), ...candidate.tieBreak.map((f) => f(m))];
  const sorted = [...metrics].sort((a, b) => {
    const ka = keys(a), kb = keys(b);
    for (let i = 0; i < ka.length; i++) if (Math.abs(kb[i] - ka[i]) > eps) return kb[i] - ka[i];
    return Number(a.team) - Number(b.team);
  });
  let rank = 1;
  return sorted.map((m, i) => {
    let tieNote = "";
    if (i > 0) {
      const ka = keys(sorted[i - 1]), kb = keys(m);
      const firstDiff = ka.findIndex((v, j) => Math.abs(v - kb[j]) > eps);
      if (firstDiff === -1) tieNote = "exact tie (shares rank)";
      else {
        rank = i + 1;
        if (firstDiff > 0) tieNote = `separated by tie-break #${firstDiff}`;
      }
    }
    return { rank, metrics: m, score: candidate.score(m), tieNote };
  });
}

export const rankMap = (ranked: readonly Ranked[]) => new Map(ranked.map((r) => [r.metrics.team, r.rank]));

export function kendallTau(a: Map<string, number>, b: Map<string, number>) {
  const teams = [...a.keys()];
  let concordant = 0, discordant = 0;
  for (let i = 0; i < teams.length; i++)
    for (let j = i + 1; j < teams.length; j++) {
      const x = Math.sign(a.get(teams[i])! - a.get(teams[j])!);
      const y = Math.sign(b.get(teams[i])! - b.get(teams[j])!);
      if (x * y > 0) concordant++;
      else if (x * y < 0) discordant++;
    }
  return (concordant - discordant) / ((teams.length * (teams.length - 1)) / 2);
}
