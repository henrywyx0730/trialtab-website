// Phase 1B — architectural options and the four ways judge-calibrated scoring
// (J) could be used. Analysis only.
//
// Shared signals per team (per-field units, F = fields per side):
//   W      Official W (Raw W − All Loss), exactly as v2
//   OAP    v2 opponent-adjusted performance (constant 20, production-identical)
//   OAPF   same with field-count-adjusted constant 2F (identical to OAP in 4v4)
//   J      bounded calibrated scoring level  a / (|a| + κJ),  κJ = 0.5 per field
//   OAQ    opponent-adjusted calibrated quality: per Ballot
//            q_b = ½·m_b + ½·c_b/(|c_b| + κJ),  c_b = own_b − μ − β_judge
//          weighted by v2's opponent factor (sign of q_b), averaged per Ballot
//   θ      ridge-Massey margin rating (Phase 1 candidate D)
import type { BallotRecord } from "./data";
import { CALIBRATIONS, type Calibration } from "./calibration";
import { type Format, bounded, fieldsPerSide, masseyRating, observations } from "./metrics";
import { v2Param } from "./v2param";

export const KAPPA_J = 0.5;

export type Signals = {
  team: string;
  W: number;
  ballots: number;
  points: number;
  PD: number;
  OAP: number;
  OAPF: number;
  meanMargin: number;
  sos: number;
  theta: number;
  softW: number; // Σ_b [0.75·win_b + 0.25·(½ + ½·m_b)] − All Loss
  J: Record<string, number>;
  OAQ: Record<string, number>;
};

export function computeSignals(ballots: readonly BallotRecord[], teams: readonly string[], format: Format, calibrations: readonly string[]): Signals[] {
  const F = fieldsPerSide(format);
  const v2 = new Map(v2Param(ballots, teams, 20).map((s) => [s.team, s]));
  const v2f = new Map(v2Param(ballots, teams, 2 * F).map((s) => [s.team, s]));
  const obs = observations(ballots, format);
  const theta = masseyRating(obs, 2, 1);
  const fits = new Map<string, Calibration>(calibrations.map((c) => [c, CALIBRATIONS[c](obs)]));
  // v2 opponent win rate excluding head-to-head (float; used only for OAQ weights)
  const rate = (self: string, opp: string) => {
    const others = obs.filter((o) => o.team === opp && o.opp !== self);
    return others.length ? others.reduce((s, o) => s + o.win, 0) / others.length : 0.5;
  };
  return teams.map((team) => {
    const mine = obs.filter((o) => o.team === team);
    const base = v2.get(team)!;
    const J: Record<string, number> = {}, OAQ: Record<string, number> = {};
    for (const [name, fit] of fits) {
      J[name] = bounded(fit.a.get(team) ?? 0, KAPPA_J);
      OAQ[name] = mine.length
        ? mine.reduce((s, o) => {
            const c = o.own - fit.mu - (fit.beta.get(o.judge) ?? 0);
            const q = 0.5 * bounded(o.pd, 2) + 0.5 * bounded(c, KAPPA_J);
            const r = rate(team, o.opp);
            const factor = q >= 0 ? (0.5 + r) / 1.5 : (1.5 - r) / 1.5;
            return s + q * factor;
          }, 0) / mine.length
        : 0;
    }
    const softW = mine.reduce((s, o) => s + 0.75 * o.win + 0.25 * (0.5 + 0.5 * bounded(o.pd, 2)), 0) - base.allLoss;
    return {
      team, W: base.W, ballots: base.ballots, points: Math.round(mine.reduce((s, o) => s + o.own * F, 0)), PD: base.PD,
      OAP: base.OAP, OAPF: v2f.get(team)!.OAP, meanMargin: base.meanMargin, sos: base.sos, theta: theta.get(team) ?? 0, softW, J, OAQ,
    };
  });
}

export type Architecture = Readonly<{
  key: string;
  option: "baseline" | "A" | "B" | "C" | "diagnostic" | "reference";
  formula: string;
  winsDominant: boolean; // true: no scoring term can overturn ½ Official W
  score: (s: Signals) => number;
  tieBreak: Array<(s: Signals) => number>;
}>;

