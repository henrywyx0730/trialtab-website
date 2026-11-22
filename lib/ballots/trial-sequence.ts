import type { CaseSide } from "@/lib/case-sides";

// The Judge Ballot follows the order of the trial itself:
//   π Opening → Δ Opening → π Case-in-Chief → Δ Case-in-Chief →
//   π Closing → Δ Closing (General Comments follow on the page).
//
// This is presentation only. Every key below is an existing score field key
// ("<scoring side>:<category>:<slot|none>"); the side in the key is the team
// that receives the score and never changes because of where a field is shown.
// In a witness group the Crossing Attorney belongs to the opposing team, so
// its key carries the opposite side.

export type TrialPhase = "opening" | "case_in_chief" | "closing";

export type WitnessGroup = Readonly<{
  slot: number;
  // Trial order: Directing Attorney, Witness on Direct, Crossing Attorney,
  // Witness on Cross.
  keys: readonly [string, string, string, string];
}>;

export type TrialSection = Readonly<{
  id: `${CaseSide}:${TrialPhase}`;
  // The side whose part of the trial this is (the witness's side in a
  // Case-in-Chief).
  side: CaseSide;
  phase: TrialPhase;
  title: string;
  // Opening and Closing: the single score field.
  keys: readonly string[];
  // Case-in-Chief only.
  witnesses: readonly WitnessGroup[];
}>;

const PHASE_TITLES: Record<TrialPhase, string> = {
  opening: "Opening Statement",
  case_in_chief: "Case-in-Chief",
  closing: "Closing Argument",
};

function opposite(side: CaseSide): CaseSide {
  return side === "P" ? "D" : "P";
}

export function witnessGroupKeys(side: CaseSide, slot: number): WitnessGroup["keys"] {
  return [
    `${side}:direct_exam:${slot}`,
    `${side}:witness_direct:${slot}`,
    `${opposite(side)}:cross_exam:${slot}`,
    `${side}:witness_cross:${slot}`,
  ];
}

export function trialSequenceSections(format: "4v4" | "6v6"): TrialSection[] {
  const witnessCount = format === "4v4" ? 2 : 3;
  const section = (side: CaseSide, phase: TrialPhase): TrialSection => ({
    id: `${side}:${phase}`,
    side,
    phase,
    title: PHASE_TITLES[phase],
    keys: phase === "case_in_chief" ? [] : [`${side}:${phase}:none`],
    witnesses:
      phase === "case_in_chief"
        ? Array.from({ length: witnessCount }, (_, index) => ({
            slot: index + 1,
            keys: witnessGroupKeys(side, index + 1),
          }))
        : [],
  });
  return (["opening", "case_in_chief", "closing"] as const).flatMap((phase) => [
    section("P", phase),
    section("D", phase),
  ]);
}
