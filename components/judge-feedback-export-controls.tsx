"use client";

import { useId } from "react";

import {
  feedbackTeamLabel,
  type FeedbackSide,
} from "@/lib/ballots/judge-ballot-feedback";
import type { TeamSummary } from "@/lib/ballots/judge-ballot-portal";
import { caseSideLabel } from "@/lib/case-sides";

// Controls for the participant-facing Judge feedback PDF. The recipient team
// must be chosen explicitly (there is no default team), and General Comments,
// which can discuss both teams, are included by default and can be excluded.
export default function JudgeFeedbackExportControls(props: Readonly<{
  prosecutionTeam: TeamSummary;
  defenseTeam: TeamSummary;
  recipient: FeedbackSide | "";
  onRecipientChange: (recipient: FeedbackSide | "") => void;
  includeGeneralComments: boolean;
  onIncludeGeneralCommentsChange: (include: boolean) => void;
  hasGeneralComments: boolean;
  // Shown for review where the General Comments are not already on screen.
  generalCommentsPreview?: string;
  onPrint: () => void;
}>) {
  const id = useId();
  const recipientId = `${id}-recipient`;
  const generalId = `${id}-general`;
  const helpId = `${id}-help`;
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-neutral-300 p-3 text-sm"
      data-feedback-export=""
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label htmlFor={recipientId} className="block min-w-0 flex-1 font-medium">
          Feedback for
          <select
            id={recipientId}
            value={props.recipient}
            onChange={(event) =>
              props.onRecipientChange(event.target.value as FeedbackSide | "")
            }
            className="mt-1 min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          >
            <option value="">Choose recipient team</option>
            <option value="P">{caseSideLabel("P").full} · {feedbackTeamLabel(props.prosecutionTeam)}</option>
            <option value="D">{caseSideLabel("D").full} · {feedbackTeamLabel(props.defenseTeam)}</option>
          </select>
        </label>
        <button
          type="button"
          onClick={props.onPrint}
          disabled={!props.recipient}
          className="min-h-11 rounded-lg border border-black px-4 py-2 font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Print Feedback / Save PDF
        </button>
      </div>
      <label htmlFor={generalId} className="flex items-start gap-2">
        <input
          id={generalId}
          type="checkbox"
          checked={props.includeGeneralComments && props.hasGeneralComments}
          disabled={!props.hasGeneralComments}
          onChange={(event) => props.onIncludeGeneralCommentsChange(event.target.checked)}
          aria-describedby={helpId}
          className="mt-0.5 h-4 w-4"
        />
        <span>
          <span className="font-medium">Include General Comments</span>
          <span id={helpId} className="block text-xs text-neutral-600">
            {props.hasGeneralComments
              ? "General Comments may discuss both teams. Uncheck to exclude them for this team."
              : "This Ballot has no General Comments."}
          </span>
        </span>
      </label>
      {props.generalCommentsPreview !== undefined && props.hasGeneralComments ? (
        <div>
          <p className="text-xs font-semibold text-neutral-700">General Comments (for review)</p>
          <p
            className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded border border-neutral-200 bg-neutral-50 p-2 text-sm"
            data-feedback-general-preview=""
          >
            {props.generalCommentsPreview}
          </p>
        </div>
      ) : null}
      <p className="text-xs text-neutral-600">
        Includes only the selected team&apos;s written comments. Scores, totals,
        results, and Individual Awards are never included.
      </p>
    </div>
  );
}
