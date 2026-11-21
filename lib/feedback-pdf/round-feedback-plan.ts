import {
  feedbackRoundLabel,
  type FeedbackComment,
  type FeedbackSide,
  type JudgeFeedbackSource,
} from "@/lib/ballots/judge-ballot-feedback";
import type { JudgeRoleAssignment, TeamSummary } from "@/lib/ballots/judge-ballot-portal";
import { caseSideLabel } from "@/lib/case-sides";

// Plans a round's feedback export: one PDF per Ballot × recipient team. Only
// submitted (locked) Ballots are eligible; drafts and reopened Ballots are
// reported, never exported as final feedback. Inputs carry comments only (no
// score values, totals, results, or award nominations).

export type RoundBallotRecord = Readonly<{
  id: string;
  judgeName: string;
  lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED";
  submitted: boolean;
  generalComments: string | null;
  comments: readonly FeedbackComment[];
}>;

export type RoundPairingRecord = Readonly<{
  id: string;
  roundNumber: number;
  isChampionship: boolean;
  prosecutionTeam: TeamSummary;
  defenseTeam: TeamSummary;
  roleAssignments: readonly JudgeRoleAssignment[];
  ballots: readonly RoundBallotRecord[];
}>;

export type PlannedDocument = Readonly<{
  ballotId: string;
  side: FeedbackSide;
  path: string;
  source: JudgeFeedbackSource;
}>;

export type SkippedBallot = Readonly<{
  pairingLabel: string;
  judgeName: string | null;
  reason: string;
}>;

export type GeneralCommentsReview = Readonly<{
  ballotId: string;
  judgeName: string;
  pairingLabel: string;
  prosecutionTeam: TeamSummary;
  defenseTeam: TeamSummary;
  text: string;
}>;

export type RoundFeedbackPlan = Readonly<{
  roundLabel: string;
  archiveName: string;
  eligibleBallots: number;
  documents: readonly PlannedDocument[];
  skipped: readonly SkippedBallot[];
  generalComments: readonly GeneralCommentsReview[];
}>;

// File and folder names: letters (any script), digits, ".", "_", "-" only.
// No internal identifiers, scores, or results ever appear in a path.
export function fileSegment(text: string, fallback: string) {
  const cleaned = text
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 60)
    .replace(/[-._]+$/g, "");
  return cleaned || fallback;
}

export function pairingLabel(pairing: Pick<RoundPairingRecord, "prosecutionTeam" | "defenseTeam">) {
  return `${caseSideLabel("P").symbol} Team ${pairing.prosecutionTeam.teamNumber} v. ${caseSideLabel("D").symbol} Team ${pairing.defenseTeam.teamNumber}`;
}

function skipReason(ballot: RoundBallotRecord) {
  if (ballot.lifecycleStatus === "REOPENED") return "Reopened — awaiting resubmission";
  if (ballot.lifecycleStatus === "DRAFT") return "Draft — not submitted";
  return "Not submitted";
}

export function isEligibleBallot(ballot: Pick<RoundBallotRecord, "lifecycleStatus" | "submitted">) {
  return ballot.lifecycleStatus === "SUBMITTED" && ballot.submitted;
}

function compareTeams(a: TeamSummary, b: TeamSummary) {
  const numeric = Number(a.teamNumber) - Number(b.teamNumber);
  return Number.isFinite(numeric) && numeric !== 0
    ? numeric
    : a.teamNumber.localeCompare(b.teamNumber);
}

export function planRoundFeedback(input: Readonly<{
  tournamentName: string;
  format: "4v4" | "6v6";
  roundNumber: number;
  pairings: readonly RoundPairingRecord[];
}>): RoundFeedbackPlan {
  const isChampionship = input.pairings.some((pairing) => pairing.isChampionship);
  const roundLabel = feedbackRoundLabel({ isChampionship, roundNumber: input.roundNumber });
  const roundSegment = fileSegment(roundLabel.replace(/\s+/g, "-"), "Round");
  const archiveName = `${fileSegment(input.tournamentName.replace(/\s+/g, "-"), "Tournament")}-${roundSegment}-Feedback.zip`;

  const documents: PlannedDocument[] = [];
  const skipped: SkippedBallot[] = [];
  const generalComments: GeneralCommentsReview[] = [];
  const usedPaths = new Set<string>();
  let eligibleBallots = 0;

  const pairings = [...input.pairings].sort((a, b) => compareTeams(a.prosecutionTeam, b.prosecutionTeam));
  for (const pairing of pairings) {
    const label = pairingLabel(pairing);
    if (pairing.ballots.length === 0) {
      skipped.push({ pairingLabel: label, judgeName: null, reason: "No Ballot entered" });
      continue;
    }
    const ballots = [...pairing.ballots].sort((a, b) => a.judgeName.localeCompare(b.judgeName));
    for (const ballot of ballots) {
      if (!isEligibleBallot(ballot)) {
        skipped.push({ pairingLabel: label, judgeName: ballot.judgeName, reason: skipReason(ballot) });
        continue;
      }
      eligibleBallots += 1;
      const generalText = ballot.generalComments ?? "";
      if (generalText.trim()) {
        generalComments.push({
          ballotId: ballot.id,
          judgeName: ballot.judgeName,
          pairingLabel: label,
          prosecutionTeam: pairing.prosecutionTeam,
          defenseTeam: pairing.defenseTeam,
          text: generalText,
        });
      }
      const source: JudgeFeedbackSource = {
        tournamentName: input.tournamentName,
        format: input.format,
        roundNumber: pairing.roundNumber,
        isChampionship: pairing.isChampionship,
        prosecutionTeam: pairing.prosecutionTeam,
        defenseTeam: pairing.defenseTeam,
        judgeName: ballot.judgeName,
        lifecycleStatus: ballot.lifecycleStatus,
        roleAssignments: pairing.roleAssignments,
        comments: ballot.comments,
        generalComments: generalText,
      };
      for (const side of ["P", "D"] as const) {
        const team = side === "P" ? pairing.prosecutionTeam : pairing.defenseTeam;
        const teamSegment = `Team-${fileSegment(team.teamNumber, "Unnumbered")}`;
        const judgeSegment = fileSegment(ballot.judgeName.replace(/\s+/g, "-"), "Judge");
        const base = `${roundSegment}/${teamSegment}/${roundSegment}-${caseSideLabel(side).ascii}-${teamSegment}-${judgeSegment}`;
        let path = `${base}.pdf`;
        for (let copy = 2; usedPaths.has(path.toLowerCase()); copy += 1) {
          path = `${base}-${copy}.pdf`;
        }
        usedPaths.add(path.toLowerCase());
        documents.push({ ballotId: ballot.id, side, path, source });
      }
    }
  }
  return { roundLabel, archiveName, eligibleBallots, documents, skipped, generalComments };
}
