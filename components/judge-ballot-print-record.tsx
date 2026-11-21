"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";

import type {
  AwardField,
  JudgePairing,
  ScoreField,
} from "@/lib/ballots/judge-ballot-portal";

type TeamSummary = JudgePairing["prosecutionTeam"];

export type JudgeBallotPrintRecordProps = Readonly<{
  tournamentName: string;
  format: "4v4" | "6v6";
  pairing: JudgePairing;
  judgeName: string | null;
  statusLabel: string;
  revisionNumber: number | null;
  unsavedChanges: boolean;
  scoreFields: readonly ScoreField[];
  awardFields: readonly AwardField[];
  generalComments: string;
  prosecutionTotal: number;
  defenseTotal: number;
  resultLabel: string;
  differential: number;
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

function teamLabel(team: TeamSummary) {
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

// A score is "entered" only when the field holds a value; a genuine 0 is a
// score, an empty field is not. Values are printed exactly as held.
function scoreText(field: ScoreField) {
  return field.value.trim() === "" ? null : field.value.trim();
}

function rowLabel(field: ScoreField) {
  if (field.slot === null) return field.label;
  if (field.category === "cross_exam") {
    return `Opposing Witness ${field.slot} · ${field.label}`;
  }
  return `Witness ${field.slot} · ${field.label}`;
}

const categoryOrder = ["direct_exam", "witness_direct", "witness_cross", "cross_exam"];

function sideRows(fields: readonly ScoreField[], side: "P" | "D") {
  const own = fields.filter((field) => field.side === side);
  const opening = own.filter((field) => field.category === "opening");
  const closing = own.filter((field) => field.category === "closing");
  const middle = own
    .filter((field) => field.slot !== null)
    .sort(
      (a, b) =>
        (a.slot ?? 0) - (b.slot ?? 0) ||
        categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category)
    );
  return [...opening, ...middle, ...closing];
}

function SideTable(props: Readonly<{
  side: "P" | "D";
  team: TeamSummary;
  fields: readonly ScoreField[];
  total: number;
}>) {
  const rows = sideRows(props.fields, props.side);
  const missing = rows.filter((field) => scoreText(field) === null).length;
  return (
    <section className="ballot-print-section" data-print-side={props.side}>
      <h2>
        {props.side === "P" ? "Prosecution" : "Defense"} · {teamLabel(props.team)}
      </h2>
      <table>
        <thead>
          <tr>
            <th scope="col">Score category</th>
            <th scope="col">Participant</th>
            <th scope="col" className="ballot-print-score">Score</th>
            <th scope="col">Comments</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((field) => {
            const score = scoreText(field);
            return (
              <tr key={field.key} data-print-score-key={field.key}>
                <th scope="row">{rowLabel(field)}</th>
                <td className={field.participantName ? undefined : "ballot-print-muted"}>
                  {field.participantName ?? "Unassigned"}
                </td>
                <td
                  className="ballot-print-score"
                  data-print-score-state={score === null ? "not-scored" : "scored"}
                >
                  {score ?? <span className="ballot-print-muted">Not scored</span>}
                </td>
                <td className="ballot-print-comment">
                  {field.comment.trim() ? field.comment : <span className="ballot-print-muted">—</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={2}>
              {props.side === "P" ? "Prosecution" : "Defense"} total
              {missing > 0 ? ` (${missing} not scored)` : ""}
            </th>
            <td className="ballot-print-score" data-print-total={props.side}>
              {props.total}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

function AwardTable(props: Readonly<{
  category: "attorney" | "witness";
  fields: readonly AwardField[];
}>) {
  const rows = props.fields
    .filter((award) => award.category === props.category)
    .sort((a, b) => a.rank - b.rank);
  return (
    <div className="ballot-print-award">
      <h3>{props.category === "attorney" ? "Outstanding Attorneys" : "Outstanding Witnesses"}</h3>
      <table>
        <thead>
          <tr>
            <th scope="col">Rank</th>
            <th scope="col">Side</th>
            <th scope="col">Student name</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((award) => {
            const empty = !award.side && !award.studentName.trim();
            return (
              <tr key={award.key} data-print-award-key={award.key}>
                <th scope="row">{award.rank}</th>
                <td>{award.side || <span className="ballot-print-muted">—</span>}</td>
                <td>
                  {empty || !award.studentName.trim() ? (
                    <span className="ballot-print-muted">Not ranked</span>
                  ) : (
                    award.studentName
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Print/PDF record of the Ballot currently open in the Judge Portal. Form
// controls print inconsistently across browsers (values hidden, textareas
// clipped to their visible area), so printing shows this plain-text record
// instead. It is rendered from the same editor state the Judge sees and never
// writes anything. Global print CSS shows only this element when it exists.
export default function JudgeBallotPrintRecord(props: JudgeBallotPrintRecordProps) {
  const printing = useSyncExternalStore(subscribeToPrinting, isPrinting, () => false);
  const [printedAt, setPrintedAt] = useState(() => new Date().toLocaleString());

  useEffect(() => {
    const stamp = () => setPrintedAt(new Date().toLocaleString());
    window.addEventListener("beforeprint", stamp);
    return () => window.removeEventListener("beforeprint", stamp);
  }, []);

  if (!printing) return null;

  const pairing = props.pairing;
  return createPortal(
    <article data-ballot-print-record="" className="ballot-print-record">
      <header>
        <p className="ballot-print-brand">TrialTab · Judge Ballot</p>
        <h1>
          {props.tournamentName} ·{" "}
          {pairing.isChampionship ? "Championship" : `Round ${pairing.roundNumber}`}
        </h1>
        <dl>
          <div><dt>Prosecution</dt><dd>{teamLabel(pairing.prosecutionTeam)}</dd></div>
          <div><dt>Defense</dt><dd>{teamLabel(pairing.defenseTeam)}</dd></div>
          <div><dt>Courtroom</dt><dd>{pairing.room || "Not assigned"}</dd></div>
          <div><dt>Judge</dt><dd>{props.judgeName || "—"}</dd></div>
          <div><dt>Format</dt><dd>{props.format}</dd></div>
          <div>
            <dt>Status</dt>
            <dd data-print-status="">
              {props.statusLabel}
              {props.revisionNumber !== null ? ` · revision ${props.revisionNumber}` : ""}
            </dd>
          </div>
          <div><dt>Printed</dt><dd>{printedAt}</dd></div>
        </dl>
        {props.unsavedChanges ? (
          <p className="ballot-print-warning" data-print-unsaved="">
            This printout includes unsaved changes. It does not match the saved Ballot.
          </p>
        ) : null}
      </header>

      <SideTable side="P" team={pairing.prosecutionTeam} fields={props.scoreFields} total={props.prosecutionTotal} />
      <SideTable side="D" team={pairing.defenseTeam} fields={props.scoreFields} total={props.defenseTotal} />

      <section className="ballot-print-section">
        <h2>Result</h2>
        <p data-print-result="">
          {props.resultLabel} · Prosecution {props.prosecutionTotal} · Defense {props.defenseTotal} ·
          Differential {props.differential}
        </p>
      </section>

      <section className="ballot-print-section" data-print-awards="">
        <h2>Individual Awards</h2>
        <div className="ballot-print-awards">
          <AwardTable category="attorney" fields={props.awardFields} />
          <AwardTable category="witness" fields={props.awardFields} />
        </div>
      </section>

      <section className="ballot-print-section">
        <h2>General comments</h2>
        <p className="ballot-print-comment" data-print-general-comments="">
          {props.generalComments.trim() ? props.generalComments : <span className="ballot-print-muted">None</span>}
        </p>
      </section>
    </article>,
    document.body
  );
}
