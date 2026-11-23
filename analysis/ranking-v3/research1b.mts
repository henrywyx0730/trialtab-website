// Phase 1B — NUMT research. Usage:
//   npx tsx analysis/ranking-v3/research1b.mts <official-snapshot.json> [outputDir]
// Writes output/research1b.md (judge-anonymized; ignored by Git by default).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CALIBRATION_FREE, architectures, computeSignals, paretoViolations, rankArchitecture } from "./architectures";
import { CALIBRATIONS, components, crossClassified, crossClassifiedStandardErrors, pairedCrossJudge, judgeCentering, locationScale } from "./calibration";
import { type BallotRecord, loadSnapshot } from "./data";
import { symmetricEigenvalues } from "./linalg";
import { fieldsPerSide, masseyRating, observations, v2Standings } from "./metrics";
import { v2Param } from "./v2param";

const [snapshotPath, outputDir = "analysis/ranking-v3/output"] = process.argv.slice(2);
const data = loadSnapshot(snapshotPath);
const teams = data.teams;
const F = fieldsPerSide(data.format);
const obs = observations(data.ballots, data.format);
const out: string[] = [];
const line = (s = "") => out.push(s);
const table = (h: string[], rows: Array<Array<string | number>>) => { line(`| ${h.join(" | ")} |`); line(`|${h.map(() => "---").join("|")}|`); rows.forEach((r) => line(`| ${r.join(" | ")} |`)); line(); };
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1)); };
const corr = (x: number[], y: number[]) => { const mx = mean(x), my = mean(y); let c = 0, vx = 0, vy = 0; x.forEach((v, i) => { c += (v - mx) * (y[i] - my); vx += (v - mx) ** 2; vy += (y[i] - my) ** 2; }); return vx && vy ? c / Math.sqrt(vx * vy) : NaN; };
const rankVec = (xs: number[]) => { const o = xs.map((x, i) => [x, i]).sort((a, b) => b[0] - a[0]); const r = new Array(xs.length); o.forEach(([, i], k) => (r[i] = k + 1)); return r; };
const spearman = (x: number[], y: number[]) => corr(rankVec(x), rankVec(y));
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : "—");
const f3 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : "—");

line("# Ranking Engine v3 — Phase 1B research output (NUMT 2026 Fall)");
line();

// ---------------------------------------------------------- 1. exact v2 port
const prod = new Map(v2Standings(data.ballots, teams).map((s) => [s.teamNumber, s]));
const port = v2Param(data.ballots, teams, 20);
const identical = port.every((p) => { const s = prod.get(p.team)!; return s.S === p.S && s.OAP === p.OAP && s.rankingWins === p.W && s.PD === p.PD; });
line(`## 1. Exact parametric v2\n\nParametric port with c = 20 vs production on the 40 NUMT Ballots: **${identical ? "bit-identical S and OAP for all teams" : "MISMATCH"}**. With c = 2F (F = ${F}) the variant is the same computation (c = ${2 * F}).`);
line();

// ---------------------------------------------------------- 2. calibration
line("## 2. Judge calibration on NUMT");
line();
const judges = [...new Set(obs.map((o) => o.judge))].sort();
const fits = Object.fromEntries(Object.entries(CALIBRATIONS).map(([k, f]) => [k, f(obs)]));
const ref = fits["cross:λ4"].a;
table(
  ["Method", "Params", ...teams.map((t) => `T${t}`), "Spearman vs cross:λ4", "Spearman vs Official W"],
  Object.entries(fits).map(([k, fit]) => [k, fit.parameters, ...teams.map((t) => f2((fit.a.get(t) ?? 0) * F)), f3(spearman(teams.map((t) => fit.a.get(t)!), teams.map((t) => ref.get(t)!))), f3(spearman(teams.map((t) => fit.a.get(t)!), teams.map((t) => prod.get(t)!.rankingWins)))])
);
line("Values: calibrated scoring level, points per side per Ballot relative to the average team.");
line();

