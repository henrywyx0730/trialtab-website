import {
  StandingsDataIntegrityError,
  compareTeamNumbers,
  type OpponentAdjustedStanding,
  type PairingForStandings,
  type TeamForStandings,
} from "./types";

// BigInt constants (the TypeScript target predates BigInt literals).
const BIG_0 = BigInt(0);
const BIG_1 = BigInt(1);
const BIG_2 = BigInt(2);
const BIG_3 = BigInt(3);
const BIG_20 = BigInt(20);
const BIG_64 = BigInt(64);
const BIG_100 = BigInt(100);

// OAP is computed with exact fractions and converted to a number once, so
// mathematically equal results are bit-for-bit equal regardless of the order in
// which ballots are summed. Exact ties then share a rank as documented instead
// of being split by floating-point noise and Team Number display order.
type Fraction = Readonly<{ numerator: bigint; denominator: bigint }>;

const ZERO: Fraction = { numerator: BIG_0, denominator: BIG_1 };

function greatestCommonDivisor(left: bigint, right: bigint) {
  let a = left < BIG_0 ? -left : left;
  let b = right < BIG_0 ? -right : right;
  while (b !== BIG_0) [a, b] = [b, a % b];
  return a;
}

function fraction(numerator: bigint, denominator: bigint): Fraction {
  if (denominator === BIG_0) throw new Error("Fraction denominator cannot be zero.");
  const sign = denominator < BIG_0 ? -BIG_1 : BIG_1;
  const divisor = greatestCommonDivisor(numerator, denominator) || BIG_1;
  return {
    numerator: (sign * numerator) / divisor,
    denominator: (sign * denominator) / divisor,
  };
}

function addFractions(left: Fraction, right: Fraction) {
  return fraction(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator
  );
}

// Raw W values are multiples of 0.5, so twice the value is an exact integer.
function halfUnits(value: number) {
  const doubled = value * 2;
  if (!Number.isSafeInteger(doubled)) {
    throw new Error("Win totals must be multiples of 0.5.");
  }
  return BigInt(doubled);
}

const MAX_EXACT_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);

function fractionToNumber(value: Fraction) {
  const { numerator, denominator } = value;
  const magnitude = numerator < BIG_0 ? -numerator : numerator;
  if (magnitude <= MAX_EXACT_INTEGER && denominator <= MAX_EXACT_INTEGER) {
    // Both operands are exact, so IEEE division is correctly rounded.
    return Number(numerator) / Number(denominator);
  }
  const scale = BIG_64;
  const quotient = (magnitude << scale) / denominator;
  const result = Number(quotient) / 2 ** Number(scale);
  return numerator < BIG_0 ? -result : result;
}

type InternalStanding = OpponentAdjustedStanding & {
  ballotCount: number;
  contributionTotal: Fraction;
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

// opponentWinRate as an exact fraction: Raw W (in half units) over twice the
// ballot count, excluding every head-to-head ballot against teamId.
function opponentWinRate(
  teamId: string,
  opponent: InternalStanding
): Fraction {
  const adjustedBallotCount =
    opponent.ballotCount -
    (opponent.ballotCountByOpponent.get(teamId) ?? 0);

  if (adjustedBallotCount === 0) {
    return { numerator: BIG_1, denominator: BIG_2 };
  }

  const adjustedRawWins =
    opponent.rawWins - (opponent.rawWinsByOpponent.get(teamId) ?? 0);

  if (adjustedRawWins < 0 || adjustedRawWins > adjustedBallotCount) {
    throw new Error(
      `Opponent win rate for team ${opponent.teamId} is outside [0, 1].`
    );
  }

  return fraction(halfUnits(adjustedRawWins), BIG_2 * BigInt(adjustedBallotCount));
}

// marginFactor = PD / (|PD| + 20)
// opponentFactor = (0.5 + rate) / 1.5 = (1 + 2 × rate) / 3 when PD ≥ 0
// opponentFactor = (1.5 - rate) / 1.5 = (3 - 2 × rate) / 3 when PD < 0
function ballotContribution(teamPD: number, opponentRate: Fraction): Fraction {
  if (!Number.isSafeInteger(teamPD)) {
    throw new Error("Ballot point differentials must be integers.");
  }
  const pd = BigInt(teamPD);
  const { numerator: rate, denominator: rateDenominator } = opponentRate;
  const opponentFactorNumerator =
    teamPD >= 0
      ? rateDenominator + BIG_2 * rate
      : BIG_3 * rateDenominator - BIG_2 * rate;

  return fraction(
    pd * opponentFactorNumerator,
    (BigInt(Math.abs(teamPD)) + BIG_20) * BIG_3 * rateDenominator
  );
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
      contributionTotal: ZERO,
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

    prosecution.contributionTotal = addFractions(
      prosecution.contributionTotal,
      ballotContribution(
        ballot.prosecutionPD,
        opponentWinRate(prosecution.teamId, defense)
      )
    );
    defense.contributionTotal = addFractions(
      defense.contributionTotal,
      ballotContribution(
        -ballot.prosecutionPD,
        opponentWinRate(defense.teamId, prosecution)
      )
    );
  }

  const standings = Array.from(standingsMap.values()).map((standing) => {
    const exactOAP =
      standing.ballotCount === 0
        ? ZERO
        : fraction(
            standing.contributionTotal.numerator,
            standing.contributionTotal.denominator * BigInt(standing.ballotCount)
          );
    standing.OAP = fractionToNumber(exactOAP);
    // S = 100W + 20 × OAP, evaluated exactly (W is a multiple of 0.5).
    standing.S = fractionToNumber(
      addFractions(
        fraction(BIG_100 * halfUnits(standing.rankingWins), BIG_2),
        fraction(BIG_20 * exactOAP.numerator, exactOAP.denominator)
      )
    );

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
