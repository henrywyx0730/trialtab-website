// Phase 1B — exact, parameterized port of opponent_adjusted_v2.
//
// Identical arithmetic to lib/standings/opponent-adjusted-v2.ts (exact
// rationals, Raw W opponent rate excluding head-to-head, opponent factor,
// per-Ballot averaging, S = 100W + 20·OAP), except that the margin constant
// is a parameter:  m_b = PD_b / (|PD_b| + c).
//   c = 20           → production v2 (verified bit-identical by tests)
//   c = 2 · F        → field-count-adjusted variant (F = fields per side;
//                      4v4: F = 10 → c = 20, i.e. identical to v2;
//                      6v6: F = 14 → c = 28)
// It also returns the per-team OAP decomposition used by the Phase 1B report.
import type { BallotRecord } from "./data";

type Fraction = { n: bigint; d: bigint };
const B0 = BigInt(0), B1 = BigInt(1), B2 = BigInt(2), B3 = BigInt(3), B20 = BigInt(20), B64 = BigInt(64), B100 = BigInt(100);
const gcd = (a: bigint, b: bigint) => { a = a < B0 ? -a : a; b = b < B0 ? -b : b; while (b !== B0) [a, b] = [b, a % b]; return a; };
const frac = (n: bigint, d: bigint): Fraction => { if (d === B0) throw new Error("zero denominator"); const s = d < B0 ? -B1 : B1; const g = gcd(n, d) || B1; return { n: (s * n) / g, d: (s * d) / g }; };
const add = (a: Fraction, b: Fraction) => frac(a.n * b.d + b.n * a.d, a.d * b.d);
const half = (v: number) => { const x = v * 2; if (!Number.isSafeInteger(x)) throw new Error("W not a multiple of 0.5"); return BigInt(x); };
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
export const toNumber = ({ n, d }: Fraction) => {
  const m = n < B0 ? -n : n;
  if (m <= MAX && d <= MAX) return Number(n) / Number(d);
  const q = (m << B64) / d; const r = Number(q) / 2 ** 64; return n < B0 ? -r : r;
};

export type V2ParamStanding = {
  team: string;
  W: number;
  rawWins: number;
  allLoss: number;
  ballots: number;
  PD: number;
  OAP: number;
  S: number;
  meanMargin: number; // (1/B) Σ m_b (opponent factor ≡ 1)
  sos: number; // mean head-to-head-excluded opponent Raw W rate
};

export function v2Param(ballots: readonly BallotRecord[], teams: readonly string[], constant: number): V2ParamStanding[] {
  if (!Number.isSafeInteger(constant) || constant <= 0) throw new Error("constant must be a positive integer");
  const C = BigInt(constant);
  const st = new Map(teams.map((t) => [t, { raw: 0, allLoss: 0, ballots: 0, PD: 0, byOpp: new Map<string, { n: number; w: number }>() }]));
  const pairingsSeen = new Set<string>();
  for (const b of ballots) {
    const p = st.get(b.pTeam)!, d = st.get(b.dTeam)!;
    if (!pairingsSeen.has(b.pairing)) {
      pairingsSeen.add(b.pairing);
      if (b.pAllLoss || b.dAllLoss) { p.allLoss++; d.allLoss++; }
    }
    const pd = b.pTotal - b.dTotal;
    const pw = pd > 0 ? 1 : pd < 0 ? 0 : 0.5;
    p.raw += pw; d.raw += 1 - pw; p.PD += pd; d.PD -= pd; p.ballots++; d.ballots++;
    for (const [me, opp, w] of [[p, b.dTeam, pw], [d, b.pTeam, 1 - pw]] as const) {
      const e = me.byOpp.get(opp) ?? { n: 0, w: 0 }; e.n++; e.w += w; me.byOpp.set(opp, e);
    }
  }
  const rate = (self: string, opp: string): Fraction => {
    const o = st.get(opp)!; const h = o.byOpp.get(self) ?? { n: 0, w: 0 };
    const n = o.ballots - h.n; if (n === 0) return { n: B1, d: B2 };
    return frac(half(o.raw - h.w), B2 * BigInt(n));
  };
  const contribution = (pd: number, r: Fraction): Fraction => {
    const P = BigInt(pd);
    const num = pd >= 0 ? r.d + B2 * r.n : B3 * r.d - B2 * r.n;
    return frac(P * num, (BigInt(Math.abs(pd)) + C) * B3 * r.d);
  };
  const total = new Map(teams.map((t) => [t, frac(B0, B1)]));
  const marginTotal = new Map(teams.map((t) => [t, frac(B0, B1)]));
  const sosTotal = new Map(teams.map((t) => [t, 0]));
  for (const b of ballots) {
    const pd = b.pTotal - b.dTotal;
    for (const [team, opp, x] of [[b.pTeam, b.dTeam, pd], [b.dTeam, b.pTeam, -pd]] as const) {
      const r = rate(team, opp);
      total.set(team, add(total.get(team)!, contribution(x, r)));
      marginTotal.set(team, add(marginTotal.get(team)!, frac(BigInt(x), BigInt(Math.abs(x)) + C)));
      sosTotal.set(team, sosTotal.get(team)! + toNumber(r));
    }
  }
  return teams.map((t) => {
    const s = st.get(t)!;
    const W = s.raw - s.allLoss;
    const oap = s.ballots === 0 ? frac(B0, B1) : frac(total.get(t)!.n, total.get(t)!.d * BigInt(s.ballots));
    const S = add(frac(B100 * half(W), B2), frac(B20 * oap.n, oap.d));
    return {
      team: t, W, rawWins: s.raw, allLoss: s.allLoss, ballots: s.ballots, PD: s.PD,
      OAP: toNumber(oap), S: toNumber(S),
      meanMargin: s.ballots ? toNumber(marginTotal.get(t)!) / s.ballots : 0,
      sos: s.ballots ? sosTotal.get(t)! / s.ballots : 0.5,
    };
  });
}