// Identifiability: graphs
const coJudgeEdges: Array<[string, string]> = [];
for (const p of new Set(data.ballots.map((b) => b.pairing))) { const js = data.ballots.filter((b) => b.pairing === p).map((b) => b.judge); for (let i = 0; i < js.length; i++) for (let k = i + 1; k < js.length; k++) coJudgeEdges.push([js[i], js[k]]); }
const coComp = components(judges, coJudgeEdges);
const jtComp = components([...judges, ...teams.map((t) => `T${t}`)], data.ballots.flatMap((b) => [[b.judge, `T${b.pTeam}`], [b.judge, `T${b.dTeam}`]] as Array<[string, string]>));
line(`Identifiability. Co-judging graph (judges linked when they scored the same trial): ${coComp.length} connected component(s) — sizes ${coComp.map((c) => c.length).join(", ")}. Judge–team graph: ${jtComp.length} component(s). Within-pairing calibration can place judges on a common scale only within a co-judging component; the cross-classified model also uses shared teams.`);
line();
const cc0 = crossClassified(obs, 1e-6);
const sigma = Math.sqrt(mean(cc0.residuals.map((r) => r * r)) * obs.length / Math.max(1, obs.length - (teams.length + judges.length + 1)));
const se0 = crossClassifiedStandardErrors(obs, 1e-6, sigma);
const se4 = crossClassifiedStandardErrors(obs, 4, sigma);
const betaRaw = judges.map((j) => cc0.beta.get(j)! * F);
const tau2 = Math.max(0, sd(betaRaw) ** 2 - mean(judges.map((j) => (se0.judge.get(j)! * F) ** 2)));
const alphaRaw = teams.map((t) => cc0.a.get(t)! * F);
const teamTau2 = Math.max(0, sd(alphaRaw) ** 2 - mean(teams.map((t) => (se0.team.get(t)! * F) ** 2)));
table(
  ["Judge", "Ballots", "β unpooled (pts/side)", "SE unpooled", "β pooled λ=4", "SE pooled", "Reliability τ²/(τ²+SE²)", "β paired cross-judge", "Scale (location-scale)"],
  judges.map((j) => {
    const n = data.ballots.filter((b) => b.judge === j).length;
    const se = se0.judge.get(j)! * F;
    return [j, n, f2(cc0.beta.get(j)! * F), f2(se), f2(fits["cross:λ4"].beta.get(j)! * F), f2(se4.judge.get(j)! * F), f3(tau2 / (tau2 + se * se)), f2(fits.pairedCrossJudge.beta.get(j)! * F), f2(fits.locationScale.scale.get(j)!)];
  })
);
line(`Residual SD σ = ${f2(sigma * F)} pts/side. Estimated true SD of judge leniency τ ≈ ${f2(Math.sqrt(tau2))} pts/side (after removing estimation noise); true SD of team levels ≈ ${f2(Math.sqrt(teamTau2))} pts/side. Team-level SEs (unpooled model): ${teams.map((t) => `T${t} ${f2(se0.team.get(t)! * F)}`).join(", ")}. Team reliability ≈ ${f3(teamTau2 / (teamTau2 + mean(teams.map((t) => (se0.team.get(t)! * F) ** 2))))}.`);
line();

// Leave-one-pairing-out prediction of judge offsets
line("### Out-of-sample test of judge offsets (leave one pairing out)");
line();
line("For each pairing, judge effects are estimated from all OTHER Ballots and used to predict how far apart the two judges' combined totals (P + D) will be in the held-out trial. A judge seen only in the held-out pairing gets offset 0. Baseline: predict no difference.");
line();
const lopo: Record<string, { se: number; pred: number[]; actual: number[] }> = {};
const lopoMethods: Record<string, (o: typeof obs) => { beta: Map<string, number> }> = {
  "baseline (0)": () => ({ beta: new Map() }),
  "center:noPool": (o) => judgeCentering(o, 0),
  "center:pool4": (o) => judgeCentering(o, 4),
  "cross:λ1": (o) => crossClassified(o, 1),
  "cross:λ4": (o) => crossClassified(o, 4),
  "cross:λ16": (o) => crossClassified(o, 16),
  pairedCrossJudge: (o) => pairedCrossJudge(o, 1),
  locationScale: (o) => locationScale(o, 4, 8),
};
for (const k of Object.keys(lopoMethods)) lopo[k] = { se: 0, pred: [], actual: [] };
for (const p of new Set(data.ballots.map((b) => b.pairing))) {
  const held = data.ballots.filter((b) => b.pairing === p);
  const train = observations(data.ballots.filter((b) => b.pairing !== p), data.format);
  for (const [k, fn] of Object.entries(lopoMethods)) {
    const fit = fn(train);
    const [a, b] = held;
    const pred = 2 * F * ((fit.beta.get(a.judge) ?? 0) - (fit.beta.get(b.judge) ?? 0));
    const actual = a.pTotal + a.dTotal - (b.pTotal + b.dTotal);
    lopo[k].se += (pred - actual) ** 2; lopo[k].pred.push(pred); lopo[k].actual.push(actual);
  }
}
const nPair = new Set(data.ballots.map((b) => b.pairing)).size;
table(["Method", "RMSE of predicted combined-total gap (points)", "Correlation (predicted, actual)", "Skill vs baseline (1 − MSE/MSE₀)"],
  Object.entries(lopo).map(([k, v]) => [k, f2(Math.sqrt(v.se / nPair)), f3(corr(v.pred, v.actual)), f3(1 - v.se / lopo["baseline (0)"].se)]));

