"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import OfficialOperationsHeader from "@/components/official-operations-header";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import ReconciliationSnapshotExport from "@/components/reconciliation-snapshot-export";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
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
  const { backHref } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [standings, setStandings] = useState<Standing[]>([]);
  const [formula, setFormula] = useState<RankingFormulaMetadata | null>(null);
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
      const storedName =
        window.localStorage.getItem("activeTournamentName") || "";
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
        setActiveTournamentId(activeTournament.id);
        setActiveTournamentName(requestedTournament ? activeTournament.name : storedName || activeTournament.name);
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
      return;
    }

    setMessage("");
    const { response, data } = await requestStandings(selectedTournamentId);

    if (response.ok) {
      setStandings(data.standings);
      setFormula(data.formula);
      setMessage("Standings refreshed.");
    } else {
      setStandings([]);
      setFormula(null);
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
        setMessage("");
      } else {
        setStandings([]);
        setFormula(null);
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

  return (
    <>
    <OfficialOperationsHeader />
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-7xl space-y-8">
        <div>
          <Link href={backHref} className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">Standings</h1>
          <p className="mt-2 text-black">
            Review official team rankings using the formula saved for this tournament.
          </p>
          {activeTournamentId === selectedTournamentId && activeTournamentName && (
            <p className="mt-2 text-sm text-black">
              Active Tournament: {activeTournamentName}
            </p>
          )}
        </div>

        <section className="flex flex-col gap-4 rounded-2xl border border-neutral-300 bg-white p-6 md:flex-row md:items-end md:justify-between">
          <div className="w-full md:max-w-xl">
            <label className="block text-sm font-medium text-black">Tournament</label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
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
                  {tournament.name} · {tournament.format} · {tournament.rounds} rounds
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-3 md:flex-row">
            <button
              onClick={refreshStandings}
              className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
            >
              Refresh Standings
            </button>
            <button
              onClick={exportStandingsImage}
              className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100 disabled:opacity-50"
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
              className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100 aria-disabled:pointer-events-none aria-disabled:opacity-50"
            >
              Download Ballots CSV
            </a>
          </div>
        </section>

        {formula && (
          <section className="rounded-2xl border border-neutral-300 bg-white p-6">
            <p className="text-sm font-medium text-black">Ranking formula (read-only)</p>
            <h2 className="mt-1 text-xl font-semibold text-black">
              {formula.displayName}
            </h2>
            <p className="mt-2 text-sm text-black">{formula.shortExplanation}</p>
            <p className="mt-2 text-sm text-black">
              Ranking order: {formula.rankingOrder}
            </p>
            <p className="mt-1 font-medium text-black">{formula.primaryFormula}</p>

            <details className="mt-4 border-t border-neutral-300 pt-4">
              <summary className="cursor-pointer font-medium text-black">
                Full formula explanation
              </summary>
              <p className="mt-3 whitespace-pre-line text-sm leading-6 text-black">
                {formula.fullExplanation}
              </p>
            </details>
          </section>
        )}

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <h2 className="text-xl font-semibold text-black">Team Ranking</h2>

          {standings.length === 0 || !formula ? (
            <div className="mt-6 rounded-xl border border-neutral-300 bg-white p-4 text-black">
              No standings yet. Add teams, pairings, and submitted ballots first.
            </div>
          ) : (
            <div className="mt-6 overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm text-black">
                <thead>
                  <tr>
                    {formula.columns.map((column) => (
                      <th
                        key={column.key}
                        className="border border-neutral-400 bg-white px-3 py-2 font-semibold"
                      >
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {standings.map((standing) => (
                    <tr key={standing.teamId}>
                      {formula.columns.map((column) => (
                        <td
                          key={column.key}
                          className="border border-neutral-300 px-3 py-2 align-top"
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

          {message && <p className="mt-4 text-sm text-black">{message}</p>}
        </section>

        {PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official" && selectedTournamentId ? (
          <ReconciliationSnapshotExport tournamentId={selectedTournamentId} />
        ) : null}
      </div>
    </main>
    </>
  );
}
