"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";

import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import {
  PUBLIC_TRIALTAB_APPLICATION_MODE,
} from "@/lib/application-mode";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
} from "@/lib/authorization/admin-dashboard-client";
import {
  compareReconciliationSnapshots,
  type BallotPairComparison,
  type BallotReference,
  type BallotSelections,
  type CalculationCheck,
  type Category,
  type CorrespondenceBasis,
  type FieldComparison,
  type FieldStatus,
  type IntegrityReport,
  type PairingComparison,
  type ReconciliationReport,
  type TournamentSummary,
} from "@/lib/reconciliation/compare";
import {
  MINIMUM_COMPARISON_PASSPHRASE_LENGTH,
  downloadSnapshot,
  readSnapshotFile,
  requestReconciliationSnapshot,
} from "@/lib/reconciliation/reconciliation-client";
import type { ReconciliationSnapshot } from "@/lib/reconciliation/snapshot-format";


type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type Datasets = Readonly<{ official: ReconciliationSnapshot; beta: ReconciliationSnapshot }>;

// Every lookup below is keyed by enum values or by Map, never by text taken
// from an uploaded file.
const CATEGORY_TEXT = new Map<Category, string>([
  ["MATCH", "Matching values"],
  ["SCORING_DIFFERENCE", "Independent scoring difference"],
  ["CALCULATION_MISMATCH", "Calculation mismatch"],
  ["INCOMPLETE", "Missing or incomplete"],
  ["AMBIGUOUS", "Ambiguous correspondence"],
]);

const CATEGORY_STYLE = new Map<Category, string>([
  ["MATCH", "border-neutral-400 text-neutral-800"],
  ["SCORING_DIFFERENCE", "border-[#0727bd] bg-blue-50 text-[#0727bd]"],
  ["CALCULATION_MISMATCH", "border-red-800 bg-red-50 text-red-900"],
  ["INCOMPLETE", "border-amber-700 bg-amber-50 text-amber-950"],
  ["AMBIGUOUS", "border-amber-700 bg-amber-50 text-amber-950"],
]);

const FIELD_TEXT = new Map<FieldStatus, string>([
  ["MATCH", "Match"],
  ["SCORING_DIFFERENCE", "Different"],
  ["INCOMPLETE", "Incomplete"],
  ["NOT_COMPARABLE", "Not comparable"],
  ["INFORMATIONAL", "Information"],
]);

const FIELD_STYLE = new Map<FieldStatus, string>([
  ["MATCH", "border-neutral-400 text-neutral-800"],
  ["SCORING_DIFFERENCE", "border-[#0727bd] bg-blue-50 text-[#0727bd]"],
  ["INCOMPLETE", "border-amber-700 bg-amber-50 text-amber-950"],
  ["NOT_COMPARABLE", "border-amber-700 bg-amber-50 text-amber-950"],
  ["INFORMATIONAL", "border-neutral-300 text-neutral-600"],
]);

const CHECK_TEXT = new Map<CalculationCheck["status"], string>([
  ["VERIFIED", "Calculations verified"],
  ["MISMATCH", "Calculation mismatch"],
  ["NOT_VERIFIED", "Not verified"],
]);

const CHECK_STYLE = new Map<CalculationCheck["status"], string>([
  ["VERIFIED", "border-neutral-500 text-neutral-900"],
  ["MISMATCH", "border-red-800 bg-red-50 text-red-900"],
  ["NOT_VERIFIED", "border-amber-700 bg-amber-50 text-amber-950"],
]);

const STANDINGS_CHECK_TEXT = new Map<IntegrityReport["standings"], string>([
  ["VERIFIED", "standings recomputed and matching"],
  ["MISMATCH", "standings do not match a recomputation"],
  ["NOT_VERIFIED", "standings not verified"],
]);

const BASIS_TEXT = new Map<CorrespondenceBasis, string>([
  ["JUDGE_NAME", "Matched by Judge name"],
  ["ASSIGNMENT_POSITION", "Matched by assignment position"],
  ["ONLY_REMAINING", "Matched as the only remaining Ballot on each side"],
  ["EXPLICIT", "Selected explicitly"],
]);

const VALUE_LABELS = new Map([
  ["SUBMITTED", "Submitted"],
  ["DRAFT", "Draft"],
  ["REOPENED", "Reopened"],
  ["PRESIDING", "Presiding"],
  ["SCORING", "Scoring"],
  ["TIE", "Tie"],
]);

