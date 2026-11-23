// Phase 1B — expanded simulation and stress testing (not NUMT-specific).
//   npx tsx analysis/ranking-v3/simulate1b.mts [reps=200] [outputDir]
// Fixed seeds; the scenario list below is the experiment configuration and is
// written to output/simulation1b-config.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Architecture, CALIBRATION_FREE, architectures, computeSignals, rankArchitecture } from "./architectures";
import type { BallotRecord } from "./data";
import { type Format, fieldsPerSide } from "./metrics";

const reps = Number(process.argv[2] ?? 200);
const outputDir = process.argv[3] ?? "analysis/ranking-v3/output";

type Scenario = {
  name: string;
  family: string;
  teams: number;
  format: Format;
  pairing: "power" | "random" | "split" | "pools";
  panel: number; // judge pool size ÷ judges needed per round
  judgeAdd: number; // SD of additive leniency, points per side (per 10 fields)
  judgeScale: number; // SD of log multiplicative scale
  compression: number; // judge compression factor drawn from [1 − compression, 1]
  interaction: number; // SD of judge×team bias, points per side
  assignment: "random" | "lenientToTop" | "lenientToBottom";
};
const BASE: Scenario = { name: "", family: "", teams: 16, format: "4v4", pairing: "power", panel: 1.4, judgeAdd: 8, judgeScale: 0.1, compression: 0, interaction: 0, assignment: "random" };
const S = (name: string, family: string, o: Partial<Scenario>): Scenario => ({ ...BASE, name, family, ...o });
const SCENARIOS: Scenario[] = [
  S("base (16 teams, power, moderate additive)", "baseline", {}),
  S("weak judge effects", "1 weak judges", { judgeAdd: 2, judgeScale: 0.03 }),
  S("strong additive strictness", "2 strong additive", { judgeAdd: 14 }),
  S("multiplicative scale differences", "3 multiplicative", { judgeAdd: 3, judgeScale: 0.3 }),
  S("judge-specific compression", "4 compression", { judgeAdd: 4, compression: 0.65 }),
  S("judge×team interaction bias", "5 interaction", { judgeAdd: 4, interaction: 6 }),
  S("non-random: lenient judges on top pairings", "6 assignment", { judgeAdd: 10, assignment: "lenientToTop" }),
  S("non-random: lenient judges on bottom pairings", "6 assignment", { judgeAdd: 10, assignment: "lenientToBottom" }),
  S("random pairing (well connected)", "7 graph", { pairing: "random" }),
  S("bipartite split (NUMT-like schedule)", "7 graph", { pairing: "split" }),
  S("disconnected pools (never meet)", "7 graph", { pairing: "pools" }),
  S("10 teams", "8 size", { teams: 10 }),
  S("24 teams", "8 size", { teams: 24 }),
  S("small panel (each judge ~4 Ballots)", "9 panel", { panel: 1.0 }),
  S("large panel (each judge ~1.3 Ballots)", "9 panel", { panel: 3.0 }),
  S("6v6 format", "10 format", { format: "6v6" }),
  S("6v6 + strong additive", "10 format", { format: "6v6", judgeAdd: 14 }),
  S("NUMT-like: 10 teams, split, strong additive", "NUMT-like", { teams: 10, pairing: "split", judgeAdd: 12 }),
];

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => { let u = 0; while (u === 0) u = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next()); };
  const shuffle = <T,>(xs: T[]) => { const a2 = [...xs]; for (let i = a2.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a2[i], a2[j]] = [a2[j], a2[i]]; } return a2; };
  return { next, normal, shuffle };
}

type Judge = { id: string; b: number; m: number; c: number; bias: Map<string, number> };
type Slot = { round: number; pairing: string; p: string; d: string; latentP: number; latentD: number };

