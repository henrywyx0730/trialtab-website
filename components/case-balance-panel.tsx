"use client";

import { useState } from "react";

import type {
  CaseBalanceRow,
  CaseBalanceSummary,
} from "@/lib/standings/case-balance";

type BalanceViewMode = "ballots" | "trials";

function formatPercent(count: number, total: number) {
  if (total <= 0) return "0.0%";
  return `${((count / total) * 100).toFixed(1)}%`;
}

function widthPercent(count: number, total: number) {
  if (total <= 0) return "0%";
  return `${(count / total) * 100}%`;
}

function formatAveragePd(averagePd: number | null) {
  if (averagePd === null) {
    return <span className="text-neutral-500">—</span>;
  }
  if (Math.abs(averagePd) < 0.005) {
    return <span className="font-semibold text-neutral-600">Even 0.00</span>;
  }
  if (averagePd > 0) {
    return (
      <span className="font-semibold text-black">
        P +{averagePd.toFixed(2)}
      </span>
    );
  }
  return (
    <span className="font-semibold text-[#0727bd]">
      D +{Math.abs(averagePd).toFixed(2)}
    </span>
  );
}

function renderRow(row: CaseBalanceRow, isSummary: boolean, mode: BalanceViewMode) {
  const countText =
    mode === "trials" ? `${row.scored} / ${row.total}` : String(row.scored);

  return (
    <tr
      key={row.label}
      className={
        isSummary
          ? "border-y border-black bg-neutral-50 font-semibold text-black"
          : "border-b border-neutral-200 text-neutral-800"
      }
    >
      <td className="py-2.5 pr-3 font-semibold text-black">{row.label}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">{countText}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">
        {row.prosecutionWins}{" "}
        <span className="text-xs text-neutral-500">
          · {formatPercent(row.prosecutionWins, row.scored)}
        </span>
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums">
        {row.ties}{" "}
        <span className="text-xs text-neutral-500">
          · {formatPercent(row.ties, row.scored)}
        </span>
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums">
        {row.defenseWins}{" "}
        <span className="text-xs text-neutral-500">
          · {formatPercent(row.defenseWins, row.scored)}
        </span>
      </td>
      <td className="py-2.5 pl-3 text-right tabular-nums">
        {formatAveragePd(row.averagePd)}
      </td>
    </tr>
  );
}

