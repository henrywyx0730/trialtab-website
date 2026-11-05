import type {
  RankingFormulaMetadata,
  RankingFormulaVersion,
} from "./types";
import { UnsupportedRankingFormulaError } from "./types";

const commonColumns = [
  { key: "rank", label: "Rank" },
  { key: "team", label: "Team" },
  { key: "rankingWins", label: "Official W" },
  { key: "rawWins", label: "Raw W" },
  { key: "allLossPenaltyCount", label: "All Loss Penalties" },
  { key: "rawLosses", label: "L" },
] as const;

export const rankingFormulaMetadata: Record<
  RankingFormulaVersion,
  RankingFormulaMetadata
> = {
  legacy_v1: {
    version: "legacy_v1",
    displayName: "Legacy Ranking Formula",
    shortExplanation:
      "Historical NUMT ranking using Official W, unique-opponent CS, and cumulative raw PD.",
    primaryFormula: "S = 100W + 10CS + 2 × PD / (|PD| + 20)",
    rankingOrder: "Official W, CS, PD, Team #.",
    columns: [
      ...commonColumns,
      { key: "CS", label: "CS" },
      { key: "PD", label: "PD" },
      { key: "S", label: "S" },
      { key: "opponents", label: "Opponents" },
    ],
    usesCS: true,
    usesOAP: false,
    fullExplanation:
      "Ranking order: Official W, CS, PD, Team #. Tied judge ballots count as 0.5 Raw W for each team. CS is the sum of each unique opponent's Raw W. All Loss subtracts one Official W from both teams in the courtroom. Reference score: S = 100W + 10CS + 2 × PD / (|PD| + 20).",
  },
  opponent_adjusted_v2: {
    version: "opponent_adjusted_v2",
    displayName: "NUMT Opponent-Adjusted Ranking Formula v2",
    shortExplanation:
      "Official W remains dominant, with margin performance adjusted by opponent strength.",
    primaryFormula: "S = 100W + 20 × OAP",
    rankingOrder: "S, Official W, OAP, cumulative raw PD.",
    columns: [
      ...commonColumns,
      { key: "OAP", label: "OAP" },
      { key: "PD", label: "PD" },
      { key: "S", label: "S" },
      { key: "opponents", label: "Opponents" },
    ],
    usesCS: false,
    usesOAP: true,
    fullExplanation: `S = 100W + 20 × OAP

W is Official Ballot Wins. OAP is Opponent-Adjusted Performance.

OAP = (1 / B) × Σ ballotContribution_b across B valid preliminary judge ballots.
PD_b = the team's ballot score minus the opponent's ballot score.
marginFactor_b = PD_b / (|PD_b| + 20).

opponentWinRate(i, j) = opponent j's Raw W divided by its valid preliminary judge-ballot count after excluding every head-to-head ballot against team i. Opponent strength uses Raw W, not Official W. An opponent with no other preliminary ballots receives neutral strength 0.5.

For PD_b ≥ 0: opponentFactor_b = (0.5 + opponentWinRate(i, j)) / 1.5.
For PD_b < 0: opponentFactor_b = (1.5 - opponentWinRate(i, j)) / 1.5.
ballotContribution_b = marginFactor_b × opponentFactor_b.

Tied score ballots give both teams 0.5 Raw W and contribute zero OAP because PD is zero. All Loss affects Official W only. Championship ballots are excluded. Larger margins have diminishing additional effect. A 0.5 Official W advantage cannot be overturned by OAP. Teams with identical ranking metrics remain tied; Team Number only stabilizes their display order.`,
  },
};

export function isRankingFormulaVersion(
  version: string
): version is RankingFormulaVersion {
  return version === "legacy_v1" || version === "opponent_adjusted_v2";
}

export function requireRankingFormulaVersion(
  version: string
): RankingFormulaVersion {
  if (!isRankingFormulaVersion(version)) {
    throw new UnsupportedRankingFormulaError();
  }

  return version;
}

export function getRankingFormulaMetadata(version: string) {
  return rankingFormulaMetadata[requireRankingFormulaVersion(version)];
}
