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
  presidingJudgeName: string | null;
  scoringJudgeNames: string | null;
  prosecutionTeam: Team | null;
  defenseTeam: Team | null;
};

function teamDisplay(team: Team | null) {
  if (!team) {
    return "Team ?";
  }

  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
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
      }),
    });

    const data = await res.json();

    if (res.ok) {
      const pairingsRes = await fetch(
        `/api/pairings?tournamentId=${selectedTournamentId}`
      );
      const pairingsData = await pairingsRes.json();

      setPairings(pairingsData);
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
            Create preliminary round matchups by assigning one team to P and one team to D.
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

        <form onSubmit={createPairing} className="rounded-xl border border-neutral-300 bg-white p-5">
          <h2 className="text-lg font-semibold text-black">Create Pairing</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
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
          </div>

          <div className="mt-4">
            <button className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100">
              Create Pairing
            </button>

            {message && <p className="mt-3 text-sm text-black">{message}</p>}
          </div>
        </form>

        <section className="rounded-xl border border-neutral-300 bg-white p-5">
          <h2 className="text-lg font-semibold text-black">Pairings</h2>

          <div className="mt-4 overflow-x-auto">
            {pairings.length === 0 && (
              <div className="rounded-xl border border-neutral-300 bg-white p-4 text-sm text-black">
                No pairings yet.
              </div>
            )}

            {pairings.length > 0 && (
              <table className="w-full min-w-[720px] border-collapse text-left text-sm text-black">
                <thead>
                  <tr className="border-b border-neutral-300">
                    <th className="py-3 pr-4 font-semibold">Round</th>
                    <th className="py-3 pr-4 font-semibold">Room</th>
                    <th className="py-3 pr-4 font-semibold">P Team</th>
                    <th className="py-3 pr-4 font-semibold">D Team</th>
                  </tr>
                </thead>
                <tbody>
                  {pairings.map((pairing) => (
                    <tr key={pairing.id} className="border-b border-neutral-200">
                      <td className="py-3 pr-4">Round {pairing.roundNumber}</td>
                      <td className="py-3 pr-4">{pairing.room || "—"}</td>
                      <td className="py-3 pr-4">{teamDisplay(pairing.prosecutionTeam)}</td>
                      <td className="py-3 pr-4">{teamDisplay(pairing.defenseTeam)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