function tournament(sc: Scenario, seed: number) {
  const R = rng(seed);
  const F = fieldsPerSide(sc.format);
  const teams = Array.from({ length: sc.teams }, (_, i) => String(i + 1));
  const strength = new Map(teams.map((t) => [t, R.normal() * 5.1])); // points per side per 10 fields
  const needed = sc.teams; // 2 judges × T/2 pairings
  const judges: Judge[] = Array.from({ length: Math.ceil(needed * sc.panel) }, (_, i) => ({
    id: `J${i + 1}`, b: R.normal() * sc.judgeAdd, m: Math.exp(R.normal() * sc.judgeScale), c: 1 - R.next() * sc.compression,
    bias: new Map(teams.map((t) => [t, R.normal() * sc.interaction])),
  }));
  const record = new Map(teams.map((t) => [t, { w: 0, pd: 0 }]));
  const played = new Map(teams.map((t) => [t, new Set<string>()]));
  const half = new Set(R.shuffle(teams).slice(0, sc.teams / 2));
  const slots: Array<{ slot: Slot; judge: Judge }> = [];
  const perField = (v: number) => v / 10; // per-side points (10-field scale) → per field
  for (let round = 1; round <= 4; round++) {
    let pairs: Array<[string, string]> = [];
    const greedy = (order: string[]) => { const left = [...order]; const out2: Array<[string, string]> = []; while (left.length > 1) { const x = left.shift()!; let k = left.findIndex((y) => !played.get(x)!.has(y)); if (k < 0) k = 0; out2.push([x, left.splice(k, 1)[0]]); } return out2; };
    const powerOrder = (ts: string[]) => (round === 1 ? R.shuffle(ts) : [...ts].sort((a, b) => record.get(b)!.w - record.get(a)!.w || record.get(b)!.pd - record.get(a)!.pd || R.next() - 0.5));
    if (sc.pairing === "split") { const a = R.shuffle([...half]), b = R.shuffle(teams.filter((t) => !half.has(t))); pairs = a.map((x, i) => [x, b[(i + round) % b.length]] as [string, string]); }
    else if (sc.pairing === "pools") { pairs = [...greedy(powerOrder([...half])), ...greedy(powerOrder(teams.filter((t) => !half.has(t))))]; }
    else if (sc.pairing === "random") pairs = greedy(R.shuffle(teams));
    else pairs = greedy(powerOrder(teams));
    // Judge assignment
    let pool = R.shuffle(judges).slice(0, needed);
    const pairOrder = [...pairs].sort((x, y) => record.get(y[0])!.w + record.get(y[1])!.w - record.get(x[0])!.w - record.get(x[1])!.w);
    if (sc.assignment !== "random") { pool = [...pool].sort((x, y) => (sc.assignment === "lenientToTop" ? y.b - x.b : x.b - y.b)); pairs = pairOrder; }
    pairs.forEach(([x, y], i) => {
      const [p, d] = R.next() < 0.5 ? [x, y] : [y, x];
      played.get(p)!.add(d); played.get(d)!.add(p);
      for (const judge of [pool[2 * i], pool[2 * i + 1]]) {
        const shared = R.normal() * 6.4;
        const sideSd = 3.65 * Math.sqrt(10 / F);
        const slot: Slot = { round, pairing: `R${round}-${p}v${d}`, p, d, latentP: 6.5 + perField(strength.get(p)! + shared) + perField(R.normal() * sideSd), latentD: 6.5 + perField(strength.get(d)! + shared) + perField(R.normal() * sideSd) };
        slots.push({ slot, judge });
        const { pTotal, dTotal } = score(slot, judge, F);
        const rp = record.get(p)!, rd = record.get(d)!;
        rp.pd += pTotal - dTotal; rd.pd += dTotal - pTotal;
        if (pTotal > dTotal) rp.w++; else if (pTotal < dTotal) rd.w++; else { rp.w += 0.5; rd.w += 0.5; }
      }
    });
  }
  return { teams, strength, judges, slots, F };
}

function score(slot: Slot, j: Judge, F: number) {
  const judged = (latent: number, team: string) => 6.5 + j.c * j.m * (latent - 6.5) + j.b / 10 + j.bias.get(team)! / 10;
  const clamp = (v: number) => Math.max(0, Math.min(10 * F, Math.round(F * v)));
  return { pTotal: clamp(judged(slot.latentP, slot.p)), dTotal: clamp(judged(slot.latentD, slot.d)) };
}
const toBallots = (slots: Array<{ slot: Slot; judge: Judge }>, F: number): BallotRecord[] =>
  slots.map(({ slot, judge }) => { const { pTotal, dTotal } = score(slot, judge, F); return { id: `${slot.pairing}-${judge.id}`, round: slot.round, pairing: slot.pairing, pTeam: slot.p, dTeam: slot.d, judge: judge.id, position: null, pTotal, dTotal, scores: [], pAllLoss: false, dAllLoss: false }; });

const CALS = ["cross:λ4", "robustHuber", "locationScale"];
const ARCHS: Architecture[] = (() => {
  const cross = architectures("cross:λ4");
  const pick = (cal: string, keys: string[]) => architectures(cal).filter((a) => keys.some((k) => a.key.startsWith(k)));
  return [...cross, ...pick("robustHuber", ["J-B:φ0.5", "C:K50"]), ...pick("locationScale", ["J-B:φ0.5", "C:K50"]), ...CALIBRATION_FREE];
})();

