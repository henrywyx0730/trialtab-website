// B2 confirmatory simulation (protocol: docs/ranking/ranking-engine-v3-b2-simulation-protocol.md).
// Analysis only; imports nothing that writes anywhere except output/b2/.
//
//   npx tsx analysis/ranking-v3/simulate2-b2.mts smoke              # schedule invariants + timing, no metrics
//   npx tsx analysis/ranking-v3/simulate2-b2.mts run <family> [reps] # raw per-tournament results → output/b2/<family>.json
//   npx tsx analysis/ranking-v3/simulate2-b2.mts report             # aggregate → output/simulation2-b2.md
//
// The script refuses to run unless the protocol file still has the frozen hash.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type Architecture, CALIBRATION_FREE, architectures, computeSignals, rankArchitecture } from "./architectures";
import type { BallotRecord } from "./data";
import { type Format, fieldsPerSide } from "./metrics";

const PROTOCOL = "docs/ranking/ranking-engine-v3-b2-simulation-protocol.md";
const FROZEN_SHA256 = "638f8e67754cfc37a97f07e02ef24203ee900675f3e967924e51e21510f19e4f";
const OUT = "analysis/ranking-v3/output";
const RAW = join(OUT, "b2");
const DEFAULT_REPS = 2000;

const protocolHash = createHash("sha256").update(readFileSync(PROTOCOL)).digest("hex");
if (protocolHash !== FROZEN_SHA256) throw new Error(`protocol changed after freezing: ${protocolHash}`);

// ------------------------------------------------------------------ families
type Family = {
  key: string;
  primary: boolean;
  label: string;
  teams: number;
  format: Format;
  pairing: "latin" | "rankMatched";
  groups: "random" | "imbalanced";
  defenseAdvantage: number; // points per side (10-field scale)
  panel: number;
  judgeAdd: number;
  judgeScale: number;
  compression: number;
  interaction: number;
  assignment: "random" | "lenientToTop" | "lenientToBottom";
};
const BASE: Omit<Family, "key" | "primary" | "label"> = {
  teams: 10, format: "4v4", pairing: "latin", groups: "random", defenseAdvantage: 0,
  panel: 1.4, judgeAdd: 8, judgeScale: 0.1, compression: 0, interaction: 0, assignment: "random",
};
const F_ = (key: string, primary: boolean, label: string, o: Partial<Family>): Family => ({ ...BASE, key, primary, label, ...o });
export const FAMILIES: Family[] = [
  F_("P1", true, "10 teams, latin (NUMT as observed)", {}),
  F_("P2", true, "10 teams, latin, strong additive judges", { judgeAdd: 12 }),
  F_("P3", true, "10 teams, rank-matched", { pairing: "rankMatched" }),
  F_("P4", true, "16 teams, latin", { teams: 16 }),
  F_("P5", true, "16 teams, rank-matched", { teams: 16, pairing: "rankMatched" }),
  F_("P6", true, "10 teams, latin, imbalanced groups", { groups: "imbalanced" }),
  F_("P7", true, "10 teams, latin, Defense advantage 3", { defenseAdvantage: 3 }),
  F_("S1", false, "weak judges", { judgeAdd: 2, judgeScale: 0.03 }),
  F_("S2", false, "multiplicative judge scale", { judgeAdd: 3, judgeScale: 0.3 }),
  F_("S3", false, "judge compression", { judgeAdd: 4, compression: 0.65 }),
  F_("S4", false, "judge×team interaction", { judgeAdd: 4, interaction: 6 }),
  F_("S5", false, "lenient judges on top pairings", { judgeAdd: 10, assignment: "lenientToTop" }),
  F_("S6", false, "lenient judges on bottom pairings", { judgeAdd: 10, assignment: "lenientToBottom" }),
  F_("S7", false, "small judge panel", { panel: 1.0 }),
  F_("S8", false, "large judge panel", { panel: 3.0 }),
  F_("S9", false, "12 teams", { teams: 12 }),
  F_("S10", false, "6v6 format (informational)", { format: "6v6" }),
];