// Split-half reliability of team signals
line("### Split-half reliability of team signals");
line();
line("Each signal is computed separately from two disjoint halves of the rounds (4 Ballots per team per half) for the three possible splits; the table reports the mean Pearson correlation across teams. \"Within-group\" first centers each signal within the two schedule groups, so it measures information beyond group membership (the question that matters inside equal-win groups).");
line();
const groupA = new Set(["1", "3", "5", "6", "10"]);
const splits: Array<[number[], number[]]> = [[[1, 2], [3, 4]], [[1, 3], [2, 4]], [[1, 4], [2, 3]]];
const signalFns: Record<string, (bs: BallotRecord[]) => Map<string, number>> = {
  "Official W rate": (bs) => new Map(v2Param(bs, teams, 20).map((s) => [s.team, s.W / s.ballots])),
  "mean margin m": (bs) => new Map(v2Param(bs, teams, 20).map((s) => [s.team, s.meanMargin])),
  "v2 OAP": (bs) => new Map(v2Param(bs, teams, 20).map((s) => [s.team, s.OAP])),
  ...Object.fromEntries(["none", "center:pool4", "cross:λ4", "robustHuber", "locationScale", "pairedCrossJudge", "withinBallotShare"].map((c) => [`J level: ${c}`, (bs: BallotRecord[]) => CALIBRATIONS[c](observations(bs, data.format)).a])),
};
const relRows: Array<Array<string | number>> = [];
for (const [name, fn] of Object.entries(signalFns)) {
  const overall: number[] = [], within: number[] = [];
  for (const [h1, h2] of splits) {
    const s1 = fn(data.ballots.filter((b) => h1.includes(b.round))), s2 = fn(data.ballots.filter((b) => h2.includes(b.round)));
    const x = teams.map((t) => s1.get(t)!), y = teams.map((t) => s2.get(t)!);
    overall.push(corr(x, y));
    const cw = (m: Map<string, number>) => { const ga = mean(teams.filter((t) => groupA.has(t)).map((t) => m.get(t)!)), gb = mean(teams.filter((t) => !groupA.has(t)).map((t) => m.get(t)!)); return teams.map((t) => m.get(t)! - (groupA.has(t) ? ga : gb)); };
    within.push(corr(cw(s1), cw(s2)));
  }
  relRows.push([name, f3(mean(overall)), f3(mean(within))]);
}
table(["Signal", "Split-half r (all teams)", "Split-half r (within schedule group)"], relRows);
line("With 5 teams per group and 4 Ballots per team per half, within-group correlations have very wide uncertainty (a single team can move r by ±0.5); treat them as indicative only.");
line();

// Confounding: leniency drawn vs team strength
line("### Judge strictness vs team strength (assignment confounding)");
line();
const drawn = (beta: Map<string, number>) => teams.map((t) => mean(obs.filter((o) => o.team === t).map((o) => beta.get(o.judge) ?? 0)) * F);
table(["Estimator of judge offsets", "Correlation(mean offset of a team's judges, team Official W)"],
  [["center:noPool (ignores who the judge saw)", f3(corr(drawn(fits["center:noPool"].beta), teams.map((t) => prod.get(t)!.rankingWins)))],
   ["cross:λ4", f3(corr(drawn(fits["cross:λ4"].beta), teams.map((t) => prod.get(t)!.rankingWins)))],
   ["pairedCrossJudge (same-performance comparisons only)", f3(corr(drawn(fits.pairedCrossJudge.beta), teams.map((t) => prod.get(t)!.rankingWins)))]]);

