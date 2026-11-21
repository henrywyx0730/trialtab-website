// Case-side presentation labels.
//
// Ballots, scores, rosters, and APIs identify sides only as "P" (the side that
// brings the case) and "D" (the side that answers it). Those identifiers never
// change. What a side is called depends on the case: a civil case has a
// Plaintiff and a Defendant; a criminal case has a Prosecution and a Defense.
// Mock trial marks both with π and Δ.
//
// TrialTab does not yet store a case type per tournament. TOURNAMENT_CASE_TYPE
// is the single setting every case-side label reads; NUMT 2026 Fall argues a
// civil case. A future criminal tournament changes only this value (or replaces
// it with a per-tournament setting) without touching data or scoring.

export type CaseSide = "P" | "D";
export type CaseType = "civil" | "criminal";

export const TOURNAMENT_CASE_TYPE: CaseType = "civil";

const names: Record<CaseType, Record<CaseSide, string>> = {
  civil: { P: "Plaintiff", D: "Defendant" },
  criminal: { P: "Prosecution", D: "Defense" },
};

const symbols: Record<CaseSide, "π" | "Δ"> = { P: "π", D: "Δ" };
// ASCII side identifiers for file names and other plain-text contexts.
const asciiSymbols: Record<CaseSide, "P" | "D"> = { P: "P", D: "D" };

export type CaseSideLabel = Readonly<{
  side: CaseSide;
  symbol: "π" | "Δ";
  ascii: "P" | "D";
  // Accessible, spelled-out name: "Plaintiff" / "Defendant" (civil).
  name: string;
  // Compact visible label: "π Plaintiff".
  full: string;
}>;

export function caseSideLabel(
  side: CaseSide,
  caseType: CaseType = TOURNAMENT_CASE_TYPE
): CaseSideLabel {
  const name = names[caseType][side];
  return {
    side,
    symbol: symbols[side],
    ascii: asciiSymbols[side],
    name,
    full: `${symbols[side]} ${name}`,
  };
}

export function caseSideName(side: CaseSide, caseType: CaseType = TOURNAMENT_CASE_TYPE) {
  return names[caseType][side];
}

export function caseSideSymbol(side: CaseSide) {
  return symbols[side];
}
