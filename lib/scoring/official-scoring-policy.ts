import type { RankingFormulaVersion } from "@/lib/standings/types";

type Environment = Readonly<Record<string, string | undefined>>;

const POLICY_ERROR =
  "Authoritative scoring requires the current opponent-adjusted ranking formula.";

export class OfficialScoringPolicyError extends Error {
  constructor() {
    super(POLICY_ERROR);
    this.name = "OfficialScoringPolicyError";
  }
}

export function assertOfficialScoringPolicy(
  rankingFormulaVersion: string,
  environment: Environment = process.env
): asserts rankingFormulaVersion is RankingFormulaVersion {
  const mode = environment.TRIALTAB_APPLICATION_MODE ?? "beta";
  if (mode !== "official" && mode !== "beta") {
    throw new OfficialScoringPolicyError();
  }
  if (rankingFormulaVersion !== "opponent_adjusted_v2") {
    throw new OfficialScoringPolicyError();
  }
}
