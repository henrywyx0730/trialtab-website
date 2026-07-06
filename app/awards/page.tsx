"use client";

import { useEffect, useMemo, useState } from "react";

type Tournament = {
  id: string;
  name: string;
  format: string;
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

export default function AwardsPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [standings, setStandings] = useState<AwardStanding[]>([]);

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

    async function loadAwards() {
      const res = await fetch(`/api/awards?tournamentId=${selectedTournamentId}`);
      const data = await res.json();

      setStandings(data);
    }

    loadAwards();
  }, [selectedTournamentId]);

  function AwardList({
    title,
    rows,
  }: {
    title: string;
    rows: AwardStanding[];
  }) {
    return (
      <section className="rounded-2xl border border-neutral-300 bg-white p-6">
        <h2 className="text-xl font-semibold text-black">{title}</h2>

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

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-6xl space-y-8">
        <div>
          <a href="/" className="text-sm text-black hover:underline">
            ← Back
          </a>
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
            onChange={(e) => setSelectedTournamentId(e.target.value)}
          >
            <option value="">Please Select</option>
            {tournaments.map((tournament) => (
              <option key={tournament.id} value={tournament.id}>
                {tournament.name} · {tournament.format}
              </option>
            ))}
          </select>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          <AwardList title="Outstanding Attorneys" rows={attorneyStandings} />
          <AwardList title="Outstanding Witnesses" rows={witnessStandings} />
        </div>
      </div>
    </main>
  );
}