const spearmanRank = (rankOf: Map<string, number>, strength: Map<string, number>, teams: string[]) => {
  const truth = [...teams].sort((a, b) => strength.get(b)! - strength.get(a)!);
  const tr = new Map(truth.map((t, i) => [t, i + 1]));
  const n = teams.length; const mr = (n + 1) / 2;
  let c = 0, va = 0, vb = 0;
  for (const t of teams) { const a = rankOf.get(t)! - mr, b = tr.get(t)! - mr; c += a * b; va += a * a; vb += b * b; }
  return { rho: c / Math.sqrt(va * vb), tr };
};
const ranksFor = (a: Architecture, ballots: BallotRecord[], teams: string[], format: Format, cache: Map<BallotRecord[], ReturnType<typeof computeSignals>>) => {
  let sig = cache.get(ballots); if (!sig) { sig = computeSignals(ballots, teams, format, CALS); cache.set(ballots, sig); }
  return new Map(rankArchitecture(a, sig).map((r) => [r.s.team, r.rank]));
};

type Acc = { rho: number[]; top4: number[]; disp: number[]; assign: number[]; anomaly: number[]; inflate: number[]; permissive: number[]; mono: number };
const results: Array<{ scenario: Scenario; acc: Map<string, Acc> }> = [];
const started = Date.now();
SCENARIOS.forEach((sc, si) => {
  const acc = new Map(ARCHS.map((a) => [a.key, { rho: [], top4: [], disp: [], assign: [], anomaly: [], inflate: [], permissive: [], mono: 0 } as Acc]));
  for (let r = 0; r < reps; r++) {
    const seed = 100003 * (si + 1) + 7919 * r;
    const T = tournament(sc, seed);
    const R = rng(seed ^ 0x5bd1e995);
    const ballots = toBallots(T.slots, T.F);
    // Perturbation 1: re-draw the judge assignment of one round (same performances).
    const round = 1 + Math.floor(R.next() * 4);
    const roundJudges = R.shuffle(T.slots.filter((x) => x.slot.round === round).map((x) => x.judge));
    let k = 0;
    const reassigned = toBallots(T.slots.map((x) => (x.slot.round === round ? { slot: x.slot, judge: roundJudges[k++] } : x)), T.F);
    // Perturbation 2: one anomalous Ballot (one side scored at 40% of its total).
    const ai = Math.floor(R.next() * ballots.length);
    const anomalous = ballots.map((b, i) => (i === ai ? { ...b, pTotal: Math.round(b.pTotal * 0.4) } : b));
    // Perturbation 3: one judge inflates one weak team (+1.5 per field, every Ballot that judge gave it).
    const weak = [...T.teams].sort((a, b) => T.strength.get(a)! - T.strength.get(b)!)[Math.floor(R.next() * (T.teams.length / 2))];
    const theirJudges = ballots.filter((b) => b.pTeam === weak || b.dTeam === weak).map((b) => b.judge);
    const biased = theirJudges[Math.floor(R.next() * theirJudges.length)];
    const inflated = ballots.map((b) => (b.judge !== biased ? b : b.pTeam === weak ? { ...b, pTotal: b.pTotal + Math.round(1.5 * T.F) } : b.dTeam === weak ? { ...b, dTotal: b.dTotal + Math.round(1.5 * T.F) } : b));
    // Perturbation 4: the weak team draws permissive judges (both sides +1 per field on all its Ballots, new judge ids).
    const permissive = ballots.map((b) => (b.pTeam === weak || b.dTeam === weak ? { ...b, judge: `${b.judge}*`, pTotal: b.pTotal + T.F, dTotal: b.dTotal + T.F } : b));
    // Perturbation 5: monotonicity, +1 point for a random team on a random Ballot.
    const mi = Math.floor(R.next() * ballots.length);
    const monoSide = R.next() < 0.5 ? "P" : "D";
    const monoTeam = monoSide === "P" ? ballots[mi].pTeam : ballots[mi].dTeam;
    const plusOne = ballots.map((b, i) => (i === mi ? (monoSide === "P" ? { ...b, pTotal: b.pTotal + 1 } : { ...b, dTotal: b.dTotal + 1 }) : b));
    const cache = new Map();
    for (const a of ARCHS) {
      const base = ranksFor(a, ballots, T.teams, sc.format, cache);
      const { rho, tr } = spearmanRank(base, T.strength, T.teams);
      const x = acc.get(a.key)!;
      x.rho.push(rho);
      // Top 4 is exactly four teams (ties broken by team number).
      const predTop = new Set([...T.teams].sort((u, v) => base.get(u)! - base.get(v)! || Number(u) - Number(v)).slice(0, 4)); const trueTop = T.teams.filter((t) => tr.get(t)! <= 4);
      x.top4.push(trueTop.filter((t) => predTop.has(t)).length / 4);
      x.disp.push(T.teams.reduce((s, t) => s + Math.abs(base.get(t)! - tr.get(t)!), 0) / T.teams.length);
      const meanShift = (m: Map<string, number>) => T.teams.reduce((s, t) => s + Math.abs(m.get(t)! - base.get(t)!), 0) / T.teams.length;
      x.assign.push(meanShift(ranksFor(a, reassigned, T.teams, sc.format, cache)));
      x.anomaly.push(meanShift(ranksFor(a, anomalous, T.teams, sc.format, cache)));
      x.inflate.push(base.get(weak)! - ranksFor(a, inflated, T.teams, sc.format, cache).get(weak)!);
      x.permissive.push(base.get(weak)! - ranksFor(a, permissive, T.teams, sc.format, cache).get(weak)!);
      if (ranksFor(a, plusOne, T.teams, sc.format, cache).get(monoTeam)! > base.get(monoTeam)!) x.mono++;
    }
  }
  results.push({ scenario: sc, acc });
  process.stderr.write(`scenario ${si + 1}/${SCENARIOS.length} done (${((Date.now() - started) / 1000).toFixed(0)}s)\n`);
});