const tbV2 = [(s: Signals) => s.W, (s: Signals) => s.OAP, (s: Signals) => s.PD];

export function architectures(cal: string): Architecture[] {
  return [
    { key: "V2", option: "baseline", formula: "100W + 20·OAP", winsDominant: true, score: (s) => 100 * s.W + 20 * s.OAP, tieBreak: tbV2 },
    { key: "A:V2F", option: "A", formula: "100W + 20·OAP(c = 2F)", winsDominant: true, score: (s) => 100 * s.W + 20 * s.OAPF, tieBreak: [(s) => s.W, (s) => s.OAPF, (s) => s.PD] },
    { key: `J-A:tiebreak[${cal}]`, option: "B", formula: "order S, W, OAP, J, PD", winsDominant: true, score: (s) => 100 * s.W + 20 * s.OAP, tieBreak: [(s) => s.W, (s) => s.OAP, (s) => s.J[cal], (s) => s.PD] },
    ...[0.25, 0.5].map((phi): Architecture => ({ key: `J-B:φ${phi}[${cal}]`, option: "B", formula: `100W + 20·(${1 - phi}·OAP + ${phi}·J)`, winsDominant: true, score: (s) => 100 * s.W + 20 * ((1 - phi) * s.OAP + phi * s.J[cal]), tieBreak: [(s) => s.W, (s) => s.OAP, (s) => s.PD] })),
    { key: `J-C:OAQ[${cal}]`, option: "B", formula: "100W + 20·OAQ", winsDominant: true, score: (s) => 100 * s.W + 20 * s.OAQ[cal], tieBreak: [(s) => s.W, (s) => s.OAQ[cal], (s) => s.PD] },
    ...[25, 50, 100].map((K): Architecture => ({ key: `C:K${K}[${cal}]`, option: "C", formula: `100W + 20·OAP + ${K}·J`, winsDominant: false, score: (s) => 100 * s.W + 20 * s.OAP + K * s.J[cal], tieBreak: tbV2 })),
  ];
}

export const CALIBRATION_FREE: Architecture[] = [
  { key: "C:softWins", option: "C", formula: "100·Σ[¾·win + ¼·(½+½m)] − 100·AllLoss + 20·OAP", winsDominant: false, score: (s) => 100 * s.softW + 20 * s.OAP, tieBreak: tbV2 },
  { key: "Massey", option: "reference", formula: "100W + 20·clamp(θ)", winsDominant: true, score: (s) => 100 * s.W + 20 * Math.max(-1, Math.min(1, s.theta)), tieBreak: [(s) => s.W, (s) => s.theta, (s) => s.PD] },
  { key: "WINS", option: "reference", formula: "W", winsDominant: true, score: (s) => s.W, tieBreak: [] },
  { key: "PTS", option: "reference", formula: "Σ points", winsDominant: false, score: (s) => s.points, tieBreak: [] },
];

export type RankedRow = { rank: number; s: Signals };
export function rankArchitecture(a: Architecture, signals: readonly Signals[]): RankedRow[] {
  const keys = (s: Signals) => [a.score(s), ...a.tieBreak.map((f) => f(s))];
  const sorted = [...signals].sort((x, y) => { const kx = keys(x), ky = keys(y); for (let i = 0; i < kx.length; i++) if (Math.abs(ky[i] - kx[i]) > 1e-9) return ky[i] - kx[i]; return Number(x.team) - Number(y.team); });
  let rank = 1;
  return sorted.map((s, i) => {
    if (i > 0) { const kp = keys(sorted[i - 1]), k = keys(s); if (kp.some((v, j) => Math.abs(v - k[j]) > 1e-9)) rank = i + 1; }
    return { rank, s };
  });
}

// Pairs ranked below a team they weakly dominate on (W, OAP, J) with one strict.
export function paretoViolations(rows: readonly RankedRow[], cal: string) {
  let n = 0;
  for (const x of rows) for (const y of rows) {
    const ge = x.s.W >= y.s.W && x.s.OAP >= y.s.OAP && x.s.J[cal] >= y.s.J[cal];
    const gt = x.s.W > y.s.W || x.s.OAP > y.s.OAP || x.s.J[cal] > y.s.J[cal];
    if (ge && gt && x.rank > y.rank) n++;
  }
  return n;
}
