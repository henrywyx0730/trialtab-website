import { calculateStandings } from "../standings";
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
  tournament: TournamentForStandings
) {
  const preliminaryPairings = tournament.pairings.filter(
    (pairing) => !pairing.isChampionship
  );

  return calculateStandings(
    tournament.rankingFormulaVersion,
    tournament.teams,
    preliminaryPairings
  );
}
