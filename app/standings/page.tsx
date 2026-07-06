"use client";

import { useEffect, useState } from "react";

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

function downloadExport(type: "standings" | "ballots", tournamentId: string) {
  if (!tournamentId) return;

  window.location.href = `/api/export/${type}?tournamentId=${tournamentId}`;
}

export default function StandingsPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [standings, setStandings] = useState<Standing[]>([]);
  const [message, setMessage] = useState("");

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
            Rankings use official W after All Loss penalties, with losses and PD
            calculated from entered scores.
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
              onClick={() => downloadExport("standings", selectedTournamentId)}
              className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
            >
              Download Standings CSV
            </button>

            <button
              onClick={() => downloadExport("ballots", selectedTournamentId)}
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
                S = 6W + 4CS + 2 × PD / (|PD| + 20). CS uses opponents&apos;
                raw ballot wins.
              </p>
            </div>

            <p className="text-sm text-black">
              Tiebreak display order: S, Official W, CS, PD, Team #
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