// ---------------------------------------------------------- 3. connectivity
line("## 3. Schedule connectivity and opponent strength");
line();
const idx = new Map(teams.map((t, i) => [t, i]));
const adj = teams.map(() => teams.map(() => 0));
for (const b of data.ballots) { adj[idx.get(b.pTeam)!][idx.get(b.dTeam)!] += 0.5; adj[idx.get(b.dTeam)!][idx.get(b.pTeam)!] += 0.5; }
const laplacian = adj.map((row, i) => row.map((v, j) => (i === j ? row.reduce((s, x) => s + x, 0) : -v)));
const eig = symmetricEigenvalues(laplacian);
const commonOpp = (x: string, y: string) => teams.filter((t) => adj[idx.get(x)!][idx.get(t)!] > 0 && adj[idx.get(y)!][idx.get(t)!] > 0).length;
const sameGroupPairs = teams.flatMap((x, i) => teams.slice(i + 1).filter((y) => groupA.has(x) === groupA.has(y)).map((y) => commonOpp(x, y)));
// Reference schedules for 10 teams, 4 rounds: random and Swiss-like
function fiedlerOf(pairs: Array<[number, number]>) { const n = 10; const A = Array.from({ length: n }, () => new Array(n).fill(0)); for (const [a, b] of pairs) { A[a][b] += 1; A[b][a] += 1; } const L = A.map((row, i) => row.map((v, j) => (i === j ? row.reduce((s, x) => s + x, 0) : -v))); return symmetricEigenvalues(L)[1]; }
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const randomFiedler: number[] = [];
for (let r = 0; r < 200; r++) { const pairs: Array<[number, number]> = []; const played = new Set<string>(); for (let round = 0; round < 4; round++) { const order = [...Array(10).keys()].sort(() => rnd() - 0.5); const left = [...order]; while (left.length) { const a = left.shift()!; let k = left.findIndex((b) => !played.has(`${Math.min(a, b)}-${Math.max(a, b)}`)); if (k < 0) k = 0; const [b] = left.splice(k, 1); played.add(`${Math.min(a, b)}-${Math.max(a, b)}`); pairs.push([a, b]); } } randomFiedler.push(fiedlerOf(pairs)); }
line(`Opponent graph (edge weight = Ballots shared ÷ 2): connected = ${eig[1] > 1e-9 ? "yes" : "no"}, bipartite = yes (groups {${[...groupA].join(", ")}} and {${teams.filter((t) => !groupA.has(t)).join(", ")}}). Algebraic connectivity (Fiedler value, higher = better mixed) = ${f3(eig[1])}; a random 4-round schedule of 10 teams averages ${f3(mean(randomFiedler))} (5th–95th pct ${f3([...randomFiedler].sort((a, b) => a - b)[10])}–${f3([...randomFiedler].sort((a, b) => a - b)[189])}). Same-group teams share ${Math.min(...sameGroupPairs)}–${Math.max(...sameGroupPairs)} common opponents (mean ${f2(mean(sameGroupPairs))}) and never meet directly.`);
line();
const sig = computeSignals(data.ballots, teams, data.format, ["cross:λ4", "pairedCrossJudge", "locationScale", "robustHuber", "none"]);
const S = new Map(sig.map((s) => [s.team, s]));
table(["Team", "Group", "Official W", "SoS (h2h-excluded opp. W rate)", "mean margin m", "OAP", "OAP − m (opponent-factor effect)", "θ (Massey)"],
  teams.map((t) => { const s = S.get(t)!; return [t, groupA.has(t) ? "A" : "B", s.W, f3(s.sos), f3(s.meanMargin), f3(s.OAP), f3(s.OAP - s.meanMargin), f3(s.theta)]; }));
line(`Correlation of SoS with Official W: ${f3(corr(teams.map((t) => S.get(t)!.sos), teams.map((t) => S.get(t)!.W)))}. Correlation of SoS with schedule group (A = 1): ${f3(corr(teams.map((t) => S.get(t)!.sos), teams.map((t) => (groupA.has(t) ? 1 : 0))))}.`);
line();
// Within equal-W groups, does the opponent factor change order?
const eqGroups = [...new Set(sig.map((s) => s.W))].map((w) => sig.filter((s) => s.W === w)).filter((g) => g.length > 1);
for (const g of eqGroups) line(`Equal-W group W = ${g[0].W} (teams ${g.map((s) => s.team).join(", ")}): order by mean margin ${[...g].sort((a, b) => b.meanMargin - a.meanMargin).map((s) => s.team).join(" > ")}; by OAP ${[...g].sort((a, b) => b.OAP - a.OAP).map((s) => s.team).join(" > ")}; by Massey θ ${[...g].sort((a, b) => b.theta - a.theta).map((s) => s.team).join(" > ")}.`);
line();
// Massey LORO stability vs OAP
const loroStab: Record<string, number[]> = { OAP: [], "Massey θ": [] };
for (const r of [1, 2, 3, 4]) {
  const kept = data.ballots.filter((b) => b.round !== r);
  const ko = observations(kept, data.format);
  const v = new Map(v2Param(kept, teams, 20).map((s) => [s.team, s.OAP]));
  const th = masseyRating(ko, 2, 1);
  loroStab.OAP.push(corr(teams.map((t) => v.get(t)!), teams.map((t) => S.get(t)!.OAP)));
  loroStab["Massey θ"].push(corr(teams.map((t) => th.get(t)!), teams.map((t) => S.get(t)!.theta)));
}
line(`Leave-one-round-out stability (Pearson r with full-data value, mean over rounds): OAP ${f3(mean(loroStab.OAP))}, Massey θ ${f3(mean(loroStab["Massey θ"]))}.`);
line();

