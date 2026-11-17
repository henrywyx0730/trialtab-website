"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import OfficialOperationsHeader from "@/components/official-operations-header";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import { updateAdminCourtroomSchedule } from "@/lib/authorization/admin-courtrooms-client";

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
  roles: readonly ("ADMIN" | "JUDGE" | "PARTICIPANT")[];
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
  presidingJudgeName: string | null;
  scoringJudgeNames: string | null;
  prosecutionTeam: Team | null;
  defenseTeam: Team | null;
};

type ScheduleDraft = {
  room: string;
  presidingJudgeName: string;
  scoringJudgeNames: string;
};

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

function buildScheduleDrafts(pairings: Pairing[]) {
  return pairings.reduce<Record<string, ScheduleDraft>>((drafts, pairing) => {
    drafts[pairing.id] = {
      room: pairing.room || "",
      presidingJudgeName: pairing.presidingJudgeName || "",
      scoringJudgeNames: pairing.scoringJudgeNames || "",
    };

    return drafts;
  }, {});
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

export default function CourtroomsPage() {
  const { backHref } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [roundNumber, setRoundNumber] = useState(1);
  const [scheduleDrafts, setScheduleDrafts] = useState<
    Record<string, ScheduleDraft>
  >({});
  const [message, setMessage] = useState("");

  const selectedTournament = useMemo(
    () =>
      tournaments.find(
        (tournament) => tournament.id === selectedTournamentId
      ),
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

    // Ignore a late response for a tournament that is no longer selected; the
    // schedule saves by pairing ID, so it must only show the selected one.
    let current = true;

    async function loadPairings() {
      const res = await fetch(
        `/api/pairings?tournamentId=${selectedTournamentId}`
      );
      const data = await res.json();
      if (!current) return;

      setPairings(data);
      setScheduleDrafts(buildScheduleDrafts(data));
    }

    loadPairings();
    return () => {
      current = false;
    };
  }, [selectedTournamentId]);

  function updateScheduleDraft(
    pairingId: string,
    field: keyof ScheduleDraft,
    value: string
  ) {
    setScheduleDrafts((current) => ({
      ...current,
      [pairingId]: {
        room: current[pairingId]?.room || "",
        presidingJudgeName: current[pairingId]?.presidingJudgeName || "",
        scoringJudgeNames: current[pairingId]?.scoringJudgeNames || "",
        [field]: value,
      },
    }));
  }

  async function saveSchedule(pairingId: string) {
    setMessage("");

    const draft = scheduleDrafts[pairingId] || {
      room: "",
      presidingJudgeName: "",
      scoringJudgeNames: "",
    };

    const result = await updateAdminCourtroomSchedule({
      id: pairingId,
      room: draft.room,
      presidingJudgeName: draft.presidingJudgeName,
      scoringJudgeNames: draft.scoringJudgeNames,
    });

    if (result.kind === "SUCCESS") {
      setPairings((current) =>
        current.map((pairing) =>
          pairing.id === pairingId
            ? {
                ...pairing,
                room: draft.room || null,
                presidingJudgeName: draft.presidingJudgeName || null,
                scoringJudgeNames: draft.scoringJudgeNames || null,
              }
            : pairing
        )
      );
      setScheduleDrafts((current) => ({
        ...current,
        [pairingId]: {
          room: draft.room,
          presidingJudgeName: draft.presidingJudgeName,
          scoringJudgeNames: draft.scoringJudgeNames,
        },
      }));
      setMessage("Saved courtroom schedule.");
    } else {
      setMessage(
        result.kind === "ANONYMOUS"
          ? "Your Session expired. Sign in again before saving."
          : result.kind === "FORBIDDEN"
            ? "Your tournament access changed. The schedule was not saved."
            : result.kind === "COURTROOM_IN_USE"
              ? "That courtroom is already used by another pairing in this round. Choose a different courtroom."
              : result.kind === "CONFLICT"
              ? "This Pairing changed before the schedule could be saved. Reload and try again."
              : result.kind === "INVALID"
                ? "Check the courtroom and Judge details, then try again."
                : "Could not save courtroom schedule. No success was recorded."
      );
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
    <>
    <OfficialOperationsHeader />
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-6xl space-y-8">
        <div>
          <Link href={backHref} className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Courtroom Schedule
          </h1>
          <p className="mt-2 text-black">
            Assign rooms and judges for each round pairing.
          </p>
          {activeTournamentId === selectedTournamentId &&
            activeTournamentName && (
              <p className="mt-2 text-sm text-black">
                Active Tournament: {activeTournamentName}
              </p>
            )}
        </div>

        <section className="grid gap-4 rounded-xl border border-neutral-300 bg-white p-5 md:grid-cols-[1fr_14rem_auto] md:items-end">
          <div>
            <label className="block text-sm font-medium text-black">
              Tournament
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedTournamentId}
              onChange={(e) => {
                const id = e.target.value;
                setSelectedTournamentId(id);
                if (!id) {
                  setPairings([]);
                  setScheduleDrafts({});
                }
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
                  {tournament.name} · {tournament.format} · {tournament.rounds} rounds
                </option>
              ))}
            </select>
          </div>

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

          <button
            type="button"
            className="rounded-xl border border-black bg-white px-4 py-3 font-medium text-black hover:bg-neutral-100 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-500"
            onClick={exportRoundImage}
            disabled={!selectedTournamentId || selectedRoundPairings.length === 0}
          >
            Export Round Image
          </button>
        </section>

        {message && <p className="text-sm text-black">{message}</p>}

        <section className="rounded-xl border border-neutral-300 bg-white p-5">
          <div className="overflow-x-auto">
            {selectedRoundPairings.length === 0 && (
              <div className="rounded-xl border border-neutral-300 bg-white p-4 text-sm text-black">
                No pairings for Round {roundNumber}.
              </div>
            )}

            {selectedRoundPairings.length > 0 && (
              <table className="w-full min-w-[980px] border-collapse text-left text-sm text-black">
                <thead>
                  <tr className="border-b border-neutral-300">
                    <th className="py-3 pr-4 font-semibold">Room</th>
                    <th className="py-3 pr-4 font-semibold">P Team</th>
                    <th className="py-3 pr-4 font-semibold">D Team</th>
                    <th className="py-3 pr-4 font-semibold">Presiding Judge</th>
                    <th className="py-3 pr-4 font-semibold">Scoring Judge(s)</th>
                    <th className="py-3 font-semibold">Save</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedRoundPairings.map((pairing) => (
                    <tr key={pairing.id} className="border-b border-neutral-200 align-top">
                      <td className="py-3 pr-4">
                        <input
                          aria-label={`Room for Round ${pairing.roundNumber}, ${teamDisplay(pairing.prosecutionTeam)} versus ${teamDisplay(pairing.defenseTeam)}`}
                          className="w-32 rounded-lg border border-neutral-400 bg-white px-3 py-2 text-black"
                          value={scheduleDrafts[pairing.id]?.room || ""}
                          onChange={(e) =>
                            updateScheduleDraft(
                              pairing.id,
                              "room",
                              e.target.value
                            )
                          }
                          placeholder="—"
                        />
                      </td>
                      <td className="py-3 pr-4">
                        {teamDisplay(pairing.prosecutionTeam)}
                      </td>
                      <td className="py-3 pr-4">
                        {teamDisplay(pairing.defenseTeam)}
                      </td>
                      <td className="py-3 pr-4">
                        <input
                          aria-label={`Presiding Judge for Round ${pairing.roundNumber}, ${teamDisplay(pairing.prosecutionTeam)} versus ${teamDisplay(pairing.defenseTeam)}`}
                          className="w-52 rounded-lg border border-neutral-400 bg-white px-3 py-2 text-black"
                          value={
                            scheduleDrafts[pairing.id]?.presidingJudgeName ||
                            ""
                          }
                          onChange={(e) =>
                            updateScheduleDraft(
                              pairing.id,
                              "presidingJudgeName",
                              e.target.value
                            )
                          }
                          placeholder="—"
                        />
                      </td>
                      <td className="py-3 pr-4">
                        <input
                          aria-label={`Scoring Judges for Round ${pairing.roundNumber}, ${teamDisplay(pairing.prosecutionTeam)} versus ${teamDisplay(pairing.defenseTeam)}`}
                          className="w-64 rounded-lg border border-neutral-400 bg-white px-3 py-2 text-black"
                          value={
                            scheduleDrafts[pairing.id]?.scoringJudgeNames || ""
                          }
                          onChange={(e) =>
                            updateScheduleDraft(
                              pairing.id,
                              "scoringJudgeNames",
                              e.target.value
                            )
                          }
                          placeholder="—"
                        />
                      </td>
                      <td className="py-3">
                        <button
                          type="button"
                          className="rounded-lg border border-black bg-white px-3 py-2 font-medium text-black hover:bg-neutral-100"
                          onClick={() => saveSchedule(pairing.id)}
                        >
                          Save
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </main>
    </>
  );
}
