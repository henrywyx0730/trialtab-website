"use client";

import { useEffect, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";

import {
  feedbackTeamLabel,
  NO_WRITTEN_COMMENTS,
  PARTICIPANT_NOT_RECORDED,
  type JudgeFeedbackDocument,
  type JudgeFeedbackEntry,
} from "@/lib/ballots/judge-ballot-feedback";

export type JudgeBallotFeedbackRecordProps = Readonly<{
  // null until a recipient team has been chosen: printing then produces only
  // an instruction, never Ballot content.
  document: JudgeFeedbackDocument | null;
  unsavedChanges?: boolean;
}>;

// The record exists in the DOM only while the page is being printed, so it
// never duplicates Ballot text for screen readers or page search. Printing is
// detected by "beforeprint" (rendered synchronously before layout) and by the
// print media query (print preview, PDF export, and emulated print media).
let beforePrintActive = false;

function subscribeToPrinting(onChange: () => void) {
  const media = window.matchMedia("print");
  const before = () => {
    beforePrintActive = true;
    flushSync(onChange);
  };
  const after = () => {
    beforePrintActive = false;
    onChange();
  };
  window.addEventListener("beforeprint", before);
  window.addEventListener("afterprint", after);
  media.addEventListener("change", onChange);
  return () => {
    window.removeEventListener("beforeprint", before);
    window.removeEventListener("afterprint", after);
    media.removeEventListener("change", onChange);
  };
}

function isPrinting() {
  return beforePrintActive || window.matchMedia("print").matches;
}

function groupEntries(entries: readonly JudgeFeedbackEntry[]) {
  const groups: { group: string | null; entries: JudgeFeedbackEntry[] }[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last && last.group === entry.group && entry.group !== null) {
      last.entries.push(entry);
    } else {
      groups.push({ group: entry.group, entries: [entry] });
    }
  }
  return groups;
}

// Short feedback sections are kept on one page. A long comment flows across
// pages instead (keeping its label with the first lines), so it never leaves a
// mostly empty page behind it.
function isLongComment(comment: string) {
  return comment.length > 900 || comment.split("\n").length > 12;
}

function FeedbackEntry({ entry }: Readonly<{ entry: JudgeFeedbackEntry }>) {
  const hasComment = entry.comment.trim() !== "";
  return (
    <div
      className={isLongComment(entry.comment) ? "feedback-print-entry feedback-print-entry-long" : "feedback-print-entry"}
      data-feedback-key={entry.key}
    >
      <div className="feedback-print-entry-heading">
        <h3>{entry.label}</h3>
        <p
          className={entry.participantName ? "feedback-print-participant" : "feedback-print-participant ballot-print-muted"}
          data-feedback-participant={entry.participantName ? "assigned" : "not-recorded"}
        >
          {entry.participantName ?? PARTICIPANT_NOT_RECORDED}
        </p>
      </div>
      <p
        className={hasComment ? "ballot-print-comment" : "ballot-print-comment ballot-print-muted"}
        data-feedback-comment={hasComment ? "written" : "empty"}
      >
        {hasComment ? entry.comment : NO_WRITTEN_COMMENTS}
      </p>
    </div>
  );
}

// Participant-facing Judge feedback for one team. Renders only the fields of
// JudgeFeedbackDocument, which has no score, total, result, or award data.
// Exported separately so it can be verified without a browser print.
export function JudgeFeedbackDocumentView(props: JudgeBallotFeedbackRecordProps) {
  const doc = props.document;
  if (!doc) {
    return (
      <article data-ballot-print-record="" data-feedback-record="unselected" className="ballot-print-record">
        <p className="ballot-print-brand">TrialTab · Judge Feedback</p>
        <p className="ballot-print-warning">
          Choose the recipient team in TrialTab before printing Judge feedback.
        </p>
      </article>
    );
  }
  return (
    <article
      data-ballot-print-record=""
      data-feedback-record={doc.side}
      className="ballot-print-record"
    >
      <header>
        <p className="ballot-print-brand">TrialTab · Judge Feedback</p>
        <h1>{doc.tournamentName}</h1>
        <p className="feedback-print-subtitle">{doc.roundLabel} — Judge Feedback</p>
        <dl>
          <div><dt>Team</dt><dd data-feedback-team="">{feedbackTeamLabel(doc.team)}</dd></div>
          <div><dt>Side</dt><dd data-feedback-side="">{doc.sideLabel}</dd></div>
          <div><dt>Judge</dt><dd>{doc.judgeName ?? "—"}</dd></div>
        </dl>
        {doc.final ? null : (
          <p className="ballot-print-warning" data-feedback-draft="">
            This Ballot has not been submitted. Its feedback is not final.
          </p>
        )}
        {props.unsavedChanges ? (
          <p className="ballot-print-warning" data-print-unsaved="">
            This printout includes unsaved changes. It does not match the saved Ballot.
          </p>
        ) : null}
      </header>

      <section className="ballot-print-section" data-feedback-entries="">
        {groupEntries(doc.entries).map(({ group, entries }) =>
          group ? (
            <div key={`group:${entries[0].key}`} className="feedback-print-group">
              <h2>{group}</h2>
              {entries.map((entry) => (
                <FeedbackEntry key={entry.key} entry={entry} />
              ))}
            </div>
          ) : (
            <FeedbackEntry key={entries[0].key} entry={entries[0]} />
          )
        )}
      </section>

      {doc.generalComments !== null ? (
        <section className="ballot-print-section feedback-print-general">
          <h2>General Comments</h2>
          <p className="ballot-print-comment" data-print-general-comments="">
            {doc.generalComments}
          </p>
        </section>
      ) : null}
    </article>
  );
}

export const ADMINISTRATIVE_PRINT_NOTICE =
  "This administrative page is not printable. Use Feedback PDF to generate a confidential team-specific feedback report.";

// Print output for an administrative page that shows confidential scoring
// (scores, totals, winners, margins) when no Feedback PDF is prepared. It
// replaces the whole page in print and PDF output; the screen is unchanged and
// no keyboard shortcut is intercepted.
export function AdministrativePrintNotice() {
  const printing = useSyncExternalStore(subscribeToPrinting, isPrinting, () => false);
  if (!printing) return null;
  return createPortal(
    <article
      data-ballot-print-record=""
      data-admin-print-notice=""
      className="ballot-print-record"
    >
      <p className="ballot-print-brand">TrialTab</p>
      <p className="ballot-print-warning">{ADMINISTRATIVE_PRINT_NOTICE}</p>
    </article>,
    document.body
  );
}

// Print/PDF output while a Ballot is open: the participant-facing feedback
// document for the chosen recipient team. Form controls (which hold the
// confidential scores and award nominations) never print; global print CSS
// shows only this element when it exists. It never writes anything.
export default function JudgeBallotFeedbackRecord(props: JudgeBallotFeedbackRecordProps) {
  const printing = useSyncExternalStore(subscribeToPrinting, isPrinting, () => false);
  const title = props.document?.title ?? null;

  // The browser proposes the document title as the PDF file name. Use a
  // neutral feedback title (no scores or results) while printing only.
  useEffect(() => {
    if (!title) return;
    let previous: string | null = null;
    const before = () => {
      previous = document.title;
      document.title = title;
    };
    const after = () => {
      if (previous !== null) document.title = previous;
      previous = null;
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      after();
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, [title]);

  if (!printing) return null;
  return createPortal(<JudgeFeedbackDocumentView {...props} />, document.body);
}