// ------------------------------------------------------------------ report
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const ci = (xs: number[]) => { const m = mean(xs); const s = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)); return 1.96 * s / Math.sqrt(xs.length); };
const fmt = (xs: number[], d = 3) => `${mean(xs).toFixed(d)} ± ${ci(xs).toFixed(d)}`;
const lines: string[] = ["# Phase 1B simulation and stress tests", "", `${reps} tournaments per scenario; 4 rounds; 2 judges per pairing; seeds 100003·(scenario+1) + 7919·rep. Intervals are 95% (±1.96·SE). Paired differences compare each architecture with v2 on the same tournaments.`, ""];
const keys = ARCHS.map((a) => a.key);
for (const { scenario, acc } of results) {
  lines.push(`## ${scenario.name}  _(family: ${scenario.family})_`, "");
  lines.push("| Architecture | ρ vs truth | Δρ vs v2 (paired) | Top-4 accuracy | Mean rank displacement | Rank shift: judge re-assignment | Rank shift: one anomalous Ballot | Weak team's gain from a biased judge (+1.5/field) | Gain from permissive judges | Monotonicity violations |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");
  const v2 = acc.get("V2")!;
  for (const k of keys) {
    const x = acc.get(k)!;
    const d = x.rho.map((v, i) => v - v2.rho[i]);
    lines.push(`| ${k} | ${fmt(x.rho)} | ${k === "V2" ? "—" : fmt(d)} | ${fmt(x.top4)} | ${fmt(x.disp, 2)} | ${fmt(x.assign, 2)} | ${fmt(x.anomaly, 2)} | ${fmt(x.inflate, 2)} | ${fmt(x.permissive, 2)} | ${x.mono} |`);
  }
  lines.push("");
}
// Cross-family summary: paired Δρ vs v2 per scenario
lines.push("## Summary: paired Δρ vs v2 by scenario (positive = better recovery of true strength)", "");
lines.push(`| Architecture | ${results.map((r) => r.scenario.name.split(" (")[0]).join(" | ")} | Scenarios significantly better / worse |`);
lines.push(`|---|${results.map(() => "---").join("|")}|---|`);
for (const k of keys.filter((x) => x !== "V2")) {
  let better = 0, worse = 0;
  const cells = results.map(({ acc }) => { const d = acc.get(k)!.rho.map((v, i) => v - acc.get("V2")!.rho[i]); const m = mean(d), c = ci(d); if (m - c > 0) better++; if (m + c < 0) worse++; return `${m >= 0 ? "+" : ""}${m.toFixed(3)}${m - c > 0 ? "▲" : m + c < 0 ? "▼" : ""}`; });
  lines.push(`| ${k} | ${cells.join(" | ")} | ${better} / ${worse} |`);
}
lines.push("", "▲ / ▼: 95% interval of the paired difference excludes zero.", "");
mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, "simulation1b.md"), lines.join("\n") + "\n");
writeFileSync(join(outputDir, "simulation1b-config.json"), JSON.stringify({ reps, base: BASE, scenarios: SCENARIOS, architectures: ARCHS.map((a) => ({ key: a.key, option: a.option, formula: a.formula, winsDominant: a.winsDominant })), calibrations: CALS }, null, 2));
console.log(`wrote ${join(outputDir, "simulation1b.md")} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
