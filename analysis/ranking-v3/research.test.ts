// Phase 1B property tests (analysis harness; not part of `npm test`).
//   npx tsx --test analysis/ranking-v3/research.test.ts
import assert from "node:assert/strict";
import test from "node:test";

import { architectures, computeSignals, rankArchitecture } from "./architectures";
import { crossClassified, pairedCrossJudge } from "./calibration";
import type { BallotRecord } from "./data";
import { observations, v2Standings } from "./metrics";
import { v2Param } from "./v2param";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Random tournament: n teams, 4 rounds, 2 Ballots per pairing, frequent ties,
// occasional All Loss flags, integer totals in a 4v4-like range.
function randomTournament(seed: number, n = 6 + 2 * Math.floor(rng(seed)() * 6)) {
  const r = rng(seed);
  const teams = Array.from({ length: n }, (_, i) => String(i + 1));
  const ballots: BallotRecord[] = [];
  for (let round = 1; round <= 4; round++) {
    const order = [...teams].sort(() => r() - 0.5);
    for (let i = 0; i < n; i += 2) {
      const [p, d] = [order[i], order[i + 1]];
      const pairing = `R${round}-${p}v${d}`;
      const allLoss = r() < 0.05;
      for (const j of ["Ja", "Jb"]) {
        const base = 40 + Math.floor(r() * 50);
        const pTotal = base + Math.floor(r() * 9) - 4;
        const dTotal = r() < 0.15 ? pTotal : base + Math.floor(r() * 9) - 4;
        ballots.push({ id: `${pairing}-${j}`, round, pairing, pTeam: p, dTeam: d, judge: `${j}${round}${i}`, position: null, pTotal, dTotal, scores: [], pAllLoss: allLoss, dAllLoss: false });
      }
    }
  }
  return { teams, ballots };
}

test("parametric v2 with c = 20 is bit-identical to the production engine (300 random tournaments)", () => {
  for (let s = 1; s <= 300; s++) {
    const { teams, ballots } = randomTournament(s);
    const prod = new Map(v2Standings(ballots, teams).map((x) => [x.teamNumber, x]));
    for (const p of v2Param(ballots, teams, 20)) {
      const x = prod.get(p.team)!;
      assert.equal(p.S, x.S, `S team ${p.team} seed ${s}`);
      assert.equal(p.OAP, x.OAP, `OAP team ${p.team} seed ${s}`);
      assert.equal(p.W, x.rankingWins);
      assert.equal(p.PD, x.PD);
    }
  }
});

test("field-adjusted constant c = 2F leaves every 4v4 result unchanged and uses c = 28 for 6v6", () => {
  for (let s = 1; s <= 50; s++) {
    const { teams, ballots } = randomTournament(1000 + s);
    const sig4 = computeSignals(ballots, teams, "4v4", []);
    for (const x of sig4) assert.equal(x.OAPF, x.OAP);
  }
  // One Ballot, PD = +10, neutral opponents (no other Ballots → rate ½ → factor ⅔).
  const one: BallotRecord[] = [{ id: "b", round: 1, pairing: "R1-1v2", pTeam: "1", dTeam: "2", judge: "J", position: null, pTotal: 60, dTotal: 50, scores: [], pAllLoss: false, dAllLoss: false }];
  const six = computeSignals(one, ["1", "2"], "6v6", []).find((x) => x.team === "1")!;
  assert.ok(Math.abs(six.OAPF - (10 / 38) * (2 / 3)) < 1e-15);
  assert.ok(Math.abs(six.OAP - (10 / 30) * (2 / 3)) < 1e-15);
});

test("win-dominant architectures never rank a team above one with more Official W", () => {
  for (let s = 1; s <= 60; s++) {
    const { teams, ballots } = randomTournament(2000 + s);
    const sig = computeSignals(ballots, teams, "4v4", ["cross:λ4"]);
    for (const a of architectures("cross:λ4").filter((x) => x.winsDominant)) {
      const rows = rankArchitecture(a, sig);
      for (const x of rows) for (const y of rows) if (x.s.W > y.s.W) assert.ok(x.rank < y.rank, `${a.key} seed ${s}`);
    }
  }
});

test("monotonicity: one more point never worsens a team's own rank (v2, A, J-A, J-B, OAQ)", () => {
  for (let s = 1; s <= 40; s++) {
    const { teams, ballots } = randomTournament(3000 + s);
    const r = rng(s);
    const i = Math.floor(r() * ballots.length);
    const plus = ballots.map((b, k) => (k === i ? { ...b, pTotal: b.pTotal + 1 } : b));
    const team = ballots[i].pTeam;
    const before = computeSignals(ballots, teams, "4v4", ["cross:λ4"]);
    const after = computeSignals(plus, teams, "4v4", ["cross:λ4"]);
    for (const a of architectures("cross:λ4").filter((x) => x.winsDominant)) {
      const rb = rankArchitecture(a, before).find((x) => x.s.team === team)!.rank;
      const ra = rankArchitecture(a, after).find((x) => x.s.team === team)!.rank;
      assert.ok(ra <= rb, `${a.key} seed ${s}: ${rb} → ${ra}`);
    }
  }
});

test("calibration estimators recover known additive effects from noiseless, connected data", () => {
  const team = new Map([["1", 0.6], ["2", -0.2], ["3", 0.1], ["4", -0.5]]);
  const judge = new Map([["A", 0.8], ["B", -0.3], ["C", 0.0], ["D", -0.5]]);
  const ballots: BallotRecord[] = [];
  const schedule: Array<[string, string, string, string]> = [["1", "2", "A", "B"], ["3", "4", "C", "D"], ["1", "3", "B", "C"], ["2", "4", "D", "A"], ["1", "4", "A", "C"], ["2", "3", "B", "D"]];
  schedule.forEach(([p, d, j1, j2], k) => {
    for (const j of [j1, j2]) {
      const tot = (t: string) => Math.round(10 * (6.5 + team.get(t)! + judge.get(j)!) * 1000) / 1000;
      ballots.push({ id: `${k}${j}`, round: k + 1, pairing: `R${k + 1}-${p}v${d}`, pTeam: p, dTeam: d, judge: j, position: null, pTotal: tot(p), dTotal: tot(d), scores: [], pAllLoss: false, dAllLoss: false });
    }
  });
  const obs = observations(ballots, "4v4");
  const cc = crossClassified(obs, 1e-9);
  const mt = [...team.values()].reduce((a, b) => a + b) / 4, mj = [...judge.values()].reduce((a, b) => a + b) / 4;
  for (const [t, v] of team) assert.ok(Math.abs(cc.a.get(t)! - (v - mt)) < 1e-6, `team ${t}`);
  for (const [j, v] of judge) assert.ok(Math.abs(cc.beta.get(j)! - (v - mj)) < 1e-6, `judge ${j}`);
  const pc = pairedCrossJudge(obs, 1e-9);
  for (const [j, v] of judge) assert.ok(Math.abs(pc.beta.get(j)! - (v - mj)) < 1e-6, `paired judge ${j}`);
});

test("signals are deterministic", () => {
  const { teams, ballots } = randomTournament(4242);
  assert.deepEqual(computeSignals(ballots, teams, "4v4", ["cross:λ4", "locationScale"]), computeSignals(ballots, teams, "4v4", ["cross:λ4", "locationScale"]));
});
