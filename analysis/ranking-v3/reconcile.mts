import { loadSnapshot } from "./data";
const data = loadSnapshot(process.argv[2]);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
console.log(`format=${data.format} formula=${data.rankingFormulaVersion} teams=${data.teams.length} ballots=${data.ballots.length} judges=${data.judgeCount}`);
// Per-Ballot integrity: totals equal the sum of field scores; field count per format.
let bad = 0;
for (const b of data.ballots) {
  const p = sum(b.scores.filter((s) => s.key.startsWith("P:")).map((s) => s.value));
  const d = sum(b.scores.filter((s) => s.key.startsWith("D:")).map((s) => s.value));
  if (p !== b.pTotal || d !== b.dTotal || b.scores.length !== 20) { bad++; console.log("MISMATCH", b.id, p, b.pTotal, d, b.dTotal, b.scores.length); }
}
console.log(`ballots whose totals equal their 20 field scores: ${data.ballots.length - bad}/${data.ballots.length}`);
console.log(`all-loss flags set: ${data.ballots.filter((b) => b.pAllLoss || b.dAllLoss).length}`);
console.log("team | ballots | W (raw) | L | T | total pts | PD | official W | official PD");
for (const t of data.teams) {
  const mine = data.ballots.filter((b) => b.pTeam === t || b.dTeam === t);
  let w = 0, l = 0, tie = 0, pts = 0, pd = 0;
  for (const b of mine) {
    const own = b.pTeam === t ? b.pTotal : b.dTotal, opp = b.pTeam === t ? b.dTotal : b.pTotal;
    pts += own; pd += own - opp; if (own > opp) w++; else if (own < opp) l++; else tie++;
  }
  const o = data.officialStandings.find((r) => r.teamNumber === t)!;
  console.log([t, mine.length, w + tie / 2, l, tie, pts, pd, o.rankingWins, o.PD].join(" | "));
}
console.log("judges: ballots per judge =", JSON.stringify(Object.entries(data.ballots.reduce((a: Record<string, number>, b) => (a[b.judge] = (a[b.judge] ?? 0) + 1, a), {})).map(([j, n]) => `${j}:${n}`).join(" ")));
console.log("positions:", JSON.stringify(data.ballots.reduce((a: Record<string, number>, b) => (a[String(b.position)] = (a[String(b.position)] ?? 0) + 1, a), {})));
console.log("ballots per pairing:", JSON.stringify([...new Set(data.ballots.map((b) => b.pairing))].map((p) => data.ballots.filter((b) => b.pairing === p).length).join("")));
