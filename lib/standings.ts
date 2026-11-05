import { calculateLegacyV1Standings } from "./standings/legacy-v1";
import {
  getRankingFormulaMetadata,
  requireRankingFormulaVersion,
} from "./standings/metadata";
import { calculateOpponentAdjustedV2Standings } from "./standings/opponent-adjusted-v2";
import type {
  PairingForStandings,
  LegacyStandingsCalculation,
  OpponentAdjustedStandingsCalculation,
  StandingsCalculation,
  TeamForStandings,
} from "./standings/types";

export { isRankingFormulaVersion } from "./standings/metadata";
export { rankStandings } from "./standings/ranking";
export {
  StandingsDataIntegrityError,
  UNSUPPORTED_RANKING_FORMULA_MESSAGE,
  UnsupportedRankingFormulaError,
} from "./standings/types";
export type {
  RankingFormulaMetadata,
  RankingFormulaVersion,
  Standing,
  StandingsCalculation,
} from "./standings/types";

export function calculateStandings(
  version: "legacy_v1",
  teams: TeamForStandings[],
  pairings: PairingForStandings[]
): LegacyStandingsCalculation;
export function calculateStandings(
  version: "opponent_adjusted_v2",
  teams: TeamForStandings[],
  pairings: PairingForStandings[]
): OpponentAdjustedStandingsCalculation;
export function calculateStandings(
  version: string,
  teams: TeamForStandings[],
  pairings: PairingForStandings[]
): StandingsCalculation;
export function calculateStandings(
  version: string,
  teams: TeamForStandings[],
  pairings: PairingForStandings[]
): StandingsCalculation {
  const rankingFormulaVersion = requireRankingFormulaVersion(version);

  if (rankingFormulaVersion === "legacy_v1") {
    return {
      version: rankingFormulaVersion,
      metadata: getRankingFormulaMetadata(rankingFormulaVersion),
      standings: calculateLegacyV1Standings(teams, pairings),
    };
  }

  return {
    version: rankingFormulaVersion,
    metadata: getRankingFormulaMetadata(rankingFormulaVersion),
    standings: calculateOpponentAdjustedV2Standings(teams, pairings),
  };
}