export default function CaseBalancePanel({
  caseBalance,
}: Readonly<{
  caseBalance: CaseBalanceSummary;
}>) {
  const [mode, setMode] = useState<BalanceViewMode>("ballots");
  const dataset = mode === "ballots" ? caseBalance.ballots : caseBalance.trials;
  const summary = dataset.all;
  const hasScored = summary.scored > 0;

  return (
    <section
      aria-labelledby="case-balance-heading"
      className="mt-10 border-t-2 border-black pt-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="case-balance-heading" className="text-xl font-semibold">
            Case Balance
          </h2>
          <p className="mt-1 text-sm tabular-nums text-neutral-600">
            {mode === "ballots"
              ? `${summary.scored} preliminary ${summary.scored === 1 ? "ballot" : "ballots"} submitted · Staff only`
              : `${summary.scored} of ${summary.total} preliminary ${summary.total === 1 ? "trial" : "trials"} scored · Staff only`}
          </p>
        </div>

        <div
          className="inline-flex overflow-hidden rounded-md border border-black bg-white"
          role="group"
          aria-label="Case balance view"
        >
          <button
            type="button"
            onClick={() => setMode("ballots")}
            aria-pressed={mode === "ballots"}
            className={`min-h-9 px-3.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
              mode === "ballots"
                ? "bg-black text-white"
                : "bg-white text-black hover:bg-neutral-100"
            }`}
          >
            Ballots
          </button>
          <button
            type="button"
            onClick={() => setMode("trials")}
            aria-pressed={mode === "trials"}
            className={`min-h-9 border-l border-black px-3.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
              mode === "trials"
                ? "bg-black text-white"
                : "bg-white text-black hover:bg-neutral-100"
            }`}
          >
            Trials
          </button>
        </div>
      </div>

      {!hasScored ? (
        <p className="mt-5 border-y border-neutral-200 py-8 text-center text-sm text-neutral-600">
          No submitted preliminary ballots yet. Case Balance appears once ballots are submitted.
        </p>
      ) : (
        <>
          <div className="mt-5 grid grid-cols-3 gap-4">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-600">
                <span className="inline-block h-2 w-2 rounded-full bg-black" />
                P wins
              </div>
              <div className="mt-1 flex items-baseline gap-2 tabular-nums">
                <span className="text-2xl font-bold tracking-tight text-black sm:text-3xl">
                  {summary.prosecutionWins}
                </span>
                <span className="text-xs font-medium text-neutral-500">
                  {formatPercent(summary.prosecutionWins, summary.scored)}
                </span>
              </div>
            </div>

            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-600">
                <span className="inline-block h-2 w-2 rounded-full bg-neutral-400" />
                Ties
              </div>
              <div className="mt-1 flex items-baseline gap-2 tabular-nums">
                <span className="text-2xl font-bold tracking-tight text-black sm:text-3xl">
                  {summary.ties}
                </span>
                <span className="text-xs font-medium text-neutral-500">
                  {formatPercent(summary.ties, summary.scored)}
                </span>
              </div>
            </div>

            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-600">
                <span className="inline-block h-2 w-2 rounded-full bg-[#0727bd]" />
                D wins
              </div>
              <div className="mt-1 flex items-baseline gap-2 tabular-nums">
                <span className="text-2xl font-bold tracking-tight text-[#0727bd] sm:text-3xl">
                  {summary.defenseWins}
                </span>
                <span className="text-xs font-medium text-neutral-500">
                  {formatPercent(summary.defenseWins, summary.scored)}
                </span>
              </div>
            </div>
          </div>

          <div
            className="mt-4 flex h-2.5 w-full overflow-hidden rounded-sm bg-neutral-200"
            role="img"
            aria-label={`Plaintiff wins ${formatPercent(summary.prosecutionWins, summary.scored)}, ties ${formatPercent(summary.ties, summary.scored)}, Defense wins ${formatPercent(summary.defenseWins, summary.scored)}`}
          >
            <div
              className="bg-black transition-[width] duration-150 motion-reduce:transition-none"
              style={{
                width: widthPercent(summary.prosecutionWins, summary.scored),
              }}
            />
            <div
              className="bg-neutral-400 transition-[width] duration-150 motion-reduce:transition-none"
              style={{
                width: widthPercent(summary.ties, summary.scored),
              }}
            />
            <div
              className="bg-[#0727bd] transition-[width] duration-150 motion-reduce:transition-none"
              style={{
                width: widthPercent(summary.defenseWins, summary.scored),
              }}
            />
          </div>

          <p className="mt-2.5 text-xs text-neutral-600">
            {mode === "ballots"
              ? "Counts submitted preliminary ballots only. Draft, reopened, All Loss, and Championship ballots are excluded."
              : "Each preliminary courtroom pairing counts once based on its submitted ballot majority (split panels count as a tie). All Loss and Championship pairings are excluded."}
          </p>

          <div className="-mx-5 mt-5 overflow-x-auto px-5 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-black text-xs font-semibold text-neutral-600">
                  <th scope="col" className="py-2 pr-3">
                    Round
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    {mode === "ballots" ? "Ballots" : "Trials"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    P wins
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Ties
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    D wins
                  </th>
                  <th scope="col" className="py-2 pl-3 text-right">
                    {mode === "ballots" ? "Avg. PD / ballot" : "Avg. PD / trial"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {dataset.rounds.map((row) => renderRow(row, false, mode))}
                {renderRow(summary, true, mode)}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
