"use client";

import { useEffect, useMemo, useState } from "react";

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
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
  CS: number;
  PD: number;
  S: number;
  opponents: string[];
};

function downloadBallotsExport(tournamentId: string) {
  if (!tournamentId) return;

  window.location.href = `/api/export/ballots?tournamentId=${tournamentId}`;
}

function displayText(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }

  return String(value);
}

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

  if (line) {
    lines.push(line);
  }

  return lines;
}

export default function StandingsPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [standings, setStandings] = useState<Standing[]>([]);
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

      setTournaments(data);

      const storedId = window.localStorage.getItem("activeTournamentId") || "";
      const storedName =
        window.localStorage.getItem("activeTournamentName") || "";
      const activeTournament = data.find(
        (tournament: Tournament) => tournament.id === storedId
      );

      if (activeTournament) {
        setActiveTournamentId(storedId);
        setActiveTournamentName(storedName || activeTournament.name);
        setSelectedTournamentId(storedId);
      }
    }

    loadTournaments();
  }, []);

  useEffect(() => {
    if (!selectedTournamentId) {
      setStandings([]);
      return;
    }

    async function loadStandings() {
      setMessage("");

      const res = await fetch(
        `/api/standings?tournamentId=${selectedTournamentId}`
      );
      const data = await res.json();

      if (res.ok) {
        setStandings(data.standings);
      } else {
        setMessage(data.error || "Failed to load standings");
      }
    }

    loadStandings();
  }, [selectedTournamentId]);

  async function refreshStandings() {
    if (!selectedTournamentId) {
      setStandings([]);
      return;
    }

    const res = await fetch(
      `/api/standings?tournamentId=${selectedTournamentId}`
    );
    const data = await res.json();

    if (res.ok) {
      setStandings(data.standings);
      setMessage("Standings refreshed.");
    } else {
      setMessage(data.error || "Failed to refresh standings");
    }
  }

  function exportStandingsImage() {
    if (!selectedTournament) {
      setMessage("Select a tournament before exporting.");
      return;
    }

    if (standings.length === 0) {
      setMessage("No standings to export.");
      return;
    }

    const scale = 2;
    const width = 1800;
    const margin = 64;
    const titleHeight = 174;
    const headerHeight = 56;
    const rowMinHeight = 68;
    const columns = [
      { label: "Rank", width: 90 },
      { label: "Team", width: 310 },
      { label: "Official W", width: 120 },
      { label: "Raw W", width: 110 },
      { label: "All Loss Penalties", width: 150 },
      { label: "L", width: 80 },
      { label: "CS", width: 90 },
      { label: "PD", width: 90 },
      { label: "S", width: 130 },
      { label: "Opponents", width: 502 },
    ];
    const canvas = document.createElement("canvas");
    const measureContext = canvas.getContext("2d");

    if (!measureContext) {
      setMessage("Could not prepare image export.");
      return;
    }

    measureContext.font = "24px Arial";

    const rows = standings.map((standing) => {
      const cells = [
        `#${standing.rank}`,
        teamDisplay(standing),
        displayText(standing.W),
        displayText(standing.rawWins),
        displayText(standing.allLossPenaltyCount),
        displayText(standing.rawLosses),
        displayText(standing.CS),
        displayText(standing.PD),
        displayText(standing.S),
        standing.opponents.join(", ") || "—",
      ];
      const lines = cells.map((cell, index) =>
        wrapCanvasText(measureContext, cell, columns[index].width - 28)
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
    context.font = "20px Arial";
    context.fillText(
      "Ranking order: Official W, CS, PD, Team #. Tied judge ballots count as 0.5 W for each team.",
      margin,
      margin + 122
    );
    context.fillText(
      "Reference score: S = 100W + 10CS + 2 × PD / (|PD| + 20).",
      margin,
      margin + 150
    );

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
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-7xl space-y-8">
        <div>
          <a href="/" className="text-sm text-black hover:underline">
            ← Back
          </a>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Standings
          </h1>
          <p className="mt-2 text-black">
            Rankings use Official W first, after All Loss penalties. Losses and
            PD are calculated from entered scores.
          </p>
          {activeTournamentId === selectedTournamentId &&
            activeTournamentName && (
              <p className="mt-2 text-sm text-black">
                Active Tournament: {activeTournamentName}
              </p>
            )}
        </div>

        <section className="flex flex-col gap-4 rounded-2xl border border-neutral-300 bg-white p-6 md:flex-row md:items-end md:justify-between">
          <div className="w-full md:max-w-xl">
            <label className="block text-sm font-medium text-black">
              Tournament
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedTournamentId}
              onChange={(e) => setSelectedTournamentId(e.target.value)}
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
              className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
              disabled={!selectedTournamentId || standings.length === 0}
            >
              Export Standings Image
            </button>

            <button
              onClick={() => downloadBallotsExport(selectedTournamentId)}
              className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
            >
              Download Ballots CSV
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="text-xl font-semibold text-black">Team Ranking</h2>
              <p className="mt-1 text-sm text-black">
                Ranking order: Official W, CS, PD, Team #.
              </p>
              <p className="mt-1 text-sm text-black">
                Tied judge ballots count as 0.5 W for each team.
              </p>
              <p className="mt-1 text-sm text-black">
                Reference score: S = 100W + 10CS + 2 × PD / (|PD| + 20). CS
                uses opponents&apos; raw ballot wins.
              </p>
            </div>

            <p className="text-sm text-black">
              S is shown for reference only.
            </p>
          </div>

          <div className="mt-6 space-y-3">
            {standings.length === 0 && (
              <div className="rounded-xl border border-neutral-300 bg-white p-4 text-black">
                No standings yet. Add teams, pairings, and submitted ballots first.
              </div>
            )}

            {standings.map((standing) => (
              <div
                key={standing.teamId}
                className="rounded-xl border border-neutral-300 bg-white p-4 text-black"
              >
                <div className="grid gap-4 md:grid-cols-[64px_1fr_72px_72px_72px_72px_72px_72px_72px] md:items-center">
                  <div>
                    <p className="text-sm text-black">Rank</p>
                    <p className="text-2xl font-semibold text-black">
                      #{standing.rank}
                    </p>
                  </div>

                  <div>
                    <p className="font-semibold text-black">
                      Team {standing.teamNumber}
                    </p>
                    <p className="text-sm text-black">
                      {standing.teamName || "—"}
                    </p>
                    <p className="mt-1 text-xs text-black">
                      Opponents: {standing.opponents.join(", ") || "—"}
                    </p>
                  </div>

                  <div>
                    <p className="text-sm text-black">Official W</p>
                    <p className="font-semibold text-black">{standing.W}</p>
                  </div>

                  <div>
                    <p className="text-sm text-black">Raw W</p>
                    <p className="font-semibold text-black">
                      {standing.rawWins}
                    </p>
                  </div>

                  <div>
                    <p className="text-sm text-black">All Loss Penalties</p>
                    <p className="font-semibold text-black">
                      {standing.allLossPenaltyCount}
                    </p>
                  </div>

                  <div>
                    <p className="text-sm text-black">L</p>
                    <p className="font-semibold text-black">
                      {standing.rawLosses}
                    </p>
                  </div>

                  <div>
                    <p className="text-sm text-black">CS</p>
                    <p className="font-semibold text-black">{standing.CS}</p>
                  </div>

                  <div>
                    <p className="text-sm text-black">PD</p>
                    <p className="font-semibold text-black">{standing.PD}</p>
                  </div>

                  <div>
                    <p className="text-sm text-black">S</p>
                    <p className="font-semibold text-black">{standing.S}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {message && <p className="mt-4 text-sm text-black">{message}</p>}
        </section>
      </div>
    </main>
  );
}