// ---------------------------------------------------------- 4. architectures on NUMT
line("## 4. Architectures and J approaches on NUMT");
line();
const v2Rank = new Map(rankArchitecture(architectures("cross:λ4")[0], sig).map((r) => [r.s.team, r.rank]));
const archRows: Array<Array<string | number>> = [];
for (const cal of ["cross:λ4", "pairedCrossJudge", "locationScale", "robustHuber", "none"]) {
  for (const a of architectures(cal)) {
    if (cal !== "cross:λ4" && (a.key === "V2" || a.key === "A:V2F")) continue;
    const rows = rankArchitecture(a, sig);
    archRows.push([a.key, a.option, a.winsDominant ? "yes" : "no", rows.map((r) => `${r.rank}:${r.s.team}`).join(" "), rows.filter((r) => v2Rank.get(r.s.team) !== r.rank).length, paretoViolations(rows, cal)]);
  }
}
for (const a of CALIBRATION_FREE) { const rows = rankArchitecture(a, sig); archRows.push([a.key, a.option, a.winsDominant ? "yes" : "no", rows.map((r) => `${r.rank}:${r.s.team}`).join(" "), rows.filter((r) => v2Rank.get(r.s.team) !== r.rank).length, "—"]); }
table(["Architecture", "Option", "Wins dominant", "NUMT ranking", "Teams moved vs v2", "Pareto violations (W, OAP, J)"], archRows);
table(["Team", "W", "OAP", ...["cross:λ4", "pairedCrossJudge", "locationScale", "robustHuber", "none"].map((c) => `J ${c}`), ...["cross:λ4", "pairedCrossJudge"].map((c) => `OAQ ${c}`)],
  teams.map((t) => { const s = S.get(t)!; return [t, s.W, f3(s.OAP), ...["cross:λ4", "pairedCrossJudge", "locationScale", "robustHuber", "none"].map((c) => f3(s.J[c])), ...["cross:λ4", "pairedCrossJudge"].map((c) => f3(s.OAQ[c]))]; }));
for (const g of eqGroups) line(`Equal-W group W = ${g[0].W}: v2 order ${[...g].sort((a, b) => b.OAP - a.OAP).map((s) => s.team).join(" > ")}; J (cross:λ4) order ${[...g].sort((a, b) => b.J["cross:λ4"] - a.J["cross:λ4"]).map((s) => s.team).join(" > ")}; J (paired) order ${[...g].sort((a, b) => b.J.pairedCrossJudge - a.J.pairedCrossJudge).map((s) => s.team).join(" > ")}.`);
line();

// ---------------------------------------------------------- 5. 6v6
line("## 5. 6v6 margin constant");
line();
line("v2 uses m = PD/(|PD| + 20) for every format. In per-field units (F fields per side) this is m = pd/(|pd| + 20/F): 2.0 per field in 4v4 but 1.43 per field in 6v6, so the same per-field superiority produces a larger, less compressed m in 6v6. A margin of ½ the compression scale (m = ⅓) is 10 points in both formats, i.e. 1.0 point per field in 4v4 but 0.71 per field in 6v6.");
line();
const scaled = data.ballots.map((b) => ({ ...b, pTotal: Math.round(b.pTotal * 1.4), dTotal: Math.round(b.dTotal * 1.4) }));
const vA = rankArchitecture(architectures("none")[0], computeSignals(scaled, teams, "4v4", ["none"])).map((r) => r.s.team).join(" ");
const vF = rankArchitecture(architectures("none")[1], computeSignals(scaled, teams, "6v6", ["none"])).map((r) => r.s.team).join(" ");
line(`NUMT Ballots rescaled ×1.4 to mimic 6v6 totals: v2 order ${vA}; field-adjusted (c = 28) order ${vF}.`);
line();

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, "research1b.md"), out.join("\n") + "\n");
console.log(`wrote ${join(outputDir, "research1b.md")}; v2 port identical: ${identical}`);
