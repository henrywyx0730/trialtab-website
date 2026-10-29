import { calculateStandings } from "../standings";
import { assertOfficialScoringPolicy } from "../scoring/official-scoring-policy";
import type {
  PairingForStandings,
  TeamForStandings,
} from "./types";

type TournamentForStandings = {
  rankingFormulaVersion: string;
  teams: TeamForStandings[];
  pairings: Array<PairingForStandings & { isChampionship: boolean }>;
};

export function calculateTournamentStandings(
  tournament: TournamentForStandings,
  environment: Readonly<Record<string, string | undefined>> = process.env
) {
  assertOfficialScoringPolicy(tournament.rankingFormulaVersion, environment);
  const preliminaryPairings = tournament.pairings.filter(
    (pairing) => !pairing.isChampionship
  );

  return calculateStandings(
    tournament.rankingFormulaVersion,
    tournament.teams,
    preliminaryPairings
  );
}