// ------------------------------------------------------------------ randomness
const seedOf = (family: string, rep: number) =>
  createHash("sha256").update(`trialtab-ranking-v3|b2-confirmatory|2026-11-22|${family}|${rep}`).digest().readUInt32BE(0);
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => { let u = 0; while (u === 0) u = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next()); };
  const shuffle = <T,>(xs: readonly T[]) => { const b = [...xs]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
  return { next, normal, shuffle };
}

// Minimum-cost perfect assignment (Hungarian algorithm); returns column per row.
function hungarian(cost: number[][]): number[] {
  const n = cost.length, INF = 1e18;
  const u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0;
    const minv = new Array(n + 1).fill(INF), used = new Array(n + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let delta = INF, j1 = 0;
      for (let j = 1; j <= n; j++) if (!used[j]) {
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out = new Array(n);
  for (let j = 1; j <= n; j++) if (p[j]) out[p[j] - 1] = j - 1;
  return out;
}

// ------------------------------------------------------------------ tournament
type Judge = { id: string; b: number; m: number; c: number; bias: Map<string, number> };
type Slot = { round: number; pairing: string; p: string; d: string; latentP: number; latentD: number };
const ROUNDS = 4;

function tournament(fam: Family, seed: number) {
  const R = rng(seed);
  const F = fieldsPerSide(fam.format);
  const teams = Array.from({ length: fam.teams }, (_, i) => String(i + 1));
  const strength = new Map(teams.map((t) => [t, R.normal() * 5.1]));
  const m = fam.teams / 2;
  const groupA = fam.groups === "imbalanced"
    ? [...teams].map((t) => [t, strength.get(t)! + R.normal() * 5.1] as const).sort((x, y) => y[1] - x[1]).slice(0, m).map(([t]) => t)
    : R.shuffle(teams).slice(0, m);
  const inA = new Set(groupA);
  const groupB = teams.filter((t) => !inA.has(t));
  const needed = fam.teams; // 2 judges per pairing
  const judges: Judge[] = Array.from({ length: Math.ceil(needed * fam.panel) }, (_, i) => ({
    id: `J${i + 1}`, b: R.normal() * fam.judgeAdd, m: Math.exp(R.normal() * fam.judgeScale), c: 1 - R.next() * fam.compression,
    bias: new Map(teams.map((t) => [t, R.normal() * fam.interaction])),
  }));
  const record = new Map(teams.map((t) => [t, { w: 0, pd: 0 }]));
  const played = new Map(teams.map((t) => [t, new Set<string>()]));
  const perField = (x: number) => x / 10;
  // Latin schedule, drawn before Round 1: A[i] meets B[(i + shift_r) mod m].
  const pa = R.shuffle(groupA), pb = R.shuffle(groupB);
  const shifts = R.shuffle(Array.from({ length: m }, (_, i) => i)).slice(0, ROUNDS);
  const slots: Array<{ slot: Slot; judge: Judge }> = [];
  for (let round = 1; round <= ROUNDS; round++) {
    let pairs: Array<[string, string]>; // [A team, B team]
    if (fam.pairing === "latin" || round === 1) {
      pairs = pa.map((a, i) => [a, pb[(i + shifts[round - 1]) % m]]);
    } else {
      const order = (g: string[]) => R.shuffle(g).sort((x, y) => record.get(y)!.w - record.get(x)!.w || record.get(y)!.pd - record.get(x)!.pd);
      const oa = order(groupA), ob = order(groupB);
      const cost = oa.map((a, i) => ob.map((b, j) => (played.get(a)!.has(b) ? 1e6 : Math.abs(i - j))));
      const col = hungarian(cost);
      pairs = oa.map((a, i) => [a, ob[col[i]]]);
      if (pairs.some(([a, b]) => played.get(a)!.has(b))) throw new Error("no rematch-free assignment");
    }
    let pool = R.shuffle(judges).slice(0, needed);
    if (fam.assignment !== "random") {
      pool = [...pool].sort((x, y) => (fam.assignment === "lenientToTop" ? y.b - x.b : x.b - y.b));
      pairs = [...pairs].sort((x, y) => record.get(y[0])!.w + record.get(y[1])!.w - record.get(x[0])!.w - record.get(x[1])!.w);
    }
    const roundSlots: Array<{ slot: Slot; judge: Judge }> = [];
    pairs.forEach(([a, b], i) => {
      // Strict alternation: group A is Prosecution in odd rounds.
      const [p, d] = round % 2 === 1 ? [a, b] : [b, a];
      played.get(p)!.add(d); played.get(d)!.add(p);
      for (const judge of [pool[2 * i], pool[2 * i + 1]]) {
        const shared = R.normal() * 6.4;
        const sideSd = 3.65 * Math.sqrt(10 / F);
        const slot: Slot = {
          round, pairing: `R${round}-${p}v${d}`, p, d,
          latentP: 6.5 + perField(strength.get(p)! + shared) + perField(R.normal() * sideSd),
          latentD: 6.5 + perField(strength.get(d)! + shared + fam.defenseAdvantage) + perField(R.normal() * sideSd),
        };
        roundSlots.push({ slot, judge });
      }
    });
    // Standings update after the whole round (pairing of the next round sees complete results).
    for (const x of roundSlots) {
      const { pTotal, dTotal } = score(x.slot, x.judge, F);
      const rp = record.get(x.slot.p)!, rd = record.get(x.slot.d)!;
      rp.pd += pTotal - dTotal; rd.pd += dTotal - pTotal;
      if (pTotal > dTotal) rp.w++; else if (pTotal < dTotal) rd.w++; else { rp.w += 0.5; rd.w += 0.5; }
    }
    slots.push(...roundSlots);
  }
  return { teams, strength, groupA, slots, F };
}

function score(slot: Slot, j: Judge, F: number) {
  const judged = (latent: number, team: string) => 6.5 + j.c * j.m * (latent - 6.5) + j.b / 10 + j.bias.get(team)! / 10;
  const clamp = (x: number) => Math.max(0, Math.min(10 * F, Math.round(F * x)));
  return { pTotal: clamp(judged(slot.latentP, slot.p)), dTotal: clamp(judged(slot.latentD, slot.d)) };
}
const toBallots = (slots: Array<{ slot: Slot; judge: Judge }>, F: number): BallotRecord[] =>
  slots.map(({ slot, judge }) => {
    const { pTotal, dTotal } = score(slot, judge, F);
    return { id: `${slot.pairing}-${judge.id}`, round: slot.round, pairing: slot.pairing, pTeam: slot.p, dTeam: slot.d, judge: judge.id, position: null, pTotal, dTotal, scores: [], pAllLoss: false, dAllLoss: false };
  });

// ------------------------------------------------------------------ methods
const V2 = architectures("none").find((a) => a.key === "V2")!;
const B2 = CALIBRATION_FREE.find((a) => a.key === "Massey")!;
const METHODS: Architecture[] = [V2, B2];

function smokeCheck(fam: Family, T: ReturnType<typeof tournament>) {
  const inA = new Set(T.groupA);
  const met = new Map(T.teams.map((t) => [t, new Set<string>()]));
  for (let round = 1; round <= ROUNDS; round++) {
    const pairings = new Map<string, Slot>();
    for (const { slot } of T.slots.filter((x) => x.slot.round === round)) pairings.set(slot.pairing, slot);
    const seen = new Set<string>();
    for (const s of pairings.values()) {
      if (inA.has(s.p) === inA.has(s.d)) throw new Error(`${fam.key}: same-group pairing`);
      if (inA.has(s.p) !== (round % 2 === 1)) throw new Error(`${fam.key}: alternation broken`);
      if (met.get(s.p)!.has(s.d)) throw new Error(`${fam.key}: rematch`);
      met.get(s.p)!.add(s.d); met.get(s.d)!.add(s.p);
      for (const t of [s.p, s.d]) { if (seen.has(t)) throw new Error(`${fam.key}: team twice in a round`); seen.add(t); }
    }
    if (seen.size !== T.teams.length) throw new Error(`${fam.key}: team missing in round ${round}`);
    if (T.slots.filter((x) => x.slot.round === round).length !== T.teams.length) throw new Error(`${fam.key}: not 2 judges per pairing`);
  }
}

// One tournament → one raw record (all paired on identical Ballots).
function evaluate(fam: Family, rep: number) {
  const seed = seedOf(fam.key, rep);
  const T = tournament(fam, seed);
  const R = rng(seed ^ 0x5bd1e995);
  const ballots = toBallots(T.slots, T.F);
  // Guardrail perturbations (as Phase 1B).
  const round = 1 + Math.floor(R.next() * ROUNDS);
  const roundJudges = R.shuffle(T.slots.filter((x) => x.slot.round === round).map((x) => x.judge));
  let k = 0;
  const reassigned = toBallots(T.slots.map((x) => (x.slot.round === round ? { slot: x.slot, judge: roundJudges[k++] } : x)), T.F);
  const ai = Math.floor(R.next() * ballots.length);
  const anomalous = ballots.map((b, i) => (i === ai ? { ...b, pTotal: Math.round(b.pTotal * 0.4) } : b));
  const weak = [...T.teams].sort((a, b) => T.strength.get(a)! - T.strength.get(b)!)[Math.floor(R.next() * (T.teams.length / 2))];
  const theirJudges = ballots.filter((b) => b.pTeam === weak || b.dTeam === weak).map((b) => b.judge);
  const biased = theirJudges[Math.floor(R.next() * theirJudges.length)];
  const inflated = ballots.map((b) => (b.judge !== biased ? b : b.pTeam === weak ? { ...b, pTotal: b.pTotal + Math.round(1.5 * T.F) } : b.dTeam === weak ? { ...b, dTotal: b.dTotal + Math.round(1.5 * T.F) } : b));
  const permissive = ballots.map((b) => (b.pTeam === weak || b.dTeam === weak ? { ...b, judge: `${b.judge}*`, pTotal: b.pTotal + T.F, dTotal: b.dTotal + T.F } : b));
  const mi = Math.floor(R.next() * ballots.length);
  const monoP = R.next() < 0.5;
  const monoTeam = monoP ? ballots[mi].pTeam : ballots[mi].dTeam;
  const plusOne = ballots.map((b, i) => (i === mi ? (monoP ? { ...b, pTotal: b.pTotal + 1 } : { ...b, dTotal: b.dTotal + 1 }) : b));

  const cache = new Map<BallotRecord[], ReturnType<typeof computeSignals>>();
  const sig = (bs: BallotRecord[]) => { let s = cache.get(bs); if (!s) { s = computeSignals(bs, T.teams, fam.format, []); cache.set(bs, s); } return s; };
  const ranks = (a: Architecture, bs: BallotRecord[]) => new Map(rankArchitecture(a, sig(bs)).map((r) => [r.s.team, r.rank]));

  const W = new Map(sig(ballots).map((s) => [s.team, s.W]));
  const str = T.strength;
  const truthOrder = [...T.teams].sort((a, b) => str.get(b)! - str.get(a)!);
  const trueRank = new Map(truthOrder.map((t, i) => [t, i + 1]));
  const trueTop = (n: number) => new Set(truthOrder.slice(0, n));
  const topOf = (rank: Map<string, number>, n: number) => [...T.teams].sort((u, v) => rank.get(u)! - rank.get(v)! || Number(u) - Number(v)).slice(0, n);
  const hit = (rank: Map<string, number>, n: number) => topOf(rank, n).filter((t) => trueTop(n).has(t)).length / n;
  const oracle = new Map([...T.teams].sort((a, b) => W.get(b)! - W.get(a)! || str.get(b)! - str.get(a)!).map((t, i) => [t, i + 1]));
  const byW = [...T.teams].sort((a, b) => W.get(b)! - W.get(a)!);
  const boundaryTie = W.get(byW[1]) === W.get(byW[2]) ? 1 : 0;
  let pairs = 0;
  for (let i = 0; i < T.teams.length; i++) for (let j = i + 1; j < T.teams.length; j++) if (W.get(T.teams[i]) === W.get(T.teams[j])) pairs++;
  const rho = (rank: Map<string, number>) => {
    const n = T.teams.length, mr = (n + 1) / 2; let c = 0, va = 0, vb = 0;
    for (const t of T.teams) { const a = rank.get(t)! - mr, b = trueRank.get(t)! - mr; c += a * b; va += a * a; vb += b * b; }
    return c / Math.sqrt(va * vb);
  };
  const out: Record<string, number> = { pairs, boundaryTie, oracleTop2: hit(oracle, 2), oracleTop1: hit(oracle, 1) };
  for (const a of METHODS) {
    const key = a === V2 ? "v2" : "b2";
    const base = ranks(a, ballots);
    let correct = 0;
    for (let i = 0; i < T.teams.length; i++) for (let j = i + 1; j < T.teams.length; j++) {
      const x = T.teams[i], y = T.teams[j];
      if (W.get(x) !== W.get(y)) continue;
      const rx = base.get(x)!, ry = base.get(y)!;
      correct += rx === ry ? 0.5 : (rx < ry) === (str.get(x)! > str.get(y)!) ? 1 : 0;
    }
    let winsDom = 0;
    for (const x of T.teams) for (const y of T.teams) if (W.get(x)! > W.get(y)! && base.get(x)! >= base.get(y)!) winsDom++;
    const shift = (mm: Map<string, number>) => T.teams.reduce((s, t) => s + Math.abs(mm.get(t)! - base.get(t)!), 0) / T.teams.length;
    out[`${key}Correct`] = correct;
    out[`${key}Top2`] = hit(base, 2);
    out[`${key}Top1`] = hit(base, 1);
    out[`${key}Rho`] = rho(base);
    out[`${key}Assign`] = shift(ranks(a, reassigned));
    out[`${key}Anomaly`] = shift(ranks(a, anomalous));
    out[`${key}Inflate`] = base.get(weak)! - ranks(a, inflated).get(weak)!;
    out[`${key}Permissive`] = base.get(weak)! - ranks(a, permissive).get(weak)!;
    out[`${key}Mono`] = ranks(a, plusOne).get(monoTeam)! > base.get(monoTeam)! ? 1 : 0;
    out[`${key}WinsDom`] = winsDom;
  }
  // Descriptive only (added after the first run; not part of the decision rule):
  // how often the two methods would publish different standings.
  const rv = ranks(V2, ballots), rb = ranks(B2, ballots);
  const sameSet = (x: string[], y: string[]) => x.every((t) => y.includes(t));
  out.anyDiffer = T.teams.some((t) => rv.get(t) !== rb.get(t)) ? 1 : 0;
  out.top2Differ = sameSet(topOf(rv, 2), topOf(rb, 2)) ? 0 : 1;
  out.top1Differ = topOf(rv, 1)[0] === topOf(rb, 1)[0] ? 0 : 1;
  out.teamsMoved = T.teams.filter((t) => rv.get(t) !== rb.get(t)).length;
  return { T, out };
}

// ------------------------------------------------------------------ statistics
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]) => sum(xs) / xs.length;
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1)); };
const Phi = (z: number) => { // standard normal CDF (Abramowitz–Stegun 7.1.26 via erf)
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
};
type Est = { est: number; se: number };
const pairedMean = (d: number[]): Est => ({ est: mean(d), se: sd(d) / Math.sqrt(d.length) });
// Ratio estimator Σd / Σn with linearized standard error.
const ratio = (d: number[], n: number[]): Est => {
  const D = sum(d) / sum(n), nbar = mean(n);
  const r = d.map((x, i) => x - D * n[i]);
  return { est: D, se: sd(r) / (Math.sqrt(d.length) * nbar) };
};
const lo = (e: Est) => e.est - 1.96 * e.se, hi = (e: Est) => e.est + 1.96 * e.se;
const pct = (x: number, d = 2) => `${(100 * x).toFixed(d)}`;
const ci = (e: Est, scale = 100, d = 2) => `${(scale * e.est).toFixed(d)} [${(scale * lo(e)).toFixed(d)}, ${(scale * hi(e)).toFixed(d)}]`;
// Holm step-down on one-sided p-values; returns which nulls are rejected.
function holm(ps: number[], alpha: number) {
  const order = ps.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const rejected = new Array(ps.length).fill(false);
  for (let k = 0; k < order.length; k++) { if (order[k][0] <= alpha / (order.length - k)) rejected[order[k][1]] = true; else break; }
  return rejected;
}

