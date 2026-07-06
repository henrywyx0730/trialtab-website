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
  prosecutionTeam: Team | null;
  defenseTeam: Team | null;
};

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

  const selectedTournament = useMemo(
    () => tournaments.find((tournament) => tournament.id === selectedTournamentId),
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
      setTeams([]);
      setPairings([]);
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
      setRoom("");
      setMessage("Created pairing.");
    } else {
      setMessage(data.error || "Something went wrong");
    }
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
            Create round pairings by assigning one team to π and one team to Δ.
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
              π Team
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
              Δ Team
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
          <h2 className="text-xl font-semibold text-black">Pairing List</h2>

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
                      π Team {pairing.prosecutionTeam?.teamNumber || "?"}
                      {pairing.prosecutionTeam?.name
                        ? ` · ${pairing.prosecutionTeam.name}`
                        : ""}
                    </p>
                    <p className="mt-1 text-sm text-black">
                      Δ Team {pairing.defenseTeam?.teamNumber || "?"}
                      {pairing.defenseTeam?.name
                        ? ` · ${pairing.defenseTeam.name}`
                        : ""}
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
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
