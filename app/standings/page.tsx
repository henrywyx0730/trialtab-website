"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import CaseBalancePanel from "@/components/case-balance-panel";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import ReconciliationSnapshotExport from "@/components/reconciliation-snapshot-export";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import type { CaseBalanceSummary } from "@/lib/standings/case-balance";
import type {
  RankingFormulaMetadata,
  RankingFormulaVersion,
  StandingColumnKey,
} from "@/lib/standings/types";
import { formatStandingCell } from "@/lib/standings/presentation";

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
  rankingFormulaVersion: string;
  roles: readonly ("ADMIN" | "JUDGE" | "PARTICIPANT")[];
};

type Standing = {
  rank: number;
  teamId: string;
  teamNumber: string;
  teamName: string | null;
  W: number;
  rankingWins: number;
  rawWins: number;
  rawLosses: number;
  allLossPenaltyCount: number;
  CS?: number;
  OAP?: number;
  PD: number;
  S: number;
  opponents: string[];
};

const columnWidths: Record<StandingColumnKey, number> = {
  rank: 90,
  team: 310,
  rankingWins: 120,
  rawWins: 110,
  allLossPenaltyCount: 150,
  rawLosses: 80,
  CS: 90,
  OAP: 110,
  PD: 90,
  S: 140,
  opponents: 420,
};

function teamDisplay(standing: Standing) {
  return `Team ${standing.teamNumber}${standing.teamName ? ` · ${standing.teamName}` : ""}`;
}

function filenameText(value: string) {
  return value
    .trim()
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

async function requestStandings(tournamentId: string) {
  const response = await fetch(`/api/standings?tournamentId=${tournamentId}`);
  const data = await response.json();
  return { response, data };
}

function standingCell(
  standing: Standing,
  key: StandingColumnKey,
  version: RankingFormulaVersion
) {
  if (key === "rank") return `#${standing.rank}`;
  if (key === "team") return teamDisplay(standing);
  if (key === "opponents") return standing.opponents.join(", ") || "—";

  const value = standing[key as keyof Standing];
  return typeof value === "number"
    ? formatStandingCell(version, key, value)
    : "—";
}

function wrapCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
) {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";

  words.forEach((word) => {
    const nextLine = line ? `${line} ${word}` : word;

    if (context.measureText(nextLine).width <= maxWidth || !line) {
      line = nextLine;
      return;
    }

    lines.push(line);
    line = word;
  });

  if (line) lines.push(line);
  return lines;
}

