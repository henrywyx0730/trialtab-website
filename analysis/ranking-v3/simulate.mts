// Ranking Engine v3 — Phase 1 simulation study (not NUMT-specific).
//   npx tsx analysis/ranking-v3/simulate.mts [reps] [outputDir]
// Synthetic tournaments with KNOWN team strength. Judge leniency, judge scale,
// and Ballot noise are calibrated to the NUMT 2026 Fall estimates (per side
// total, points): team SD 5.1, single-judge PD noise SD 5.2, shared
// (both-sides) Ballot noise SD 6.4, judge additive leniency SD 8 or 12,
// judge multiplicative scale SD 15%. Each judge scores ~3 Ballots.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { BallotRecord } from "./data";
import { CANDIDATES, DEFAULT_OPTIONS, REFERENCES, type Candidate, type Options, type TeamMetrics, rankBy, teamMetrics, weighted } from "./metrics";

const reps = Number(process.argv[2] ?? 300);
const outputDir = process.argv[3] ?? "analysis/ranking-v3/output";

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => { let u = 0; while (u === 0) u = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next()); };
  return { next, normal };
}

type Scenario = { teams: number; pairing: "random" | "power" | "split"; judgeSd: number };

function simulate(s: Scenario, seed: number) {
  const R = rng(seed);
  const teams = Array.from({ length: s.teams }, (_, i) => String(i + 1));
  const strength = new Map(teams.map((t) => [t, R.normal() * 5.1]));
  const poolSize = Math.ceil(s.teams * 1.4);
  const judges = Array.from({ length: poolSize }, (_, i) => ({ id: `J${i + 1}`, b: R.normal() * s.judgeSd, m: Math.exp(R.normal() * 0.15) }));
  const ballots: BallotRecord[] = [];
  const played = new Map(teams.map((t) => [t, new Set<string>()]));
  const record = new Map(teams.map((t) => [t, { w: 0, pd: 0 }]));
  const groupA = new Set([...teams].sort(() => R.next() - 0.5).slice(0, s.teams / 2));
  for (let round = 1; round <= 4; round++) {
    let order: string[];
    if (s.pairing === "power" && round > 1) order = [...teams].sort((a, b) => record.get(b)!.w - record.get(a)!.w || record.get(b)!.pd - record.get(a)!.pd || R.next() - 0.5);
    else order = [...teams].sort(() => R.next() - 0.5);
    const pairs: Array<[string, string]> = [];
    if (s.pairing === "split") {
      const a = [...groupA].sort(() => R.next() - 0.5), b = teams.filter((t) => !groupA.has(t)).sort(() => R.next() - 0.5);
      // Rotate to avoid rematches where possible.
      for (let i = 0; i < a.length; i++) pairs.push([a[i], b[(i + round) % b.length]]);
    } else {
      const left = [...order];
      while (left.length) {
        const x = left.shift()!;
        let k = left.findIndex((y) => !played.get(x)!.has(y));
        if (k < 0) k = 0;
        const [y] = left.splice(k, 1);
        pairs.push([x, y]);
      }
    }
    const roundJudges = [...judges].sort(() => R.next() - 0.5);
    pairs.forEach(([x, y], i) => {
      const [p, d] = R.next() < 0.5 ? [x, y] : [y, x];
      played.get(p)!.add(d); played.get(d)!.add(p);
      for (const judge of [roundJudges[2 * i], roundJudges[2 * i + 1]]) {
        const shared = R.normal() * 6.4;
        const raw = (t: string) => 65 + strength.get(t)! + shared + R.normal() * 3.65;
        const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(judge.m * (v - 65) + 65 + judge.b)));
        const pTotal = clamp(raw(p)), dTotal = clamp(raw(d));
        ballots.push({ id: `R${round}-${p}v${d}-${judge.id}`, round, pairing: `R${round}-${p}v${d}`, pTeam: p, dTeam: d, judge: judge.id, position: null, pTotal, dTotal, scores: [], pAllLoss: false, dAllLoss: false });
        const rp = record.get(p)!, rd = record.get(d)!;
        rp.pd += pTotal - dTotal; rd.pd += dTotal - pTotal;
        if (pTotal > dTotal) rp.w++; else if (pTotal < dTotal) rd.w++; else { rp.w += 0.5; rd.w += 0.5; }
      }
    });
  }
  return { teams, strength, ballots };
}

const spearman = (a: number[], b: number[]) => {
  const n = a.length; const rank = (xs: number[]) => { const o = xs.map((x, i) => [x, i]).sort((p, q) => q[0] - p[0]); const r = new Array(n); o.forEach(([, i], k) => (r[i] = k + 1)); return r; };
  const ra = rank(a), rb = rank(b); return 1 - (6 * ra.reduce((s, x, i) => s + (x - rb[i]) ** 2, 0)) / (n * (n * n - 1));
};

