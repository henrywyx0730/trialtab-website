import type { StandingsCalculation, Standing } from "./types";

function sameRankingMetrics(
  version: StandingsCalculation["version"],
  left: Standing,
  right: Standing
) {
  if (version === "legacy_v1") {
    return (
      left.rankingWins === right.rankingWins &&
      "CS" in left &&
      "CS" in right &&
      left.CS === right.CS &&
      left.PD === right.PD
    );
  }

  return (
    left.S === right.S &&
    left.rankingWins === right.rankingWins &&
    "OAP" in left &&
    "OAP" in right &&
    left.OAP === right.OAP &&
    left.PD === right.PD
  );
}

export function rankStandings<T extends StandingsCalculation>(
  calculation: T
): Array<{ rank: number; standing: T["standings"][number] }> {
  let currentRank = 1;
  return calculation.standings.map((standing, index, standings) => {
    if (
      index > 0 &&
      !sameRankingMetrics(calculation.version, standings[index - 1], standing)
    ) {
      currentRank = index + 1;
    }
    return { rank: currentRank, standing };
  });
}
