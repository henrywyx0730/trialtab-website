"use client";

import { useEffect, useMemo, useState } from "react";

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
};

type Team = {
  id: string;
  tournamentId: string;
  teamNumber: string;
  name: string | null;
};

type Pairing = {
  id: string;
  tournamentId: string;
  roundNumber: number;
  prosecutionId: string;
  defenseId: string;
  room: string | null;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  presidingJudgeName: string | null;
  scoringJudgeNames: string | null;
  prosecutionTeam: Team | null;
  defenseTeam: Team | null;
};

type JudgeDraft = {
  presidingJudgeName: string;
  scoringJudgeNames: string;
};

function buildJudgeDrafts(pairings: Pairing[]) {
  return pairings.reduce<Record<string, JudgeDraft>>((drafts, pairing) => {
    drafts[pairing.id] = {
      presidingJudgeName: pairing.presidingJudgeName || "",
      scoringJudgeNames: pairing.scoringJudgeNames || "",
    };

    return drafts;
  }, {});
}

function teamDisplay(team: Team | null) {
  if (!team) {
    return "Team ?";
  }

  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

function displayText(value: string | null | undefined) {
  return value?.trim() || "—";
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

export default function PairingsPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [teams, setTeams] = useState<Team[]>([]);
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [roundNumber, setRoundNumber] = useState(1);
  const [prosecutionId, setProsecutionId] = useState("");
  const [defenseId, setDefenseId] = useState("");
  const [room, setRoom] = useState("");
  const [message, setMessage] = useState("");
  const [judgeDrafts, setJudgeDrafts] = useState<Record<string, JudgeDraft>>(
    {}
  );

  const selectedTournament = useMemo(
    () => tournaments.find((tournament) => tournament.id === selectedTournamentId),
    [tournaments, selectedTournamentId]
  );

  const selectedRoundPairings = useMemo(
    () => pairings.filter((pairing) => pairing.roundNumber === roundNumber),
    [pairings, roundNumber]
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
      setTeams([]);
      setPairings([]);
      setJudgeDrafts({});
      setProsecutionId("");
      setDefenseId("");
      return;
    }

    async function loadData() {
      const [teamsRes, pairingsRes] = await Promise.all([
        fetch(`/api/teams?tournamentId=${selectedTournamentId}`),
        fetch(`/api/pairings?tournamentId=${selectedTournamentId}`),
      ]);

      const teamsData = await teamsRes.json();
      const pairingsData = await pairingsRes.json();

      setTeams(teamsData);
      setPairings(pairingsData);
      setJudgeDrafts(buildJudgeDrafts(pairingsData));

      if (teamsData.length > 0) {
        setProsecutionId(teamsData[0].id);
      }

      if (teamsData.length > 1) {
        setDefenseId(teamsData[1].id);
      }
    }

    loadData();
  }, [selectedTournamentId]);

  async function createPairing(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    const res = await fetch("/api/pairings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tournamentId: selectedTournamentId,
        roundNumber,
        prosecutionId,
        defenseId,
        room,
      }),
    });

    const data = await res.json();

    if (res.ok) {
      const pairingsRes = await fetch(
        `/api/pairings?tournamentId=${selectedTournamentId}`
      );
      const pairingsData = await pairingsRes.json();

      setPairings(pairingsData);
      setJudgeDrafts(buildJudgeDrafts(pairingsData));
      setRoom("");
      setMessage("Created pairing.");
    } else {
      setMessage(data.error || "Something went wrong");
    }
  }

  function updateJudgeDraft(
    pairingId: string,
    field: keyof JudgeDraft,
    value: string
  ) {
    setJudgeDrafts((current) => ({
      ...current,
      [pairingId]: {
        presidingJudgeName: current[pairingId]?.presidingJudgeName || "",
        scoringJudgeNames: current[pairingId]?.scoringJudgeNames || "",
        [field]: value,
      },
    }));
  }

  async function saveJudges(pairingId: string) {
    setMessage("");

    const draft = judgeDrafts[pairingId] || {
      presidingJudgeName: "",
      scoringJudgeNames: "",
    };

    const res = await fetch("/api/pairings", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: pairingId,
        presidingJudgeName: draft.presidingJudgeName,
        scoringJudgeNames: draft.scoringJudgeNames,
      }),
    });

    const data = await res.json();

    if (res.ok) {
      setPairings((current) =>
        current.map((pairing) =>
          pairing.id === pairingId
            ? {
                ...pairing,
                presidingJudgeName: data.presidingJudgeName,
                scoringJudgeNames: data.scoringJudgeNames,
              }
            : pairing
        )
      );
      setJudgeDrafts((current) => ({
        ...current,
        [pairingId]: {
          presidingJudgeName: data.presidingJudgeName || "",
          scoringJudgeNames: data.scoringJudgeNames || "",
        },
      }));
      setMessage("Saved judge assignments.");
    } else {
      setMessage(data.error || "Could not save judge assignments.");
    }
  }

  function exportRoundImage() {
    if (!selectedTournament) {
      setMessage("Select a tournament before exporting.");
      return;
    }

    if (selectedRoundPairings.length === 0) {
      setMessage(`No Round ${roundNumber} pairings to export.`);
      return;
    }

    const scale = 2;
    const width = 1600;
    const margin = 64;
    const titleHeight = 118;
    const headerHeight = 56;
    const rowMinHeight = 68;
    const columns = [
      { label: "Room", width: 150 },
      { label: "P Team", width: 310 },
      { label: "D Team", width: 310 },
      { label: "Presiding Judge", width: 285 },
      { label: "Scoring Judge(s)", width: 417 },
    ];
    const canvas = document.createElement("canvas");
    const measureContext = canvas.getContext("2d");

    if (!measureContext) {
      setMessage("Could not prepare image export.");
      return;
    }

    measureContext.font = "26px Arial";

    const rows = selectedRoundPairings.map((pairing) => {
      const cells = [
        displayText(pairing.room),
        teamDisplay(pairing.prosecutionTeam),
        teamDisplay(pairing.defenseTeam),
        displayText(pairing.presidingJudgeName),
        displayText(pairing.scoringJudgeNames),
      ];
      const lines = cells.map((cell, index) =>
        wrapCanvasText(measureContext, cell, columns[index].width - 28)
      );
      const rowHeight = Math.max(
        rowMinHeight,
        ...lines.map((cellLines) => cellLines.length * 30 + 28)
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
    context.fillText(`Round ${roundNumber} Pairings`, margin, margin + 82);

    let y = margin + titleHeight;
    let x = margin;

    context.font = "700 22px Arial";
    columns.forEach((column) => {
      context.strokeRect(x, y, column.width, headerHeight);
      context.fillText(column.label, x + 14, y + 36);
      x += column.width;
    });

    y += headerHeight;
    context.font = "26px Arial";

    rows.forEach((row) => {
      x = margin;
      row.lines.forEach((cellLines, index) => {
        context.strokeRect(x, y, columns[index].width, row.rowHeight);
        cellLines.forEach((line, lineIndex) => {
          context.fillText(line, x + 14, y + 34 + lineIndex * 30);
        });
        x += columns[index].width;
      });
      y += row.rowHeight;
    });

    const link = document.createElement("a");
    const tournamentName = filenameText(selectedTournament.name) || "tournament";
    link.download = `${tournamentName}-round-${roundNumber}-pairings.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
    setMessage(`Exported Round ${roundNumber} pairings image.`);
  }

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-5xl space-y-8">
        <div>
          <a href="/" className="text-sm text-black hover:underline">
            ← Back
          </a>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Pairings
          </h1>
          <p className="mt-2 text-black">
            Create round pairings by assigning one team to P and one team to D.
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
            onChange={(e) => setSelectedTournamentId(e.target.value)}
          >
            <option value="">Please Select</option>
            {tournaments.map((tournament) => (
              <option key={tournament.id} value={tournament.id}>
                {tournament.name} · {tournament.format} · {tournament.rounds} rounds
              </option>
            ))}
          </select>
        </section>

        <form
          onSubmit={createPairing}
          className="grid gap-5 rounded-2xl border border-neutral-300 bg-white p-6 md:grid-cols-2"
        >
          <div>
            <label className="block text-sm font-medium text-black">
              Round
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={roundNumber}
              onChange={(e) => setRoundNumber(Number(e.target.value))}
            >
              {Array.from(
                { length: selectedTournament?.rounds || 4 },
                (_, index) => index + 1
              ).map((round) => (
                <option key={round} value={round}>
                  Round {round}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-black">
              Room
            </label>
            <input
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={room}
              onChange={(e) => setRoom(e.target.value)}
              placeholder="A / 101 / Courtroom 1"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-black">
              P Team
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={prosecutionId}
              onChange={(e) => setProsecutionId(e.target.value)}
              required
            >
              <option value="">Please Select</option>
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  Team {team.teamNumber}
                  {team.name ? ` · ${team.name}` : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-black">
              D Team
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={defenseId}
              onChange={(e) => setDefenseId(e.target.value)}
              required
            >
              <option value="">Please Select</option>
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  Team {team.teamNumber}
                  {team.name ? ` · ${team.name}` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <button className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100">
              Create Pairing
            </button>

            {message && <p className="mt-3 text-sm text-black">{message}</p>}
          </div>
        </form>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-xl font-semibold text-black">
                Pairing List
              </h2>
              <p className="mt-1 text-sm text-black">
                Export uses the currently selected round: Round {roundNumber}.
              </p>
            </div>

            <button
              type="button"
              className="rounded-xl border border-black bg-white px-4 py-2 font-medium text-black hover:bg-neutral-100 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-500"
              onClick={exportRoundImage}
              disabled={!selectedTournamentId || selectedRoundPairings.length === 0}
            >
              Export Round Image
            </button>
          </div>

          <div className="mt-4 space-y-3">
            {pairings.length === 0 && (
              <div className="rounded-xl border border-neutral-300 bg-white p-4 text-black">
                No pairings yet.
              </div>
            )}

            {pairings.map((pairing) => (
              <div
                key={pairing.id}
                className="rounded-xl border border-neutral-300 bg-white p-4 text-black"
              >
                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                  <div>
                    <p className="font-semibold">
                      Round {pairing.roundNumber} · Room {pairing.room || "—"}
                    </p>
                    <p className="mt-1 text-sm text-black">
                      P Team {pairing.prosecutionTeam?.teamNumber || "?"}
                      {pairing.prosecutionTeam?.name
                        ? ` · ${pairing.prosecutionTeam.name}`
                        : ""}
                    </p>
                    <p className="mt-1 text-sm text-black">
                      D Team {pairing.defenseTeam?.teamNumber || "?"}
                      {pairing.defenseTeam?.name
                        ? ` · ${pairing.defenseTeam.name}`
                        : ""}
                    </p>
                    <p className="mt-3 text-sm text-black">
                      Presiding Judge:{" "}
                      {pairing.presidingJudgeName || "Not assigned"}
                    </p>
                    <p className="mt-1 text-sm text-black">
                      Scoring Judge(s):{" "}
                      {pairing.scoringJudgeNames || "Not assigned"}
                    </p>
                  </div>

                  <div className="space-y-3 text-sm text-black">
                    <div>
                      {pairing.prosecutionAllLossPenalty ||
                      pairing.defenseAllLossPenalty
                        ? "Courtroom All Loss"
                        : "No All Loss"}
                    </div>
                    <div>Pairing ID: {pairing.id.slice(0, 8)}</div>
                  </div>
                </div>

                <div className="mt-5 grid gap-4 border-t border-neutral-300 pt-4 md:grid-cols-2">
                  <div>
                    <label className="block text-sm font-medium text-black">
                      Presiding Judge
                    </label>
                    <input
                      className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                      value={
                        judgeDrafts[pairing.id]?.presidingJudgeName || ""
                      }
                      onChange={(e) =>
                        updateJudgeDraft(
                          pairing.id,
                          "presidingJudgeName",
                          e.target.value
                        )
                      }
                      placeholder="Judge name"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-black">
                      Scoring Judge(s)
                    </label>
                    <input
                      className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                      value={judgeDrafts[pairing.id]?.scoringJudgeNames || ""}
                      onChange={(e) =>
                        updateJudgeDraft(
                          pairing.id,
                          "scoringJudgeNames",
                          e.target.value
                        )
                      }
                      placeholder="Names, separated by commas"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <button
                      type="button"
                      className="rounded-xl border border-black bg-white px-4 py-2 font-medium text-black hover:bg-neutral-100"
                      onClick={() => saveJudges(pairing.id)}
                    >
                      Save Judges
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
