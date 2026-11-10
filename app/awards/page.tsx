"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import OfficialOperationsHeader from "@/components/official-operations-header";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";

type Tournament = {
  id: string;
  name: string;
  format: string;
  roles: readonly ("ADMIN" | "JUDGE" | "PARTICIPANT")[];
};

type AwardStanding = {
  category: string;
  studentName: string;
  side: string;
  teamNumber: string;
  teamName: string;
  points: number;
  nominations: number;
};

function displayText(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") {
    return "—";
  }

  return String(value);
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

function AwardList({
  title,
  rows,
  exportSlug,
  canExport,
  onExport,
}: {
  title: string;
  rows: AwardStanding[];
  exportSlug: string;
  canExport: boolean;
  onExport: (title: string, rows: AwardStanding[], slug: string) => void;
}) {
  return (
    <section className="rounded-2xl border border-neutral-300 bg-white p-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <h2 className="text-xl font-semibold text-black">{title}</h2>
        <button
          type="button"
          className="rounded-xl border border-black bg-white px-4 py-2 font-medium text-black hover:bg-neutral-100 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-500"
          onClick={() => onExport(title, rows, exportSlug)}
          disabled={!canExport || rows.length === 0}
        >
          Export Image
        </button>
      </div>

      <div className="mt-4 space-y-3">
        {rows.length === 0 && (
          <div className="rounded-xl border border-neutral-300 bg-white p-4 text-black">
            No award data yet.
          </div>
        )}

        {rows.map((row, index) => (
          <div
            key={`${row.category}-${row.studentName}-${row.side}-${row.teamNumber}`}
            className="grid gap-3 rounded-xl border border-neutral-300 bg-white p-4 md:grid-cols-[5rem_1fr_6rem_6rem]"
          >
            <div className="font-semibold text-black">#{index + 1}</div>

            <div>
              <p className="font-semibold text-black">{row.studentName}</p>
              <p className="mt-1 text-sm text-black">
                {row.side === "P" ? "π" : "Δ"} Team {row.teamNumber}
                {row.teamName ? ` · ${row.teamName}` : ""}
              </p>
            </div>

            <div>
              <p className="text-sm text-black">Points</p>
              <p className="text-xl font-semibold text-black">{row.points}</p>
            </div>

            <div>
              <p className="text-sm text-black">Nominations</p>
              <p className="text-xl font-semibold text-black">
                {row.nominations}
              </p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function AwardsPage() {
  const { backHref } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [standings, setStandings] = useState<AwardStanding[]>([]);
  const [message, setMessage] = useState("");

  const selectedTournament = useMemo(
    () =>
      tournaments.find(
        (tournament) => tournament.id === selectedTournamentId
      ),
    [tournaments, selectedTournamentId]
  );

  const attorneyStandings = useMemo(
    () => standings.filter((standing) => standing.category === "attorney"),
    [standings]
  );

  const witnessStandings = useMemo(
    () => standings.filter((standing) => standing.category === "witness"),
    [standings]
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

  useEffect(() => {
    if (!selectedTournamentId) return;

    // Ignore a late response for a tournament that is no longer selected.
    let current = true;

    async function loadAwards() {
      const res = await fetch(`/api/awards?tournamentId=${selectedTournamentId}`);
      const data = await res.json();
      if (!current) return;

      setStandings(data);
    }

    loadAwards();
    return () => {
      current = false;
    };
  }, [selectedTournamentId]);

  function exportAwardImage(title: string, rows: AwardStanding[], slug: string) {
    if (!selectedTournament) {
      setMessage("Select a tournament before exporting.");
      return;
    }

    if (rows.length === 0) {
      setMessage(`No ${title.toLowerCase()} data to export.`);
      return;
    }

    const scale = 2;
    const width = 1300;
    const margin = 64;
    const titleHeight = 118;
    const headerHeight = 56;
    const rowMinHeight = 68;
    const columns = [
      { label: "Rank", width: 90 },
      { label: "Student", width: 420 },
      { label: "Team", width: 410 },
      { label: "Points", width: 130 },
      { label: "Nominations", width: 122 },
    ];
    const canvas = document.createElement("canvas");
    const measureContext = canvas.getContext("2d");

    if (!measureContext) {
      setMessage("Could not prepare image export.");
      return;
    }

    measureContext.font = "24px Arial";

    const tableRows = rows.map((row, index) => {
      const cells = [
        `#${index + 1}`,
        displayText(row.studentName),
        `${row.side === "P" ? "P" : "D"} Team ${row.teamNumber}${row.teamName ? ` · ${row.teamName}` : ""}`,
        displayText(row.points),
        displayText(row.nominations),
      ];
      const lines = cells.map((cell, columnIndex) =>
        wrapCanvasText(
          measureContext,
          cell,
          columns[columnIndex].width - 28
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
      tableRows.reduce((total, row) => total + row.rowHeight, 0);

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
    context.fillText(title, margin, margin + 82);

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

    tableRows.forEach((row) => {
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
    link.download = `${tournamentName}-${slug}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
    setMessage(`Exported ${title.toLowerCase()} image.`);
  }

  return (
    <>
    <OfficialOperationsHeader />
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-6xl space-y-8">
        <div>
          <Link href={backHref} className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Individual Awards
          </h1>
          <p className="mt-2 text-black">
            OA / OW standings from paper ballot award sections.
          </p>
          {activeTournamentId === selectedTournamentId &&
            activeTournamentName && (
              <p className="mt-2 text-sm text-black">
                Active Tournament: {activeTournamentName}
              </p>
            )}
        </div>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <label className="block text-sm font-medium text-black">
            Tournament
          </label>
          <select
            className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
            value={selectedTournamentId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedTournamentId(id);
              if (!id) setStandings([]);
              const selected = tournaments.find((item) => item.id === id);
              if (selected) {
                window.localStorage.setItem("activeTournamentId", selected.id);
                window.localStorage.setItem("activeTournamentName", selected.name);
              }
            }}
          >
            <option value="">Please Select</option>
            {tournaments.map((tournament) => (
              <option key={tournament.id} value={tournament.id}>
                {tournament.name} · {tournament.format}
              </option>
            ))}
          </select>
        </section>

        {message && <p className="text-sm text-black">{message}</p>}

        <div className="grid gap-6 lg:grid-cols-2">
          <AwardList
            title="Outstanding Attorneys"
            rows={attorneyStandings}
            exportSlug="attorney-awards"
            canExport={Boolean(selectedTournamentId)}
            onExport={exportAwardImage}
          />
          <AwardList
            title="Outstanding Witnesses"
            rows={witnessStandings}
            exportSlug="witness-awards"
            canExport={Boolean(selectedTournamentId)}
            onExport={exportAwardImage}
          />
        </div>
      </div>
    </main>
    </>
  );
}