// ------------------------------------------------------------------ commands
type Raw = { family: string; reps: number; protocolSha256: string; codeSha256: string; rows: Record<string, number>[] };
const codeHash = createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex");
const [, , command, arg1, arg2] = process.argv;

if (command === "smoke") {
  const started = Date.now();
  for (const fam of FAMILIES) for (let rep = 0; rep < 25; rep++) smokeCheck(fam, tournament(fam, seedOf(`smoke-${fam.key}`, rep)));
  // Timing only: evaluate a few tournaments on smoke seeds and discard the results.
  const t0 = Date.now();
  for (let rep = 0; rep < 10; rep++) evaluate({ ...FAMILIES[0], key: "smoke-timing" }, rep);
  console.log(`smoke OK: schedule invariants hold for ${FAMILIES.length} families × 25 tournaments (${Date.now() - started} ms); ~${((Date.now() - t0) / 10).toFixed(0)} ms per evaluated tournament`);
} else if (command === "run") {
  const fam = FAMILIES.find((f) => f.key === arg1);
  if (!fam) throw new Error(`unknown family ${arg1}`);
  const reps = Number(arg2 ?? DEFAULT_REPS);
  const rows: Record<string, number>[] = [];
  for (let rep = 0; rep < reps; rep++) rows.push(evaluate(fam, rep).out);
  mkdirSync(RAW, { recursive: true });
  const raw: Raw = { family: fam.key, reps, protocolSha256: protocolHash, codeSha256: codeHash, rows };
  writeFileSync(join(RAW, `${fam.key}.json`), JSON.stringify(raw));
  console.log(`${fam.key} done (${reps})`);
} else if (command === "report") {
  const raws = new Map<string, Raw>(readdirSync(RAW).filter((f) => f.endsWith(".json")).map((f) => { const r = JSON.parse(readFileSync(join(RAW, f), "utf8")) as Raw; return [r.family, r]; }));
  for (const fam of FAMILIES) {
    const r = raws.get(fam.key);
    if (!r) throw new Error(`missing family ${fam.key}`);
    if (r.reps !== DEFAULT_REPS) throw new Error(`${fam.key}: ${r.reps} reps, protocol requires ${DEFAULT_REPS}`);
    if (r.protocolSha256 !== FROZEN_SHA256 || r.codeSha256 !== codeHash) throw new Error(`${fam.key}: produced by a different protocol or code version`);
  }
  const col = (rows: Record<string, number>[], k: string) => rows.map((x) => x[k]);
  const diff = (rows: Record<string, number>[], k: string) => rows.map((x) => x[`b2${k}`] - x[`v2${k}`]);
  const m1 = (rows: Record<string, number>[]) => ratio(rows.map((x) => x.b2Correct - x.v2Correct), col(rows, "pairs"));
  const acc = (rows: Record<string, number>[], who: "v2" | "b2") => sum(col(rows, `${who}Correct`)) / sum(col(rows, "pairs"));
  const MARGIN = -0.01;
  const pNonInf = (e: Est) => 1 - Phi((e.est - MARGIN) / e.se);
  const lines: string[] = [
    "# B2 confirmatory simulation: results",
    "",
    `Protocol: \`${PROTOCOL}\`, SHA-256 \`${FROZEN_SHA256}\` (verified at run time).`,
    `Code: \`analysis/ranking-v3/simulate2-b2.mts\`, SHA-256 \`${codeHash}\`.`,
    `${DEFAULT_REPS} tournaments per family, ${FAMILIES.length} families, ${DEFAULT_REPS * FAMILIES.length} tournaments in total. Intervals are 95%. Differences are B2 − v2 on identical Ballots.`,
    "",
    "## Per family",
    "",
    "| Family | Equal-W pairs per tournament | Final boundary inside an equal-W group | M1 v2 | M1 B2 | M1 Δ (pp) | Share of attainable gain | M2 v2 | M2 B2 | M2 Δ (pp) | M2 oracle | Top-1 Δ (pp) | ρ Δ (×100) |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  const famRows = FAMILIES.map((fam) => ({ fam, rows: raws.get(fam.key)!.rows }));
  for (const { fam, rows } of famRows) {
    const v = acc(rows, "v2"), b = acc(rows, "b2");
    lines.push(`| ${fam.key} ${fam.label} | ${mean(col(rows, "pairs")).toFixed(2)} | ${pct(mean(col(rows, "boundaryTie")), 1)}% | ${pct(v, 1)}% | ${pct(b, 1)}% | ${ci(m1(rows))} | ${pct((b - v) / (1 - v), 1)}% | ${pct(mean(col(rows, "v2Top2")), 1)}% | ${pct(mean(col(rows, "b2Top2")), 1)}% | ${ci(pairedMean(diff(rows, "Top2")))} | ${pct(mean(col(rows, "oracleTop2")), 1)}% | ${ci(pairedMean(diff(rows, "Top1")))} | ${ci(pairedMean(diff(rows, "Rho")))} |`);
  }
  lines.push("", "## Guardrails per family (B2 − v2; lower is better)", "", "| Family | Judge re-draw shift | One anomalous Ballot shift | Biased-judge gain | Permissive-judge gain | Monotonicity violations v2 / B2 | Wins-dominance violations v2 / B2 |", "|---|---|---|---|---|---|---|");
  for (const { fam, rows } of famRows) {
    lines.push(`| ${fam.key} | ${ci(pairedMean(diff(rows, "Assign")), 1, 3)} | ${ci(pairedMean(diff(rows, "Anomaly")), 1, 3)} | ${ci(pairedMean(diff(rows, "Inflate")), 1, 3)} | ${ci(pairedMean(diff(rows, "Permissive")), 1, 3)} | ${sum(col(rows, "v2Mono"))} / ${sum(col(rows, "b2Mono"))} | ${sum(col(rows, "v2WinsDom"))} / ${sum(col(rows, "b2WinsDom"))} |`);
  }
  // Decision rule (protocol §6), primary families only.
  const primary = famRows.filter((x) => x.fam.primary);
  const pooled = primary.flatMap((x) => x.rows);
  const pooledM1 = m1(pooled);
  const c1 = lo(pooledM1) > 0 && pooledM1.est >= 0.02;
  const m1Fam = primary.map((x) => m1(x.rows));
  const m2Fam = primary.map((x) => pairedMean(diff(x.rows, "Top2")));
  const c2Rej = holm(m1Fam.map(pNonInf), 0.025);
  const c3Rej = holm(m2Fam.map(pNonInf), 0.025);
  const guards = ["Assign", "Anomaly", "Inflate", "Permissive"].map((g) => ({ g, e: pairedMean(diff(pooled, g)) }));
  const violations = famRows.reduce((s, x) => s + sum(col(x.rows, "b2Mono")) + sum(col(x.rows, "b2WinsDom")), 0);
  const c4 = guards.every(({ e }) => hi(e) <= 0.1) && violations === 0;
  const c2 = c2Rej.every(Boolean), c3 = c3Rej.every(Boolean);
  const verdict = c1 && c2 && c3 && c4 ? "SUPPORTED FOR ADOPTION" : !c1 && hi(pooledM1) >= 0.02 && c2 && c3 && c4 ? "INCONCLUSIVE" : "NOT SUPPORTED";
  lines.push(
    "", "## Decision rule (protocol §6, primary families P1–P7)", "",
    `Pooled primary M1: v2 ${pct(acc(pooled, "v2"), 2)}%, B2 ${pct(acc(pooled, "b2"), 2)}%, Δ ${ci(pooledM1)} pp; share of attainable gain ${pct((acc(pooled, "b2") - acc(pooled, "v2")) / (1 - acc(pooled, "v2")), 1)}%.`,
    "",
    "| Condition | Result | Detail |", "|---|---|---|",
    `| 1. Superiority: lower bound > 0 and Δ ≥ +2.0 pp | ${c1 ? "PASS" : "FAIL"} | Δ ${ci(pooledM1)} pp |`,
    `| 2. M1 non-inferior (−1.0 pp) in every primary family, Holm | ${c2 ? "PASS" : "FAIL"} | ${primary.map((x, i) => `${x.fam.key} ${c2Rej[i] ? "✓" : "✗"} (p=${pNonInf(m1Fam[i]).toExponential(1)})`).join("; ")} |`,
    `| 3. M2 non-inferior (−1.0 pp) in every primary family, Holm | ${c3 ? "PASS" : "FAIL"} | ${primary.map((x, i) => `${x.fam.key} ${c3Rej[i] ? "✓" : "✗"} (Δ ${(100 * m2Fam[i].est).toFixed(2)}, p=${pNonInf(m2Fam[i]).toExponential(1)})`).join("; ")} |`,
    `| 4. Guardrails: upper bound ≤ +0.10 places; 0 violations | ${c4 ? "PASS" : "FAIL"} | ${guards.map(({ g, e }) => `${g} ${ci(e, 1, 3)}`).join("; ")}; B2 violations ${violations} |`,
    "", `**Verdict under the frozen rule: ${verdict}.** Adoption remains the owner's decision.`, "",
    "## Descriptive: how often published standings would differ", "",
    "_Added after the first run, at the analyst's initiative; not part of the frozen decision rule._", "",
    "| Family | Any rank differs | Teams whose rank differs (mean, when any differs) | Finalist pair differs | First place differs | Net extra correct finalists per 100 tournaments |",
    "|---|---|---|---|---|---|",
    ...famRows.map(({ fam, rows }) => {
      const moved = rows.filter((x) => x.anyDiffer);
      return `| ${fam.key} | ${pct(mean(col(rows, "anyDiffer")), 1)}% | ${moved.length ? mean(col(moved, "teamsMoved")).toFixed(2) : "—"} | ${pct(mean(col(rows, "top2Differ")), 1)}% | ${pct(mean(col(rows, "top1Differ")), 1)}% | ${(100 * 2 * mean(diff(rows, "Top2"))).toFixed(2)} |`;
    }),
    "",
  );
  writeFileSync(join(OUT, "simulation2-b2.md"), lines.join("\n") + "\n");
  writeFileSync(join(OUT, "simulation2-b2-config.json"), JSON.stringify({ protocolSha256: FROZEN_SHA256, codeSha256: codeHash, reps: DEFAULT_REPS, rounds: ROUNDS, families: FAMILIES, methods: METHODS.map((a) => ({ key: a.key, formula: a.formula })) }, null, 2));
  console.log(`wrote ${join(OUT, "simulation2-b2.md")} — verdict: ${verdict}`);
} else {
  console.error("usage: simulate2-b2.mts smoke | run <family> [reps] | report");
  process.exit(2);
}
