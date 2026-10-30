// The single source of a Ballot's totals, winner, and margin. Dependency-free
// so the Ballot lifecycle and browser-side reconciliation run the same logic.

export type BallotResultScore = Readonly<{ side: string; value: number }>;

export type BallotResult = Readonly<{
  prosecutionTotal: number;
  defenseTotal: number;
  winnerSide: "P" | "D" | null;
  margin: number;
}>;

export function calculateBallotResult(scores: readonly BallotResultScore[]): BallotResult {
  const prosecutionTotal = scores
    .filter(({ side }) => side === "P")
    .reduce((total, score) => total + score.value, 0);
  const defenseTotal = scores
    .filter(({ side }) => side === "D")
    .reduce((total, score) => total + score.value, 0);
  const winnerSide =
    prosecutionTotal > defenseTotal
      ? "P"
      : defenseTotal > prosecutionTotal
        ? "D"
        : null;
  return {
    prosecutionTotal,
    defenseTotal,
    winnerSide,
    margin: Math.abs(prosecutionTotal - defenseTotal),
  };
}
