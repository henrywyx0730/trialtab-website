export type RankingFormulaVersion =
  | "legacy_v1"
  | "opponent_adjusted_v2";

export type BallotForStandings = {
  id?: string;
  submitted?: boolean;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
};

export type PairingForStandings = {
  id?: string;
  prosecutionId: string;
  defenseId: string;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  ballots: BallotForStandings[];
};

export type TeamForStandings = {
  id: string;
  teamNumber: string;
  name: string | null;
};

export type BaseStanding = {
  teamId: string;
  teamNumber: string;
  teamName: string | null;
  W: number;
  rankingWins: number;
  rawWins: number;
  rawLosses: number;
  allLossPenaltyCount: number;
  PD: number;
  S: number;
  opponents: string[];
};

export type LegacyStanding = BaseStanding & {
  CS: number;
};

export type OpponentAdjustedStanding = BaseStanding & {
  OAP: number;
};

export type Standing = LegacyStanding | OpponentAdjustedStanding;

export type StandingColumnKey =
  | "rank"
  | "team"
  | "rankingWins"
  | "rawWins"
  | "allLossPenaltyCount"
  | "rawLosses"
  | "CS"
  | "OAP"
  | "PD"
  | "S"
  | "opponents";

export type StandingColumn = {
  key: StandingColumnKey;
  label: string;
};

export type RankingFormulaMetadata = {
  version: RankingFormulaVersion;
  displayName: string;
  shortExplanation: string;
  primaryFormula: string;
  rankingOrder: string;
  columns: StandingColumn[];
  usesCS: boolean;
  usesOAP: boolean;
  fullExplanation: string;
};

export type LegacyStandingsCalculation = {
  version: "legacy_v1";
  metadata: RankingFormulaMetadata;
  standings: LegacyStanding[];
};

export type OpponentAdjustedStandingsCalculation = {
  version: "opponent_adjusted_v2";
  metadata: RankingFormulaMetadata;
  standings: OpponentAdjustedStanding[];
};

export type StandingsCalculation =
  | LegacyStandingsCalculation
  | OpponentAdjustedStandingsCalculation;

export class StandingsDataIntegrityError extends Error {
  ballotId: string;

  constructor(ballotId: string) {
    super(
      `Submitted ballot ${ballotId} is missing prosecution or defense totals.`
    );
    this.name = "StandingsDataIntegrityError";
    this.ballotId = ballotId;
  }
}

export const UNSUPPORTED_RANKING_FORMULA_MESSAGE =
  "Unsupported ranking formula configuration.";

export class UnsupportedRankingFormulaError extends Error {
  constructor() {
    super(UNSUPPORTED_RANKING_FORMULA_MESSAGE);
    this.name = "UnsupportedRankingFormulaError";
  }
}

export function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);

  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }

  return a.localeCompare(b);
}