export default function StandingsPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [standings, setStandings] = useState<Standing[]>([]);
  const [formula, setFormula] = useState<RankingFormulaMetadata | null>(null);
  const [caseBalance, setCaseBalance] = useState<CaseBalanceSummary | null>(null);
  const [message, setMessage] = useState("");

  const selectedTournament = useMemo(
    () =>
      tournaments.find(
        (tournament) => tournament.id === selectedTournamentId
      ),
    [tournaments, selectedTournamentId]
  );

  useEffect(() => {
    async function loadTournaments() {
      const res = await fetch("/api/tournaments");
      const data = await res.json();
      const adminTournaments = Array.isArray(data)
        ? data.filter((tournament: Tournament) => tournament.roles.includes("ADMIN"))
        : [];
      setTournaments(adminTournaments);
      const requestedId = new URLSearchParams(window.location.search).get("tournamentId");
      const storedId = window.localStorage.getItem("activeTournamentId") || "";
      const requestedTournament = adminTournaments.find(
        (tournament: Tournament) => tournament.id === requestedId
      );
      if (requestedId && !requestedTournament) {
        setMessage("This tournament is unavailable or your ADMIN access has changed.");
        return;
      }
      const activeTournament =
        requestedTournament ??
        adminTournaments.find((tournament: Tournament) => tournament.id === storedId) ??
        adminTournaments[0];

      if (activeTournament) {
        setSelectedTournamentId(activeTournament.id);
        window.localStorage.setItem("activeTournamentId", activeTournament.id);
        window.localStorage.setItem("activeTournamentName", activeTournament.name);
      }
    }

    loadTournaments();
  }, []);

  async function refreshStandings() {
    if (!selectedTournamentId) {
      setStandings([]);
      setFormula(null);
      setCaseBalance(null);
      return;
    }

    setMessage("");
    const { response, data } = await requestStandings(selectedTournamentId);

    if (response.ok) {
      setStandings(data.standings);
      setFormula(data.formula);
      setCaseBalance(data.caseBalance ?? null);
      setMessage("Standings refreshed.");
    } else {
      setStandings([]);
      setFormula(null);
      setCaseBalance(null);
      setMessage(data.error || "Failed to load standings");
    }
  }

  useEffect(() => {
    if (!selectedTournamentId) return;

    let cancelled = false;

    async function loadStandings() {
      const { response, data } = await requestStandings(selectedTournamentId);

      if (cancelled) return;

      if (response.ok) {
        setStandings(data.standings);
        setFormula(data.formula);
        setCaseBalance(data.caseBalance ?? null);
        setMessage("");
      } else {
        setStandings([]);
        setFormula(null);
        setCaseBalance(null);
        setMessage(data.error || "Failed to load standings");
      }
    }

    loadStandings();

    return () => {
      cancelled = true;
    };
  }, [selectedTournamentId]);

  function exportStandingsImage() {
    if (!selectedTournament || !formula) {
      setMessage("Select a tournament before exporting.");
      return;
    }
    if (standings.length === 0) {
      setMessage("No standings to export.");
      return;
    }

    const scale = 2;
    const margin = 64;
    const titleHeight = 210;
    const headerHeight = 56;
    const rowMinHeight = 68;
    const columns = formula.columns.map((column) => ({
      ...column,
      width: columnWidths[column.key],
    }));
    const width = margin * 2 + columns.reduce((sum, column) => sum + column.width, 0);
    const canvas = document.createElement("canvas");
    const measureContext = canvas.getContext("2d");

    if (!measureContext) {
      setMessage("Could not prepare image export.");
      return;
    }

    measureContext.font = "24px Arial";
    const rows = standings.map((standing) => {
      const lines = formula.columns.map((column, index) =>
        wrapCanvasText(
          measureContext,
          standingCell(standing, column.key, formula.version),
          columns[index].width - 28
        )
      );
      const rowHeight = Math.max(
        rowMinHeight,
        ...lines.map((cellLines) => cellLines.length * 28 + 28)
      );
      return { lines, rowHeight };
    });
    const height =
      margin * 2 +
      titleHeight +
      headerHeight +
      rows.reduce((total, row) => total + row.rowHeight, 0);

    canvas.width = width * scale;
    canvas.height = height * scale;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");

    if (!context) {
      setMessage("Could not prepare image export.");
      return;
    }

    context.scale(scale, scale);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#000000";
    context.strokeStyle = "#000000";
    context.lineWidth = 2;
    context.font = "700 40px Arial";
    context.fillText(selectedTournament.name, margin, margin + 40);
    context.font = "700 30px Arial";
    context.fillText("Team Ranking", margin, margin + 82);
    context.font = "700 20px Arial";
    context.fillText(formula.displayName, margin, margin + 118);
    context.font = "18px Arial";
    context.fillText(`Ranking order: ${formula.rankingOrder}`, margin, margin + 150);
    context.fillText(formula.primaryFormula, margin, margin + 180);

    let y = margin + titleHeight;
    let x = margin;
    context.font = "700 20px Arial";
    columns.forEach((column) => {
      context.strokeRect(x, y, column.width, headerHeight);
      context.fillText(column.label, x + 14, y + 36);
      x += column.width;
    });

    y += headerHeight;
    context.font = "24px Arial";
    rows.forEach((row) => {
      x = margin;
      row.lines.forEach((cellLines, index) => {
        context.strokeRect(x, y, columns[index].width, row.rowHeight);
        cellLines.forEach((line, lineIndex) => {
          context.fillText(line, x + 14, y + 32 + lineIndex * 28);
        });
        x += columns[index].width;
      });
      y += row.rowHeight;
    });

    const link = document.createElement("a");
    const tournamentName = filenameText(selectedTournament.name) || "tournament";
    link.download = `${tournamentName}-standings.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
    setMessage("Exported standings image.");
  }

  const secondaryActionClass =
    "inline-flex min-h-11 items-center justify-center rounded-md border border-black bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400";
  const numericColumns = new Set<StandingColumnKey>([
    "rankingWins",
    "rawWins",
    "allLossPenaltyCount",
    "rawLosses",
    "CS",
    "OAP",
    "PD",
    "S",
  ]);

  return (
    <TournamentOperationsShell navigation={navigation}>
      <div className="py-8 sm:py-10">
        <section className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div>
            <Link
              href={homeLink.href}
              className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
            >
              ← {homeLink.backLabel}
            </Link>
            <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
              Standings
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
              Review official team rankings using the formula saved for this tournament.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 sm:justify-self-end">
            <button type="button" onClick={refreshStandings} className={secondaryActionClass}>
              Refresh Standings
            </button>
            <button
              type="button"
              onClick={exportStandingsImage}
              className={secondaryActionClass}
              disabled={!formula || standings.length === 0}
            >
              Export Standings Image
            </button>
            <a
              href={
                selectedTournamentId
                  ? `/api/export/ballots?tournamentId=${encodeURIComponent(selectedTournamentId)}`
                  : undefined
              }
              aria-disabled={!selectedTournamentId}
              className={`${secondaryActionClass} aria-disabled:pointer-events-none aria-disabled:border-neutral-300 aria-disabled:text-neutral-400`}
            >
              Download Ballots CSV
            </a>
          </div>
        </section>

        <section className="mt-7 grid gap-x-8 gap-y-4 border-y border-neutral-300 py-5 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_8rem] sm:items-end">
          <div>
            <p className="text-neutral-600">Tournament</p>
            <label className="mt-1 block font-semibold">
              <span className="sr-only">Selected tournament</span>
              <select
                className="w-full max-w-md rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm font-semibold focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                value={selectedTournamentId}
                onChange={(e) => {
                  const tournamentId = e.target.value;
                  setSelectedTournamentId(tournamentId);
                  const selected = tournaments.find(
                    (item) => item.id === tournamentId
                  );
                  if (selected) {
                    window.localStorage.setItem("activeTournamentId", selected.id);
                    window.localStorage.setItem("activeTournamentName", selected.name);
                  }
                  if (!tournamentId) {
                    setStandings([]);
                    setFormula(null);
                    setMessage("");
                  }
                }}
              >
                <option value="">Please Select</option>
                {tournaments.map((tournament) => (
                  <option key={tournament.id} value={tournament.id}>
                    {tournament.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div>
            <p className="text-neutral-600">Format</p>
            <p className="mt-1 font-semibold">{selectedTournament?.format ?? "—"}</p>
          </div>
          <div>
            <p className="text-neutral-600">Rounds</p>
            <p className="mt-1 font-semibold">{selectedTournament?.rounds ?? "—"}</p>
          </div>
        </section>

        <section aria-labelledby="team-ranking-heading" className="mt-8">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 id="team-ranking-heading" className="text-2xl font-semibold">
                Team Ranking
              </h2>
              {formula ? (
                <p className="mt-2 text-sm text-neutral-600">
                  Calculated with {formula.displayName}.
                </p>
              ) : null}
            </div>
            {standings.length > 0 && formula ? (
              <p className="shrink-0 text-sm text-neutral-600">
                {standings.length} {standings.length === 1 ? "team" : "teams"}
              </p>
            ) : null}
          </div>

          {standings.length === 0 || !formula ? (
            <div className="mt-5 border-y border-neutral-300 py-14 text-center">
              <h3 className="text-lg font-semibold">No standings yet</h3>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-neutral-600">
                Add teams, pairings, and submitted ballots first.
              </p>
            </div>
          ) : (
            <div className="-mx-5 mt-5 overflow-x-auto px-5 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[56rem] border-collapse text-left text-sm text-black">
                <thead>
                  <tr className="border-b border-neutral-400">
                    {formula.columns.map((column) => (
                      <th
                        key={column.key}
                        scope="col"
                        className={`whitespace-nowrap px-3 py-2.5 text-xs font-semibold text-neutral-600 first:pl-0 last:pr-0 ${
                          numericColumns.has(column.key) ? "text-right" : ""
                        }`}
                      >
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {standings.map((standing) => (
                    <tr key={standing.teamId} className="border-b border-neutral-200">
                      {formula.columns.map((column) => (
                        <td
                          key={column.key}
                          className={`px-3 py-3 align-top tabular-nums first:pl-0 last:pr-0 ${
                            numericColumns.has(column.key) ? "text-right" : ""
                          } ${column.key === "rank" || column.key === "team" ? "font-semibold" : ""}`}
                        >
                          {standingCell(
                            standing,
                            column.key,
                            formula.version
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {message && (
            <p role="status" className="mt-4 text-sm text-neutral-700">
              {message}
            </p>
          )}
        </section>

        {caseBalance ? <CaseBalancePanel caseBalance={caseBalance} /> : null}

        {formula && (
          <section
            aria-labelledby="ranking-formula-heading"
            className="mt-10 border-t border-neutral-300 pt-6"
          >
            <p className="text-sm text-neutral-600">Ranking formula (read-only)</p>
            <h2 id="ranking-formula-heading" className="mt-1 text-lg font-semibold">
              {formula.displayName}
            </h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-700">
              {formula.shortExplanation}
            </p>
            <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-neutral-600">Ranking order</dt>
                <dd className="mt-1 font-semibold">{formula.rankingOrder}</dd>
              </div>
              <div>
                <dt className="text-neutral-600">Formula</dt>
                <dd className="mt-1 font-semibold">{formula.primaryFormula}</dd>
              </div>
            </dl>

            <details className="mt-5 border-t border-neutral-200 pt-4">
              <summary className="cursor-pointer text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]">
                Full formula explanation
              </summary>
              <p className="mt-3 max-w-3xl whitespace-pre-line text-sm leading-6 text-neutral-700">
                {formula.fullExplanation}
              </p>
            </details>
          </section>
        )}

        {PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official" && selectedTournamentId ? (
          <div className="mt-10">
            <ReconciliationSnapshotExport tournamentId={selectedTournamentId} />
          </div>
        ) : null}
      </div>
    </TournamentOperationsShell>
  );
}