function Label({ text, style }: Readonly<{ text: string; style: string }>) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded border px-2 py-0.5 text-xs font-semibold ${style}`}>
      {text}
    </span>
  );
}

function CategoryLabel({ category }: Readonly<{ category: Category }>) {
  return <Label text={CATEGORY_TEXT.get(category) ?? category} style={CATEGORY_STYLE.get(category) ?? ""} />;
}

function FieldLabel({ status }: Readonly<{ status: FieldStatus }>) {
  return <Label text={FIELD_TEXT.get(status) ?? status} style={FIELD_STYLE.get(status) ?? ""} />;
}

function CheckLabel({ check, prefix }: Readonly<{ check: CalculationCheck | null; prefix: string }>) {
  if (!check) return null;
  return (
    <Label
      text={`${prefix}: ${(CHECK_TEXT.get(check.status) ?? check.status).toLowerCase()}`}
      style={CHECK_STYLE.get(check.status) ?? ""}
    />
  );
}

function valueLabel(field: FieldComparison, value: string | null) {
  if (value === null) return "—";
  if (field.label === "Winner" && (value === "P" || value === "D")) {
    return value === "P" ? "Prosecution" : "Defense";
  }
  return VALUE_LABELS.get(value) ?? value;
}

function AccessState({ state }: Readonly<{ state: PageState }>) {
  const { homeLink } = useOperationsNavigation();
  if (state.kind === "LOADING") {
    return (
      <section className="flex min-h-[65vh] items-center justify-center" role="status">
        <div className="text-center">
          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
          <p className="mt-4 text-sm font-medium">Loading Scoring Reconciliation...</p>
        </div>
      </section>
    );
  }
  const anonymous = state.kind === "ANONYMOUS";
  const unavailable = state.kind === "UNAVAILABLE";
  return (
    <section className="flex min-h-[65vh] items-center py-16">
      <div className="max-w-xl border-l-4 border-black pl-6">
        <h1 className="text-3xl font-semibold">
          {anonymous ? "Sign in to continue" : unavailable ? "Reconciliation unavailable" : "Admin access required"}
        </h1>
        <p className="mt-4 leading-7 text-neutral-700">
          {anonymous
            ? "Scoring Reconciliation requires a current TrialTab Session."
            : unavailable
              ? "TrialTab could not verify the current Session and tournament access. No cached authority was used."
              : "Your account does not currently have ADMIN membership in an available tournament."}
        </p>
        <Link
          href={anonymous ? "/login" : homeLink.href}
          className="mt-6 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
        >
          {anonymous ? "Sign in" : homeLink.returnLabel}
        </Link>
      </div>
    </section>
  );
}

function OfficialModeNotice() {
  return (
    <section className="flex min-h-[65vh] items-center py-16">
      <div className="max-w-xl border-l-4 border-black pl-6">
        <h1 className="text-3xl font-semibold">Scoring Reconciliation runs in Beta Testing</h1>
        <p className="mt-4 leading-7 text-neutral-700">
          Official Scoring remains the authoritative record. To compare results, download a
          reconciliation snapshot from Standings / Export and open it in Beta Testing.
        </p>
        <Link
          href="/standings"
          className="mt-6 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
        >
          Open Standings / Export
        </Link>
      </div>
    </section>
  );
}

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

function countText(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function FieldTable({
  caption,
  fields,
  showMatching,
}: Readonly<{ caption: string; fields: readonly FieldComparison[]; showMatching: boolean }>) {
  const visible = fields.filter((entry) => showMatching || entry.status !== "MATCH");
  if (fields.length === 0) return null;
  if (visible.length === 0) {
    return <p className="mt-3 text-sm text-neutral-600">All {fields.length} fields match.</p>;
  }
  return (
    <>
      {/* Narrow screens stack each field so both values stay visible. */}
      <ul aria-label={caption} className="mt-3 divide-y divide-neutral-200 border-y border-neutral-200 sm:hidden">
        {visible.map((entry) => (
          <li key={entry.label} className="py-3">
            <div className="flex items-start justify-between gap-3">
              <p className="break-words text-sm font-medium">{entry.label}</p>
              <FieldLabel status={entry.status} />
            </div>
            {entry.note ? <p className="mt-1 text-xs text-neutral-600">{entry.note}</p> : null}
            <dl className="mt-2 grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-neutral-600">Uploaded Official</dt>
                <dd className="break-words font-medium tabular-nums">{valueLabel(entry, entry.official)}</dd>
              </div>
              <div>
                <dt className="text-neutral-600">Beta</dt>
                <dd className="break-words font-medium tabular-nums">{valueLabel(entry, entry.beta)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      <div className="mt-3 hidden sm:block">
        <table className="w-full table-fixed border-collapse text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-neutral-300 text-sm text-neutral-600">
              <th scope="col" className="w-[36%] py-2 pr-3 font-semibold">Field</th>
              <th scope="col" className="w-[22%] py-2 pr-3 font-semibold">Uploaded Official</th>
              <th scope="col" className="w-[22%] py-2 pr-3 font-semibold">Beta</th>
              <th scope="col" className="w-[20%] py-2 font-semibold">Result</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((entry) => (
              <tr key={entry.label} className="border-b border-neutral-200 align-top">
                <th scope="row" className="break-words py-2 pr-3 font-medium">
                  {entry.label}
                  {entry.note ? (
                    <span className="mt-1 block text-xs font-normal text-neutral-600">{entry.note}</span>
                  ) : null}
                </th>
                <td className="break-words py-2 pr-3 tabular-nums">{valueLabel(entry, entry.official)}</td>
                <td className="break-words py-2 pr-3 tabular-nums">{valueLabel(entry, entry.beta)}</td>
                <td className="py-2">
                  <FieldLabel status={entry.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function TournamentCard({
  title,
  note,
  summary,
}: Readonly<{ title: string; note: string; summary: TournamentSummary }>) {
  return (
    <div className="border-l-4 border-neutral-300 pl-4">
      <p className="text-sm font-semibold text-neutral-600">{title}</p>
      <p className="mt-1 break-words text-xl font-semibold">{summary.name}</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt className="text-neutral-600">Format</dt>
        <dd className="font-medium">{summary.format}</dd>
        <dt className="text-neutral-600">Rounds</dt>
        <dd className="font-medium">{summary.rounds}</dd>
        <dt className="text-neutral-600">Teams</dt>
        <dd className="font-medium">{summary.teams}</dd>
        <dt className="text-neutral-600">Preliminary pairings</dt>
        <dd className="font-medium">{summary.preliminaryPairings}</dd>
        <dt className="text-neutral-600">Ballots</dt>
        <dd className="font-medium">{summary.ballots}</dd>
        <dt className="text-neutral-600">Snapshot time</dt>
        <dd className="font-medium">{formatTime(summary.generatedAt)}</dd>
        <dt className="text-neutral-600">Origin</dt>
        <dd className="break-all font-medium">{summary.origin ?? "Local process"}</dd>
      </dl>
      <p className="mt-2 text-xs leading-5 text-neutral-600">{note}</p>
    </div>
  );
}

function CorrespondenceStep({
  report,
  confirmed,
  onConfirm,
}: Readonly<{ report: ReconciliationReport; confirmed: boolean; onConfirm: (value: boolean) => void }>) {
  const { correspondence } = report;
  const confirmId = useId();
  return (
    <section aria-labelledby="correspondence-heading" className="mt-10">
      <h2 id="correspondence-heading" className="text-2xl font-semibold">Tournament correspondence</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-700">
        Check that both datasets describe the same event before comparing them. Team numbers alone
        are not enough.
      </p>
      <div className="mt-5 grid gap-6 sm:grid-cols-2">
        <TournamentCard
          title="Uploaded file labelled Official · unsigned"
          note="Operator-supplied. Its Official label, origin, and contents are self-reported and not proof of where it came from."
          summary={correspondence.tournaments.official}
        />
        <TournamentCard
          title="Beta Testing · read live from this deployment"
          note="Read now from this deployment for the selected Beta tournament."
          summary={correspondence.tournaments.beta}
        />
      </div>

      <ul aria-label="Correspondence checks" className="mt-6 divide-y divide-neutral-200 border-y border-neutral-300">
        {correspondence.checks.map((check) => (
          <li key={check.label} className="py-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="font-medium">{check.label}</p>
              <Label
                text={check.passed ? "Consistent" : check.blocking ? "Inconsistent" : "Review"}
                style={
                  check.passed
                    ? "border-neutral-400 text-neutral-800"
                    : check.blocking
                      ? "border-red-800 bg-red-50 text-red-900"
                      : "border-amber-700 bg-amber-50 text-amber-950"
                }
              />
            </div>
            <dl className="mt-1 grid grid-cols-2 gap-3 text-neutral-700">
              <div>
                <dt className="sr-only">Uploaded Official</dt>
                <dd className="break-words">Uploaded: {check.official}</dd>
              </div>
              <div>
                <dt className="sr-only">Beta</dt>
                <dd className="break-words">Beta: {check.beta}</dd>
              </div>
            </dl>
            {check.note ? <p className="mt-1 text-xs text-neutral-600">{check.note}</p> : null}
          </li>
        ))}
      </ul>

      {correspondence.status === "REJECTED" ? (
        <p className="mt-5 border-l-4 border-red-800 pl-4 text-sm font-semibold text-red-900" role="alert">
          These datasets cannot be compared: they do not describe the same tournament setup. Choose
          the matching Beta tournament or the correct Official snapshot file.
        </p>
      ) : (
        <div className="mt-5">
          {correspondence.namesDiffer ? (
            <p className="mb-3 border-l-4 border-amber-700 pl-4 text-sm font-semibold text-amber-950" role="alert">
              The tournament names differ. Confirm only if both datasets are the same event.
            </p>
          ) : null}
          <label htmlFor={confirmId} className="flex min-h-11 items-start gap-3 text-sm font-medium">
            <input
              id={confirmId}
              type="checkbox"
              checked={confirmed}
              onChange={(event) => onConfirm(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#0727bd]"
            />
            <span>
              I confirm that the uploaded file and the Beta tournament “{correspondence.tournaments.beta.name}”
              describe the same event.
            </span>
          </label>
        </div>
      )}
    </section>
  );
}

function IntegrityCard({
  title,
  caveat,
  integrity,
}: Readonly<{ title: string; caveat: string; integrity: IntegrityReport }>) {
  return (
    <div className="border-l-4 border-neutral-300 pl-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-neutral-600">{title}</p>
        <Label text={CHECK_TEXT.get(integrity.status) ?? integrity.status} style={CHECK_STYLE.get(integrity.status) ?? ""} />
      </div>
      <p className="mt-2 text-sm">
        {countText(integrity.countedBallots, "counted Ballot")} checked ·{" "}
        {STANDINGS_CHECK_TEXT.get(integrity.standings) ?? integrity.standings}
      </p>
      {[...integrity.reasons, ...integrity.issues.slice(0, 8).map((issue) => `${issue.location}: ${issue.message}`)].length ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-700">
          {integrity.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
          {integrity.issues.slice(0, 8).map((issue) => (
            <li key={`${issue.location}-${issue.code}`}>
              {issue.location}: {issue.message}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-2 text-xs leading-5 text-neutral-600">{caveat}</p>
    </div>
  );
}

function describeBallot(ballot: BallotReference) {
  const position = ballot.position ? ` · ${VALUE_LABELS.get(ballot.position) ?? ballot.position}` : "";
  return `${ballot.judgeName}${position} · ${VALUE_LABELS.get(ballot.lifecycleStatus) ?? ballot.lifecycleStatus}`;
}

function BallotSelection({
  pairing,
  onSelect,
  onReset,
  hasExplicit,
}: Readonly<{
  pairing: PairingComparison;
  onSelect: (officialIndex: number, betaIndex: number | null) => void;
  onReset: () => void;
  hasExplicit: boolean;
}>) {
  const baseId = useId();
  if (pairing.officialBallots.length === 0 || pairing.betaBallots.length === 0) return null;
  const current = new Map<number, number | null>();
  for (const pair of pairing.ballots) {
    if (pair.official && pair.beta) current.set(pair.official.index, pair.beta.index);
    else if (pair.official && !pair.beta && pair.category !== "AMBIGUOUS") current.set(pair.official.index, null);
  }
  return (
    <fieldset className="mt-4 border-t border-neutral-200 pt-4">
      <legend className="text-sm font-semibold">Ballot correspondence</legend>
      <p className="mt-1 text-xs leading-5 text-neutral-600">
        Different Judges may score the same pairing. Choose which Beta Ballot corresponds to each
        uploaded Official Ballot.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {pairing.officialBallots.map((ballot) => {
          const id = `${baseId}-${ballot.index}`;
          const value = current.has(ballot.index) ? String(current.get(ballot.index) ?? "none") : "";
          return (
            <div key={ballot.index}>
              <label htmlFor={id} className="block text-sm">
                Beta Ballot for {describeBallot(ballot)}
              </label>
              <select
                id={id}
                value={value}
                onChange={(event) =>
                  onSelect(ballot.index, event.target.value === "none" ? null : Number(event.target.value))
                }
                className="mt-1 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              >
                {value === "" ? <option value="">Select a Beta Ballot</option> : null}
                {pairing.betaBallots.map((candidate) => (
                  <option key={candidate.index} value={String(candidate.index)}>
                    {describeBallot(candidate)}
                  </option>
                ))}
                <option value="none">No corresponding Beta Ballot</option>
              </select>
            </div>
          );
        })}
      </div>
      {hasExplicit ? (
        <button
          type="button"
          onClick={onReset}
          className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-[#0727bd] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
        >
          Use automatic correspondence
        </button>
      ) : null}
    </fieldset>
  );
}

function BallotPairDetail({
  pair,
  showMatching,
}: Readonly<{ pair: BallotPairComparison; showMatching: boolean }>) {
  const title = `${pair.official ? pair.official.judgeName : "No uploaded Ballot"} ↔ ${pair.beta ? pair.beta.judgeName : "No Beta Ballot"}`;
  return (
    <article className="border-t border-neutral-200 py-4" aria-label={`Ballot comparison: ${title}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="break-words font-semibold">{title}</h4>
        <CategoryLabel category={pair.category} />
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {pair.basis ? (
          <Label text={BASIS_TEXT.get(pair.basis) ?? pair.basis} style="border-neutral-300 text-neutral-700" />
        ) : null}
        <CheckLabel check={pair.calculation.official} prefix="Uploaded file" />
        <CheckLabel check={pair.calculation.beta} prefix="Beta" />
      </div>
      {pair.reasons.length ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-700">
          {pair.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
      <FieldTable caption={`Field comparison: ${title}`} fields={pair.fields} showMatching={showMatching} />
    </article>
  );
}

