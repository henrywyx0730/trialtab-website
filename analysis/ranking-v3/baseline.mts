import { loadSnapshot } from "./data";
import { CANDIDATES, DEFAULT_OPTIONS, REFERENCES, judgeModel, observations, rankBy, teamMetrics, v2Standings } from "./metrics";
import { rankStandings } from "../../lib/standings/ranking";
const data = loadSnapshot(process.argv[2]);
// 1. Exact v2 reproduction against the official standings rows in the snapshot.
const v2 = v2Standings(data.ballots, data.teams);
const ranked = rankStandings({ version: "opponent_adjusted_v2", metadata: {} as never, standings: v2 });
let mismatches = 0;
for (const { rank, standing } of ranked) {
  const o = data.officialStandings.find((r) => r.teamNumber === standing.teamNumber)!;
  const same = o.rank === rank && o.S === standing.S && o.OAP === standing.OAP && o.rankingWins === standing.rankingWins && o.PD === standing.PD;
  if (!same) { mismatches++; console.log("V2 MISMATCH", standing.teamNumber, { rank, S: standing.S, OAP: standing.OAP }, o); }
}
console.log(`v2 reproduction: ${ranked.length - mismatches}/${ranked.length} rows bit-identical to the official standings (rank, S, OAP, W, PD)`);
const m = teamMetrics(data.ballots, data.teams, DEFAULT_OPTIONS);
console.log("team | W | pts | PD | OAP | S2 | cW | cM | alpha | cJ | sos | theta");
for (const t of m) console.log([t.team, t.W, t.points, t.PD, t.OAP.toFixed(4), t.S2.toFixed(4), t.cW.toFixed(3), t.cM.toFixed(3), t.alpha.toFixed(3), t.cJ.toFixed(3), t.sos.toFixed(3), t.theta.toFixed(3)].join(" | "));
for (const c of [...CANDIDATES, ...REFERENCES]) {
  console.log(`${c.key.padEnd(5)} ${rankBy(c, m).map((r) => `${r.rank}:T${r.metrics.team}`).join(" ")}`);
}
const fe = judgeModel(observations(data.ballots, data.format), 4);
console.log(`judge model: side effect P−D = ${fe.side.toFixed(3)} pts/field, residual SD = ${fe.residualSd.toFixed(3)} pts/field`);
console.log("judge betas (pts/field):", [...fe.beta].map(([j, b]) => `${j}:${b.toFixed(2)}`).join(" "));
