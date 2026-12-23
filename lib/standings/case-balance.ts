export type CaseBalanceBallotInput = Readonly<{
  prosecutionTotal: number | null;
  defenseTotal: number | null;
}>;

export type CaseBalancePairingInput = Readonly<{
  roundNumber: number;
  isChampionship: boolean;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  ballots: readonly CaseBalanceBallotInput[];
}>;

export type CaseBalanceRow = Readonly<{
  roundNumber: number | null;
  label: string;
  scored: number;
  total: number;
  prosecutionWins: number;
  ties: number;
  defenseWins: number;
  averagePd: number | null;
}>;

export type CaseBalanceSummary = Readonly<{
  ballots: Readonly<{
    rounds: readonly CaseBalanceRow[];
    all: CaseBalanceRow;
  }>;
  trials: Readonly<{
    rounds: readonly CaseBalanceRow[];
    all: CaseBalanceRow;
  }>;
}>;

function roundTwo(value: number) {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function calculateCaseBalance(input: {
  rounds: number;
  pairings: readonly CaseBalancePairingInput[];
}): CaseBalanceSummary {
  const preliminaryPairings = input.pairings.filter(
    (pairing) =>
      !pairing.isChampionship &&
      !pairing.prosecutionAllLossPenalty &&
      !pairing.defenseAllLossPenalty
  );

  const maxRound = Math.max(
    input.rounds,
    ...preliminaryPairings.map((pairing) => pairing.roundNumber)
  );

  const ballotRoundRows: CaseBalanceRow[] = [];
  const trialRoundRows: CaseBalanceRow[] = [];

  let allBallots = 0;
  let allBallotP = 0;
  let allBallotT = 0;
  let allBallotD = 0;
  let allBallotPdSum = 0;

  let allTrialsScored = 0;
  let allTrialsTotal = 0;
  let allTrialP = 0;
  let allTrialT = 0;
  let allTrialD = 0;
  let allTrialPdSum = 0;

  for (let round = 1; round <= maxRound; round += 1) {
    const roundPairings = preliminaryPairings.filter(
      (pairing) => pairing.roundNumber === round
    );

    let rBallots = 0;
    let rBallotP = 0;
    let rBallotT = 0;
    let rBallotD = 0;
    let rBallotPdSum = 0;

    let rTrialsScored = 0;
    const rTrialsTotal = roundPairings.length;
    let rTrialP = 0;
    let rTrialT = 0;
    let rTrialD = 0;
    let rTrialPdSum = 0;

    for (const pairing of roundPairings) {
      const scoredBallots = pairing.ballots.filter(
        (
          ballot
        ): ballot is Readonly<{ prosecutionTotal: number; defenseTotal: number }> =>
          ballot.prosecutionTotal !== null && ballot.defenseTotal !== null
      );
      if (scoredBallots.length === 0) continue;

      rTrialsScored += 1;
      let trialPBallots = 0;
      let trialDBallots = 0;
      let trialPd = 0;

      for (const ballot of scoredBallots) {
        const pd = ballot.prosecutionTotal - ballot.defenseTotal;
        rBallots += 1;
        rBallotPdSum += pd;
        trialPd += pd;
        if (pd > 0) {
          rBallotP += 1;
          trialPBallots += 1;
        } else if (pd < 0) {
          rBallotD += 1;
          trialDBallots += 1;
        } else {
          rBallotT += 1;
        }
      }

      rTrialPdSum += trialPd;
      if (trialPBallots > trialDBallots) {
        rTrialP += 1;
      } else if (trialDBallots > trialPBallots) {
        rTrialD += 1;
      } else {
        rTrialT += 1;
      }
    }

    allBallots += rBallots;
    allBallotP += rBallotP;
    allBallotT += rBallotT;
    allBallotD += rBallotD;
    allBallotPdSum += rBallotPdSum;

    allTrialsScored += rTrialsScored;
    allTrialsTotal += rTrialsTotal;
    allTrialP += rTrialP;
    allTrialT += rTrialT;
    allTrialD += rTrialD;
    allTrialPdSum += rTrialPdSum;

    ballotRoundRows.push({
      roundNumber: round,
      label: `Round ${round}`,
      scored: rBallots,
      total: rBallots,
      prosecutionWins: rBallotP,
      ties: rBallotT,
      defenseWins: rBallotD,
      averagePd: rBallots > 0 ? roundTwo(rBallotPdSum / rBallots) : null,
    });

    trialRoundRows.push({
      roundNumber: round,
      label: `Round ${round}`,
      scored: rTrialsScored,
      total: rTrialsTotal,
      prosecutionWins: rTrialP,
      ties: rTrialT,
      defenseWins: rTrialD,
      averagePd:
        rTrialsScored > 0 ? roundTwo(rTrialPdSum / rTrialsScored) : null,
    });
  }

  return {
    ballots: {
      rounds: ballotRoundRows,
      all: {
        roundNumber: null,
        label: "All rounds",
        scored: allBallots,
        total: allBallots,
        prosecutionWins: allBallotP,
        ties: allBallotT,
        defenseWins: allBallotD,
        averagePd: allBallots > 0 ? roundTwo(allBallotPdSum / allBallots) : null,
      },
    },
    trials: {
      rounds: trialRoundRows,
      all: {
        roundNumber: null,
        label: "All rounds",
        scored: allTrialsScored,
        total: allTrialsTotal,
        prosecutionWins: allTrialP,
        ties: allTrialT,
        defenseWins: allTrialD,
        averagePd:
          allTrialsScored > 0
            ? roundTwo(allTrialPdSum / allTrialsScored)
            : null,
      },
    },
  };
}
