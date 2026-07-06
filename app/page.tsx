"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
};

const workflow = [
  {
    number: "1",
    title: "Setup Tournament",
    description: "Create or select the tournament.",
    actions: [{ href: "/setup", label: "Open Setup" }],
  },
  {
    number: "2",
    title: "Teams",
    description: "Confirm team numbers, names, and members.",
    actions: [{ href: "/teams", label: "Manage Teams" }],
  },
  {
    number: "3",
    title: "Pairings",
    description: "Create round matchups and assign each side.",
    actions: [{ href: "/pairings", label: "Create Pairings" }],
  },
  {
    number: "4",
    title: "Courtroom Schedule",
    description: "Assign rooms and judges, then export the round schedule.",
    actions: [{ href: "/courtrooms", label: "Open Schedule" }],
  },
  {
    number: "5",
    title: "Paper Ballot Entry",
    description: "Enter collected paper ballots and mark Courtroom All Loss if needed.",
    actions: [{ href: "/ballots", label: "Enter Ballots" }],
    primary: true,
  },
  {
    number: "6",
    title: "Ballot Review",
    description: "Review submitted ballots and delete mistaken entries.",
    actions: [{ href: "/ballot-review", label: "Review Ballots" }],
  },
  {
    number: "7",
    title: "Standings / Export",
    description: "View standings and export CSV files.",
    actions: [{ href: "/standings", label: "Standings & Export" }],
  },
  {
    number: "8",
    title: "Individual Awards",
    description: "Check preliminary OA and OW results.",
    actions: [{ href: "/awards", label: "Individual Awards" }],
  },
  {
    number: "9",
    title: "Championship Round",
    description: "Enter final-round ballots without changing preliminary results.",
    actions: [{ href: "/championship", label: "Open Championship" }],
  },
];

export default function Home() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");

  useEffect(() => {
    async function loadTournaments() {
      const res = await fetch("/api/tournaments");
      const data = await res.json();

      setTournaments(data);

      const storedId = window.localStorage.getItem("activeTournamentId") || "";
      const storedName =
        window.localStorage.getItem("activeTournamentName") || "";

      if (storedId) {
        setActiveTournamentId(storedId);
        setActiveTournamentName(
          storedName ||
            data.find((tournament: Tournament) => tournament.id === storedId)
              ?.name ||
            ""
        );
      }
    }

    loadTournaments();
  }, []);

  function updateActiveTournament(tournamentId: string) {
    const tournament = tournaments.find((item) => item.id === tournamentId);

    setActiveTournamentId(tournamentId);
    setActiveTournamentName(tournament?.name || "");

    if (tournament) {
      window.localStorage.setItem("activeTournamentId", tournament.id);
      window.localStorage.setItem("activeTournamentName", tournament.name);
    } else {
      window.localStorage.removeItem("activeTournamentId");
      window.localStorage.removeItem("activeTournamentName");
    }
  }

  return (
    <main className="min-h-screen bg-white px-6 py-10 text-black md:px-10">
      <div className="mx-auto max-w-4xl space-y-8">
        <section className="border-b border-neutral-300 bg-white pb-8">
          <p className="text-sm font-medium uppercase tracking-[0.35em] text-black">
            NUMT Tabulator v0.1
          </p>

          <h1 className="mt-4 text-4xl font-semibold tracking-tight text-black md:text-5xl">
            Paper Ballot Tabulation System
          </h1>

          <p className="mt-4 max-w-3xl text-base leading-7 text-black">
            Use this page as the tab room checklist after each round: set up the
            tournament, confirm teams, create pairings, enter paper ballots, and
            publish results.
          </p>

          <div className="mt-6 rounded-xl border border-neutral-300 bg-white p-4">
            <label className="block text-sm font-medium text-black">
              Active Tournament
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={activeTournamentId}
              onChange={(e) => updateActiveTournament(e.target.value)}
            >
              <option value="">Please Select</option>
              {tournaments.map((tournament) => (
                <option key={tournament.id} value={tournament.id}>
                  {tournament.name} · {tournament.format} · {tournament.rounds} rounds
                </option>
              ))}
            </select>
            <p className="mt-3 text-sm text-black">
              Active Tournament: {activeTournamentName || "None selected"}
            </p>
          </div>
        </section>

        <section className="space-y-3">
          {workflow.map((step) => (
            <div
              key={step.number}
              className={`grid gap-4 rounded-xl bg-white p-4 text-black md:grid-cols-[3rem_1fr_auto] md:items-center ${
                step.primary
                  ? "border-2 border-black"
                  : "border border-neutral-300"
              }`}
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-full border border-black text-sm font-semibold text-black">
                {step.number}
              </div>

              <div>
                <h2 className="text-lg font-semibold text-black">
                  {step.title}
                </h2>
                <p className="mt-1 text-sm leading-6 text-black">
                  {step.description}
                </p>
              </div>

              <div className="flex flex-col gap-2 md:flex-row md:justify-end">
                {step.actions.map((action) => (
                  <Link
                    key={action.href}
                    href={action.href}
                    className="rounded-xl border border-black bg-white px-4 py-2 text-center text-sm font-medium text-black hover:bg-neutral-100"
                  >
                    {action.label}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}