const variants: Array<{ label: string; options: Options }> = [
  { label: "bounded margin", options: DEFAULT_OPTIONS },
  { label: "relative margin", options: { ...DEFAULT_OPTIONS, marginMethod: "relative" } },
];
// Extra weighted mixes to separate the margin effect from the judge-adjusted points effect.
const mix = (key: string, wW: number, wM: number, wJ: number): Candidate => ({ key, name: key, formula: `${wW}/${wM}/${wJ}`, lexicographicWins: false, score: weighted(wW, wM, wJ), tieBreak: [(m) => m.W, (m) => m.cM, (m) => m.PD] });
const rankings = [...CANDIDATES, ...REFERENCES, mix("W65-M35", 0.65, 0.35, 0), mix("W50-M50", 0.5, 0.5, 0), mix("W50-M30-J20", 0.5, 0.3, 0.2), mix("W50-J50", 0.5, 0, 0.5), mix("M100", 0, 1, 0),
  ...[20, 50, 100, 200].flatMap((K) => [
    { key: `100W+${K}·M`, name: "", formula: "", lexicographicWins: K < 50, score: (m: TeamMetrics) => 100 * m.W + K * m.cM, tieBreak: [(m: TeamMetrics) => m.W, (m: TeamMetrics) => m.PD] },
    { key: `100W+${K}·(M+J)/2`, name: "", formula: "", lexicographicWins: K < 50, score: (m: TeamMetrics) => 100 * m.W + (K * (m.cM + m.cJ)) / 2, tieBreak: [(m: TeamMetrics) => m.W, (m: TeamMetrics) => m.PD] },
  ] as Candidate[])];
const lines: string[] = ["# Simulation study", "", `${reps} synthetic tournaments per scenario, 4 rounds, 2 judges per pairing, ~3 Ballots per judge. Metric: Spearman ρ between the formula's ranking and the TRUE team strength (higher is better), share of tournaments where the formula's top 2 equals the true top 2, and mean absolute rank error of the true top 4.`, ""];
const summary: Record<string, number[]> = {};
for (const scenario of [
  { teams: 10, pairing: "split", judgeSd: 12 },
  { teams: 10, pairing: "random", judgeSd: 12 },
  { teams: 10, pairing: "power", judgeSd: 8 },
  { teams: 16, pairing: "power", judgeSd: 12 },
  { teams: 16, pairing: "power", judgeSd: 8 },
  { teams: 24, pairing: "power", judgeSd: 12 },
] as Scenario[]) {
  for (const variant of variants) {
    const acc = new Map(rankings.map((c) => [c.key, { rho: 0, top2: 0, top4err: 0 }]));
    for (let r = 0; r < reps; r++) {
      const sim = simulate(scenario, 1000 * scenario.teams + 17 * r + (scenario.pairing === "split" ? 1 : scenario.pairing === "random" ? 2 : 3) + scenario.judgeSd);
      const metrics = teamMetrics(sim.ballots, sim.teams, variant.options);
      const truth = sim.teams.map((t) => sim.strength.get(t)!);
      const trueOrder = [...sim.teams].sort((a, b) => sim.strength.get(b)! - sim.strength.get(a)!);
      for (const c of rankings) {
        const ranked = rankBy(c, metrics);
        const rankOf = new Map(ranked.map((x) => [x.metrics.team, x.rank]));
        const a = acc.get(c.key)!;
        a.rho += spearman(sim.teams.map((t) => -rankOf.get(t)!), truth);
        const top2 = new Set(ranked.slice(0, 2).map((x) => x.metrics.team));
        a.top2 += trueOrder.slice(0, 2).every((t) => top2.has(t)) && ranked[2]?.rank !== 2 ? 1 : 0;
        a.top4err += trueOrder.slice(0, 4).reduce((s, t, i) => s + Math.abs(rankOf.get(t)! - (i + 1)), 0) / 4;
      }
    }
    lines.push(`## ${scenario.teams} teams, ${scenario.pairing} pairing, judge leniency SD ${scenario.judgeSd} — ${variant.label}`, "");
    lines.push("| Ranking | Spearman ρ vs truth | Top 2 exactly right | Mean rank error, true top 4 |", "|---|---|---|---|");
    for (const c of rankings) {
      const a = acc.get(c.key)!;
      lines.push(`| ${c.key} | ${(a.rho / reps).toFixed(3)} | ${((100 * a.top2) / reps).toFixed(1)}% | ${(a.top4err / reps).toFixed(2)} |`);
      (summary[`${c.key}|${variant.label}`] ??= []).push(a.rho / reps);
    }
    lines.push("");
  }
}
lines.push("## Mean Spearman ρ across all scenarios", "", "| Ranking | bounded margin | relative margin |", "|---|---|---|");
for (const c of rankings) lines.push(`| ${c.key} | ${(summary[`${c.key}|bounded margin`].reduce((a, b) => a + b, 0) / summary[`${c.key}|bounded margin`].length).toFixed(3)} | ${(summary[`${c.key}|relative margin`].reduce((a, b) => a + b, 0) / summary[`${c.key}|relative margin`].length).toFixed(3)} |`);
mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, "simulation.md"), lines.join("\n") + "\n");
console.log(lines.slice(-12).join("\n"));
