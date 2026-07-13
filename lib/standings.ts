type BallotForStandings = {
  prosecutionTotal: number | null;
  defenseTotal: number | null;
};

type PairingForStandings = {
  prosecutionId: string;
  defenseId: string;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  ballots: BallotForStandings[];
};

type TeamForStandings = {
  id: string;
  teamNumber: string;
  name: string | null;
};

export type Standing = {
  teamId: string;
  teamNumber: string;
  teamName: string | null;
  W: number;
  rankingWins: number;
  rawWins: number;
  rawLosses: number;
  allLossPenaltyCount: number;
  CS: number;
  PD: number;
  S: number;
  opponents: string[];
};

export function pdComponent(PD: number) {
  // Stable version: keeps the PD term between -1 and 1.
  // If NUMT final rulebook uses a different exact formula, only change this function.
  return PD / (Math.abs(PD) + 20);
}

export function compositeScore(rankingWins: number, CS: number, PD: number) {
  const a = 100;
  const b = 10;
  const c = 2;

  return a * rankingWins + b * CS + c * pdComponent(PD);
}

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);

  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }

  return a.localeCompare(b);
}

export function calculateStandings(
  teams: TeamForStandings[],
  pairings: PairingForStandings[]
) {
  const standingsMap = new Map<string, Standing>();

  for (const team of teams) {
    standingsMap.set(team.id, {
      teamId: team.id,
      teamNumber: team.teamNumber,
      teamName: team.name,
      W: 0,
      rankingWins: 0,
      rawWins: 0,
      rawLosses: 0,
      allLossPenaltyCount: 0,
      CS: 0,
      PD: 0,
      S: 0,
      opponents: [],
    });
  }

  for (const pairing of pairings) {
    const pStanding = standingsMap.get(pairing.prosecutionId);
    const dStanding = standingsMap.get(pairing.defenseId);

    if (!pStanding || !dStanding) continue;

    if (!pStanding.opponents.includes(pairing.defenseId)) {
      pStanding.opponents.push(pairing.defenseId);
    }

    if (!dStanding.opponents.includes(pairing.prosecutionId)) {
      dStanding.opponents.push(pairing.prosecutionId);
    }

    if (
      pairing.prosecutionAllLossPenalty ||
      pairing.defenseAllLossPenalty
    ) {
      pStanding.allLossPenaltyCount += 1;
      dStanding.allLossPenaltyCount += 1;
    }

    for (const ballot of pairing.ballots) {
      const pTotal = ballot.prosecutionTotal ?? 0;
      const dTotal = ballot.defenseTotal ?? 0;
      const pMargin = pTotal - dTotal;

      pStanding.PD += pMargin;
      dStanding.PD -= pMargin;

      if (pTotal > dTotal) {
        pStanding.rawWins += 1;
        dStanding.rawLosses += 1;
      } else if (dTotal > pTotal) {
        dStanding.rawWins += 1;
        pStanding.rawLosses += 1;
      } else {
        pStanding.rawWins += 0.5;
        dStanding.rawWins += 0.5;
      }
    }
  }

  for (const standing of standingsMap.values()) {
    standing.rankingWins = standing.rawWins - standing.allLossPenaltyCount;
    standing.W = standing.rankingWins;
  }

  for (const standing of standingsMap.values()) {
    standing.CS = standing.opponents.reduce((sum, opponentId) => {
      return sum + (standingsMap.get(opponentId)?.rawWins ?? 0);
    }, 0);

    standing.S = compositeScore(standing.rankingWins, standing.CS, standing.PD);
  }

  return Array.from(standingsMap.values()).sort((a, b) => {
    if (b.rankingWins !== a.rankingWins) return b.rankingWins - a.rankingWins;
    if (b.CS !== a.CS) return b.CS - a.CS;
    if (b.PD !== a.PD) return b.PD - a.PD;
    return compareTeamNumbers(a.teamNumber, b.teamNumber);
  });
}
