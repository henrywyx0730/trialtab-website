"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import TournamentOperationsShell from "@/components/tournament-operations-shell";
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
  const { homeLink, navigation } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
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

  const secondaryActionClass =
    "inline-flex min-h-11 items-center justify-center rounded-md border border-black bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400";
  const fieldClass =
    "w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm font-semibold focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20";
  const cellInputClass =
    "rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20";

  return (
    <TournamentOperationsShell navigation={navigation}>
      <div className="py-8 sm:py-10">
        <section>
          <Link
            href={homeLink.href}
            className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
          >
            ← {homeLink.backLabel}
          </Link>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
            Courtroom Schedule
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
            Assign rooms and judges for each round pairing.
          </p>
        </section>

        <section className="mt-7 grid gap-x-8 gap-y-4 border-y border-neutral-300 py-5 text-sm sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
          <label className="block">
            <span className="block text-neutral-600">Tournament</span>
            <select
              className={`mt-1 max-w-md ${fieldClass}`}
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
          </label>

          <label className="block">
            <span className="block text-neutral-600">Round</span>
            <select
              className={`mt-1 ${fieldClass}`}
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
          </label>

          <button
            type="button"
            className={secondaryActionClass}
            onClick={exportRoundImage}
            disabled={!selectedTournamentId || selectedRoundPairings.length === 0}
          >
            Export Round Image
          </button>
        </section>

        {message && (
          <p role="status" className="mt-4 text-sm text-neutral-700">
            {message}
          </p>
        )}

        <section aria-labelledby="round-schedule-heading" className="mt-8">
          <div className="flex items-end justify-between gap-4">
            <h2 id="round-schedule-heading" className="text-2xl font-semibold">
              Round {roundNumber}
            </h2>
            {selectedRoundPairings.length > 0 ? (
              <p className="shrink-0 text-sm text-neutral-600">
                {selectedRoundPairings.length}{" "}
                {selectedRoundPairings.length === 1 ? "pairing" : "pairings"}
              </p>
            ) : null}
          </div>

          {selectedRoundPairings.length === 0 && (
            <div className="mt-5 border-y border-neutral-300 py-14 text-center">
              <p className="text-sm text-neutral-600">No pairings for Round {roundNumber}.</p>
            </div>
          )}

          {selectedRoundPairings.length > 0 && (
            <div className="-mx-5 mt-5 overflow-x-auto px-5 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[980px] border-collapse text-left text-sm text-black">
                <thead>
                  <tr className="border-b border-neutral-400">
                    <th scope="col" className="whitespace-nowrap py-2.5 pr-4 text-xs font-semibold text-neutral-600">Room</th>
                    <th scope="col" className="whitespace-nowrap py-2.5 pr-4 text-xs font-semibold text-neutral-600">P Team</th>
                    <th scope="col" className="whitespace-nowrap py-2.5 pr-4 text-xs font-semibold text-neutral-600">D Team</th>
                    <th scope="col" className="whitespace-nowrap py-2.5 pr-4 text-xs font-semibold text-neutral-600">Presiding Judge</th>
                    <th scope="col" className="whitespace-nowrap py-2.5 pr-4 text-xs font-semibold text-neutral-600">Scoring Judge(s)</th>
                    <th scope="col" className="whitespace-nowrap py-2.5 text-xs font-semibold text-neutral-600">Save</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedRoundPairings.map((pairing) => (
                    <tr key={pairing.id} className="border-b border-neutral-200 align-top">
                      <td className="py-3 pr-4">
                        <input
                          aria-label={`Room for Round ${pairing.roundNumber}, ${teamDisplay(pairing.prosecutionTeam)} versus ${teamDisplay(pairing.defenseTeam)}`}
                          className={`w-32 ${cellInputClass}`}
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
                      <td className="py-3 pr-4 pt-5 font-semibold">
                        {teamDisplay(pairing.prosecutionTeam)}
                      </td>
                      <td className="py-3 pr-4 pt-5 font-semibold">
                        {teamDisplay(pairing.defenseTeam)}
                      </td>
                      <td className="py-3 pr-4">
                        <input
                          aria-label={`Presiding Judge for Round ${pairing.roundNumber}, ${teamDisplay(pairing.prosecutionTeam)} versus ${teamDisplay(pairing.defenseTeam)}`}
                          className={`w-52 ${cellInputClass}`}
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
                          className={`w-64 ${cellInputClass}`}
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
                          className="inline-flex min-h-10 items-center rounded-md border border-black bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                          onClick={() => saveSchedule(pairing.id)}
                        >
                          Save
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </TournamentOperationsShell>
  );
}
