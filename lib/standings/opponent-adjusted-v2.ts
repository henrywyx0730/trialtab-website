import {
  StandingsDataIntegrityError,
  compareTeamNumbers,
  type OpponentAdjustedStanding,
  type PairingForStandings,
  type TeamForStandings,
} from "./types";

type InternalStanding = OpponentAdjustedStanding & {
  ballotCount: number;
  contributionTotal: number;
  ballotCountByOpponent: Map<string, number>;
  rawWinsByOpponent: Map<string, number>;
};

type ValidBallot = {
  prosecutionId: string;
  defenseId: string;
  prosecutionPD: number;
};

function addOpponentResult(
  standing: InternalStanding,
  opponentId: string,
  rawWin: number
) {
  standing.ballotCount += 1;
  standing.ballotCountByOpponent.set(
    opponentId,
    (standing.ballotCountByOpponent.get(opponentId) ?? 0) + 1
  );
  standing.rawWinsByOpponent.set(
    opponentId,
    (standing.rawWinsByOpponent.get(opponentId) ?? 0) + rawWin
  );
}

function opponentWinRate(
  teamId: string,
  opponent: InternalStanding
) {
  const adjustedBallotCount =
    opponent.ballotCount -
    (opponent.ballotCountByOpponent.get(teamId) ?? 0);

  if (adjustedBallotCount === 0) {
    return 0.5;
  }

  const adjustedRawWins =
    opponent.rawWins - (opponent.rawWinsByOpponent.get(teamId) ?? 0);
  const rate = adjustedRawWins / adjustedBallotCount;

  if (rate < 0 || rate > 1) {
    throw new Error(
      `Opponent win rate for team ${opponent.teamId} is outside [0, 1].`
    );
  }

  return rate;
}

function ballotContribution(teamPD: number, opponentRate: number) {
  const marginFactor = teamPD / (Math.abs(teamPD) + 20);
  const opponentFactor =
    teamPD >= 0
      ? (0.5 + opponentRate) / 1.5
      : (1.5 - opponentRate) / 1.5;

  return marginFactor * opponentFactor;
}

export function opponentAdjustedScore(rankingWins: number, OAP: number) {
  return 100 * rankingWins + 20 * OAP;
}

export function sortOpponentAdjustedStandings(
  a: OpponentAdjustedStanding,
  b: OpponentAdjustedStanding
) {
  if (b.S !== a.S) return b.S - a.S;
  if (b.rankingWins !== a.rankingWins) return b.rankingWins - a.rankingWins;
  if (b.OAP !== a.OAP) return b.OAP - a.OAP;
  if (b.PD !== a.PD) return b.PD - a.PD;
  return 0;
}

export function calculateOpponentAdjustedV2Standings(
  teams: TeamForStandings[],
  pairings: PairingForStandings[]
) {
  const standingsMap = new Map<string, InternalStanding>();
  const validBallots: ValidBallot[] = [];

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
      OAP: 0,
      PD: 0,
      S: 0,
      opponents: [],
      ballotCount: 0,
      contributionTotal: 0,
      ballotCountByOpponent: new Map(),
      rawWinsByOpponent: new Map(),
    });
  }

  for (const pairing of pairings) {
    const prosecution = standingsMap.get(pairing.prosecutionId);
    const defense = standingsMap.get(pairing.defenseId);

    if (!prosecution || !defense) continue;

    if (!prosecution.opponents.includes(pairing.defenseId)) {
      prosecution.opponents.push(pairing.defenseId);
    }
    if (!defense.opponents.includes(pairing.prosecutionId)) {
      defense.opponents.push(pairing.prosecutionId);
    }

    if (
      pairing.prosecutionAllLossPenalty ||
      pairing.defenseAllLossPenalty
    ) {
      prosecution.allLossPenaltyCount += 1;
      defense.allLossPenaltyCount += 1;
    }

    for (const ballot of pairing.ballots) {
      if (ballot.submitted !== true) continue;

      if (
        ballot.prosecutionTotal === null ||
        ballot.defenseTotal === null
      ) {
        throw new StandingsDataIntegrityError(ballot.id ?? "unknown");
      }

      const prosecutionPD =
        ballot.prosecutionTotal - ballot.defenseTotal;
      prosecution.PD += prosecutionPD;
      defense.PD -= prosecutionPD;

      let prosecutionRawWin = 0;
      let defenseRawWin = 0;

      if (prosecutionPD > 0) {
        prosecutionRawWin = 1;
        defense.rawLosses += 1;
      } else if (prosecutionPD < 0) {
        defenseRawWin = 1;
        prosecution.rawLosses += 1;
      } else {
        prosecutionRawWin = 0.5;
        defenseRawWin = 0.5;
      }

      prosecution.rawWins += prosecutionRawWin;
      defense.rawWins += defenseRawWin;
      addOpponentResult(prosecution, pairing.defenseId, prosecutionRawWin);
      addOpponentResult(defense, pairing.prosecutionId, defenseRawWin);
      validBallots.push({
        prosecutionId: pairing.prosecutionId,
        defenseId: pairing.defenseId,
        prosecutionPD,
      });
    }
  }

  for (const standing of standingsMap.values()) {
    standing.rankingWins = standing.rawWins - standing.allLossPenaltyCount;
    standing.W = standing.rankingWins;
  }

  for (const ballot of validBallots) {
    const prosecution = standingsMap.get(ballot.prosecutionId);
    const defense = standingsMap.get(ballot.defenseId);

    if (!prosecution || !defense) continue;

    prosecution.contributionTotal += ballotContribution(
      ballot.prosecutionPD,
      opponentWinRate(prosecution.teamId, defense)
    );
    defense.contributionTotal += ballotContribution(
      -ballot.prosecutionPD,
      opponentWinRate(defense.teamId, prosecution)
    );
  }

  const standings = Array.from(standingsMap.values()).map((standing) => {
    standing.OAP =
      standing.ballotCount === 0
        ? 0
        : standing.contributionTotal / standing.ballotCount;
    standing.S = opponentAdjustedScore(standing.rankingWins, standing.OAP);

    const publicStanding: OpponentAdjustedStanding = {
      teamId: standing.teamId,
      teamNumber: standing.teamNumber,
      teamName: standing.teamName,
      W: standing.W,
      rankingWins: standing.rankingWins,
      rawWins: standing.rawWins,
      rawLosses: standing.rawLosses,
      allLossPenaltyCount: standing.allLossPenaltyCount,
      OAP: standing.OAP,
      PD: standing.PD,
      S: standing.S,
      opponents: standing.opponents,
    };

    return publicStanding;
  });

  return standings.sort(
    (a, b) =>
      sortOpponentAdjustedStandings(a, b) ||
      compareTeamNumbers(a.teamNumber, b.teamNumber)
  );
}
