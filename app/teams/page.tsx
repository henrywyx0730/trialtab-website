"use client";

import { useEffect, useState } from "react";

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
  members: TeamMember[];
};

type TeamMember = {
  id: string;
  name: string;
};

function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);

  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }

  return a.localeCompare(b);
}

export default function TeamsPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamNumber, setTeamNumber] = useState("");
  const [teamName, setTeamName] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    async function loadTournaments() {
      const res = await fetch("/api/tournaments");
      const data = await res.json();

      setTournaments(data);
    }

    loadTournaments();
  }, []);

  useEffect(() => {
    if (!selectedTournamentId) {
      setTeams([]);
      return;
    }

    async function loadTeams() {
      const res = await fetch(`/api/teams?tournamentId=${selectedTournamentId}`);
      const data = await res.json();
      setTeams(data);
    }

    loadTeams();
  }, [selectedTournamentId]);

  async function createTeam(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    const res = await fetch("/api/teams", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tournamentId: selectedTournamentId,
        teamNumber,
        name: teamName,
      }),
    });

    const data = await res.json();

    if (res.ok) {
      setTeams((current) =>
        [...current, { ...data, members: data.members ?? [] }].sort((a, b) =>
          compareTeamNumbers(a.teamNumber, b.teamNumber)
        )
      );
      setTeamNumber("");
      setTeamName("");
      setMessage(`Created team ${data.teamNumber}`);
    } else {
      setMessage(data.error || "Something went wrong");
    }
  }

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-4xl space-y-8">
        <div>
          <a href="/" className="text-sm text-black hover:text-black">
            ← Back
          </a>
          <h1 className="mt-6 text-3xl font-semibold text-black">Teams</h1>
          <p className="mt-2 text-black">
            Add team numbers for the selected NUMT tournament.
          </p>
        </div>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <label className="block text-sm text-black">Tournament</label>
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
          onSubmit={createTeam}
          className="space-y-5 rounded-2xl border border-neutral-300 bg-white p-6"
        >
          <div>
            <label className="block text-sm text-black">Team Number</label>
            <input
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={teamNumber}
              onChange={(e) => setTeamNumber(e.target.value)}
              placeholder="101"
              required
            />
          </div>

          <div>
            <label className="block text-sm text-black">Team Name / School</label>
            <input
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={teamName}
              onChange={(e) => setTeamName(e.target.value)}
              placeholder="Optional"
            />
          </div>

          <button className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100">
            Add Team
          </button>

          {message && <p className="text-sm text-black">{message}</p>}
        </form>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <h2 className="text-xl font-semibold text-black">Team List</h2>

          <div className="mt-4 space-y-3">
            {teams.length === 0 && (
              <div className="rounded-xl border border-neutral-300 bg-white p-4 text-black">
                No teams yet.
              </div>
            )}

            {teams.map((team) => (
              <div
                key={team.id}
                className="rounded-xl border border-neutral-300 bg-white p-4 text-black"
              >
                <p className="font-semibold">Team {team.teamNumber}</p>
                {team.members.length > 0 ? (
                  <ul className="mt-2 space-y-1 text-sm text-black">
                    {team.members.map((member) => (
                      <li key={member.id}>{member.name}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-sm">{team.name || "—"}</p>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