function pairingTitle(pairing: PairingComparison) {
  const round = pairing.championship ? "Championship" : `Round ${pairing.roundNumber}`;
  return `${round} · P ${pairing.prosecutionTeamNumber} v D ${pairing.defenseTeamNumber}`;
}

function PairingDetail({
  pairing,
  showMatching,
  hasExplicit,
  onSelect,
  onReset,
}: Readonly<{
  pairing: PairingComparison;
  showMatching: boolean;
  hasExplicit: boolean;
  onSelect: (officialIndex: number, betaIndex: number | null) => void;
  onReset: () => void;
}>) {
  return (
    <details open={pairing.category !== "MATCH"} className="group border-b border-neutral-300 py-1">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-3 py-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]">
        <span className="flex items-center gap-2 font-semibold">
          <span aria-hidden="true" className="text-neutral-500 group-open:rotate-90 motion-safe:transition-transform">›</span>
          {pairingTitle(pairing)}
          <span className="text-sm font-normal text-neutral-600">
            · {countText(pairing.officialBallots.length, "uploaded Ballot")} · {countText(pairing.betaBallots.length, "Beta Ballot")}
          </span>
        </span>
        <CategoryLabel category={pairing.category} />
      </summary>
      <div className="pb-4 pl-5">
        {pairing.reasons.length ? (
          <ul className="list-disc space-y-1 pl-5 text-sm text-neutral-700">
            {pairing.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        <FieldTable caption={`Pairing fields for ${pairingTitle(pairing)}`} fields={pairing.fields} showMatching={showMatching} />
        <BallotSelection pairing={pairing} onSelect={onSelect} onReset={onReset} hasExplicit={hasExplicit} />
        {pairing.ballots.map((pair) => (
          <BallotPairDetail key={pair.key} pair={pair} showMatching={showMatching} />
        ))}
      </div>
    </details>
  );
}

const AGREEMENT_TEXT = new Map<ReconciliationReport["agreement"]["status"], { title: string; description: string; style: string }>([
  [
    "IDENTICAL",
    {
      title: "The two datasets agree",
      description: "Every corresponding Ballot, score, comment fingerprint, and pairing record has the same value.",
      style: "border-neutral-800",
    },
  ],
  [
    "SCORING_DIFFERENCES",
    {
      title: "Independent scoring differences",
      description: "Corresponding Ballots carry different scores. Different Judges may legitimately disagree; this is not a calculation error.",
      style: "border-[#0727bd]",
    },
  ],
  [
    "INCOMPLETE",
    {
      title: "Not fully comparable yet",
      description: "Some records are missing, not yet counted, need an explicit Ballot selection, or contain a calculation mismatch.",
      style: "border-amber-700",
    },
  ],
  [
    "NOT_COMPARED",
    {
      title: "Not compared",
      description: "Confirm tournament correspondence to compare the datasets.",
      style: "border-neutral-300",
    },
  ],
]);

const STANDINGS_TEXT = new Map<ReconciliationReport["standings"]["status"], [string, string]>([
  ["IDENTICAL", ["Identical", "border-neutral-400 text-neutral-800"]],
  ["SCORING_DIFFERENCES", ["Differ because scores differ", "border-[#0727bd] bg-blue-50 text-[#0727bd]"]],
  ["CALCULATION_MISMATCH", ["Calculation mismatch", "border-red-800 bg-red-50 text-red-900"]],
  ["NOT_COMPARED", ["Not compared", "border-amber-700 bg-amber-50 text-amber-950"]],
]);

function ComparisonResults({
  datasets,
  report,
  selections,
  onSelect,
  onReset,
}: Readonly<{
  datasets: Datasets;
  report: ReconciliationReport;
  selections: BallotSelections;
  onSelect: (pairingKey: string, officialIndex: number, betaIndex: number | null) => void;
  onReset: (pairingKey: string) => void;
}>) {
  const [round, setRound] = useState("ALL");
  const [showMatching, setShowMatching] = useState(false);
  const roundFilterId = useId();
  const rounds = useMemo(
    () => [...new Set(report.pairings.map((entry) => (entry.championship ? "C" : String(entry.roundNumber))))],
    [report]
  );
  const pairings = report.pairings.filter(
    (entry) => round === "ALL" || (entry.championship ? "C" : String(entry.roundNumber)) === round
  );
  const agreement = AGREEMENT_TEXT.get(report.agreement.status)!;
  const standings = STANDINGS_TEXT.get(report.standings.status)!;

  return (
    <section aria-labelledby="agreement-heading" className="mt-10">
      <h2 id="agreement-heading" className="text-2xl font-semibold">Scoring agreement</h2>
      <div className={`mt-5 border-l-4 pl-5 ${agreement.style}`} role="status" aria-live="polite">
        <p className="text-sm font-semibold text-neutral-600">Across the two datasets</p>
        <p className="mt-1 text-2xl font-semibold">{agreement.title}</p>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-700">{agreement.description}</p>
        {report.agreement.reasons.length ? (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-700">
            {report.agreement.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-5">
          {[...CATEGORY_TEXT].map(([category, text]) => (
            <div key={category}>
              <dt className="text-neutral-600">{text}</dt>
              <dd className="font-semibold">{countText(report.counts[category], "pairing")}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 max-w-3xl text-xs leading-5 text-neutral-600">
          This compares the contents of an uploaded, unsigned file with data read from this Beta
          deployment. It does not prove the file came from Official Scoring. Official Scoring itself
          remains the authoritative record.
        </p>
      </div>

      <div className="mt-8 flex flex-wrap items-end gap-x-8 gap-y-4">
        <label htmlFor={roundFilterId} className="text-sm">
          <span className="block text-neutral-600">Round</span>
          <select
            id={roundFilterId}
            value={round}
            onChange={(event) => setRound(event.target.value)}
            className="mt-1 rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm font-semibold focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          >
            <option value="ALL">All rounds</option>
            {rounds.map((value) => (
              <option key={value} value={value}>
                {value === "C" ? "Championship" : `Round ${value}`}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={showMatching}
            onChange={(event) => setShowMatching(event.target.checked)}
            className="h-4 w-4 accent-[#0727bd]"
          />
          Show matching fields
        </label>
        <button
          type="button"
          onClick={() => downloadSnapshot(datasets.beta)}
          className="inline-flex min-h-11 items-center rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
        >
          Download Beta snapshot
        </button>
      </div>

      <section aria-label="Per-pairing comparison" className="mt-4 border-t border-neutral-300">
        {pairings.length === 0 ? (
          <p className="py-6 text-sm text-neutral-600">No pairings in this selection.</p>
        ) : (
          pairings.map((entry) => (
            <PairingDetail
              key={entry.key}
              pairing={entry}
              showMatching={showMatching}
              hasExplicit={Boolean(selections.get(entry.key)?.size)}
              onSelect={(officialIndex, betaIndex) => onSelect(entry.key, officialIndex, betaIndex)}
              onReset={() => onReset(entry.key)}
            />
          ))
        )}
      </section>

      <section aria-labelledby="standings-comparison" className="mt-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="standings-comparison" className="text-xl font-semibold">Standings across datasets</h3>
          <Label text={standings[0]} style={standings[1]} />
        </div>
        {report.standings.reasons.map((reason) => (
          <p key={reason} className="mt-2 text-sm text-neutral-700">{reason}</p>
        ))}
        <div className="mt-3 border-t border-neutral-300">
          {report.standings.rows.map((row) => (
            <div key={row.teamNumber} className="border-b border-neutral-200 py-3">
              <p className="font-semibold">Team {row.teamNumber}</p>
              <FieldTable
                caption={`Standings comparison for Team ${row.teamNumber}`}
                fields={row.fields}
                showMatching={showMatching}
              />
            </div>
          ))}
        </div>
      </section>
    </section>
  );
}

function ReconciliationWorkspace() {
  const { homeLink } = useOperationsNavigation();
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [tournamentId, setTournamentId] = useState("");
  const [officialFile, setOfficialFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [datasets, setDatasets] = useState<Datasets | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [selections, setSelections] = useState<BallotSelections>(new Map());
  const fileId = useId();
  const passphraseId = useId();
  const tournamentSelectId = useId();

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      if (result.kind !== "AUTHORIZED") {
        setPageState(result);
        return;
      }
      const selected = selectAuthorizedAdminTournament(
        result.tournaments,
        new URLSearchParams(window.location.search).get("tournamentId"),
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      setTournamentId(selected.id);
      setPageState(result);
    });
    return () => {
      active = false;
    };
  }, []);

  const report = useMemo(
    () =>
      datasets
        ? compareReconciliationSnapshots(datasets.official, datasets.beta, { confirmed, selections })
        : null,
    [datasets, confirmed, selections]
  );

  if (pageState.kind !== "AUTHORIZED") return <AccessState state={pageState} />;
  const selectedTournament = pageState.tournaments.find(({ id }) => id === tournamentId);

  function reset() {
    setDatasets(null);
    setConfirmed(false);
    setSelections(new Map());
  }

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working) return;
    setError("");
    reset();
    if (!officialFile) {
      setError("Choose the Official snapshot file.");
      return;
    }
    if (passphrase.trim().length < MINIMUM_COMPARISON_PASSPHRASE_LENGTH) {
      setError(`The comparison passphrase must be at least ${MINIMUM_COMPARISON_PASSPHRASE_LENGTH} characters.`);
      return;
    }
    setWorking(true);
    const official = await readSnapshotFile(officialFile);
    if (!official.ok) {
      setWorking(false);
      setError(`The Official snapshot could not be read: ${official.error}`);
      return;
    }
    const beta = await requestReconciliationSnapshot({ tournamentId, passphrase });
    setWorking(false);
    if (beta.kind !== "SUCCESS") {
      setError(
        beta.kind === "ANONYMOUS"
          ? "Your Session ended. Sign in again to continue."
          : beta.kind === "FORBIDDEN"
            ? "Your ADMIN access to this Beta tournament has changed."
            : beta.kind === "BLOCKED"
              ? "This tournament uses a ranking configuration that cannot be reconciled."
              : beta.kind === "INVALID"
                ? "Check the comparison passphrase and try again."
                : "TrialTab could not read the Beta tournament. Try again."
      );
      return;
    }
    setDatasets({ official: official.snapshot, beta: beta.snapshot });
  }

  function select(pairingKey: string, officialIndex: number, betaIndex: number | null) {
    setSelections((previous) => {
      const pairing = report?.pairings.find((entry) => entry.key === pairingKey);
      const next = new Map(previous);
      // Freeze the visible correspondence for this pairing, then apply the change.
      const mapping = new Map<number, number | null>(previous.get(pairingKey) ?? []);
      for (const pair of pairing?.ballots ?? []) {
        if (pair.official && pair.beta && !mapping.has(pair.official.index)) {
          mapping.set(pair.official.index, pair.beta.index);
        }
      }
      mapping.set(officialIndex, betaIndex);
      next.set(pairingKey, mapping);
      return next;
    });
  }

  function resetSelection(pairingKey: string) {
    setSelections((previous) => {
      const next = new Map(previous);
      next.delete(pairingKey);
      return next;
    });
  }

  return (
    <div className="py-8 sm:py-10">
      <section>
        <Link
          href={homeLink.href}
          className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
        >
          ← {homeLink.backLabel}
        </Link>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">Scoring Reconciliation</h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
          Compare an uploaded Official snapshot with this Beta tournament: check each dataset&apos;s
          calculations, then compare corresponding Ballots field by field.
        </p>
      </section>

      <p className="mt-6 max-w-3xl border-l-4 border-black pl-4 text-sm leading-6" role="note">
        <strong>Official Scoring is the authoritative live record.</strong> The uploaded file is an
        unsigned copy supplied by an operator. This page only compares two datasets; it never changes
        Official or Beta Ballots, standings, rankings, or assignments, and the uploaded file is read in
        this browser without being uploaded.
      </p>

      <form onSubmit={(event) => void load(event)} className="mt-8 grid gap-6 border-y border-neutral-300 py-6 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor={tournamentSelectId} className="block text-sm text-neutral-600">Beta tournament</label>
          <select
            id={tournamentSelectId}
            value={tournamentId}
            onChange={(event) => {
              setTournamentId(event.target.value);
              reset();
            }}
            className="mt-1 w-full max-w-md rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm font-semibold focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          >
            {pageState.tournaments.map((tournament) => (
              <option key={tournament.id} value={tournament.id}>
                {tournament.name} · {tournament.format}
              </option>
            ))}
          </select>
          {selectedTournament ? (
            <p className="mt-1 text-xs text-neutral-600">
              {selectedTournament.format} · {selectedTournament.rounds} rounds
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor={fileId} className="block text-sm font-medium">Official snapshot file</label>
          <input
            id={fileId}
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              setOfficialFile(event.target.files?.[0] ?? null);
              reset();
            }}
            aria-describedby={`${fileId}-help`}
            className="mt-2 block w-full text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:border-black file:bg-white file:px-4 file:py-2 file:text-sm file:font-semibold hover:file:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
          />
          <p id={`${fileId}-help`} className="mt-2 text-xs leading-5 text-neutral-600">
            Download it yourself from Official Scoring → Standings / Export → Reconciliation snapshot.
            The file is unsigned, so use only a file you obtained directly.
          </p>
        </div>
        <div>
          <label htmlFor={passphraseId} className="block text-sm font-medium">Comparison passphrase</label>
          <input
            id={passphraseId}
            type="password"
            autoComplete="off"
            minLength={MINIMUM_COMPARISON_PASSPHRASE_LENGTH}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            aria-describedby={`${passphraseId}-help`}
            className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          />
          <p id={`${passphraseId}-help`} className="mt-2 text-xs leading-5 text-neutral-600">
            Use the passphrase entered when the Official snapshot was downloaded. It only
            fingerprints comments and is never stored.
          </p>
        </div>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-4">
          <button
            type="submit"
            disabled={working}
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:cursor-not-allowed disabled:bg-neutral-500"
          >
            {working ? "Loading..." : "Load and check"}
          </button>
          {error ? (
            <p className="text-sm font-semibold text-red-800" role="alert">{error}</p>
          ) : null}
        </div>
      </form>

      {datasets && report ? (
        <>
          <CorrespondenceStep report={report} confirmed={confirmed} onConfirm={setConfirmed} />

          <section aria-labelledby="integrity-heading" className="mt-10">
            <h2 id="integrity-heading" className="text-2xl font-semibold">Calculation integrity</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-700">
              Each dataset is checked on its own: stored totals, winners, and margins are recomputed
              from the scores, and standings are recomputed from the counted Ballots with the current
              opponent-adjusted formula.
            </p>
            <div className="mt-5 grid gap-6 sm:grid-cols-2">
              <IntegrityCard
                title="Uploaded file labelled Official"
                caveat="Shows only whether the uploaded file is internally consistent, not that it is genuine."
                integrity={report.integrity.official}
              />
              <IntegrityCard
                title="Beta Testing"
                caveat="Read live from this deployment."
                integrity={report.integrity.beta}
              />
            </div>
          </section>

          {report.confirmed && report.correspondence.status === "CONSISTENT" ? (
            <ComparisonResults
              datasets={datasets}
              report={report}
              selections={selections}
              onSelect={select}
              onReset={resetSelection}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export default function ReconciliationPage() {
  const { navigation } = useOperationsNavigation();
  return (
    <TournamentOperationsShell navigation={navigation}>
      {PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official" ? <OfficialModeNotice /> : <ReconciliationWorkspace />}
    </TournamentOperationsShell>
  );
}
