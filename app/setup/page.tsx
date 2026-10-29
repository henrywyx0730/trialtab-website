"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import ApplicationModeSwitcher from "@/components/application-mode-switcher";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
} from "@/lib/authorization/admin-dashboard-client";
import { getRankingFormulaMetadata } from "@/lib/standings/metadata";
import type {
  RankingFormulaMetadata,
  RankingFormulaVersion,
} from "@/lib/standings/types";

type Tournament = {
  id: string;
  name: string;
  rankingFormulaVersion: RankingFormulaVersion;
};

type ActiveTournamentStatus =
  | "loading"
  | "ready"
  | "missing-selection"
  | "missing-tournament"
  | "error";

function BetaSetupPage() {
  const [name, setName] = useState("NUMT 2026 Summer");
  const [rounds, setRounds] = useState(4);
  const [format, setFormat] = useState("4v4");
  const [message, setMessage] = useState("");
  const [formula, setFormula] = useState<RankingFormulaMetadata | null>(null);
  const [activeTournament, setActiveTournament] =
    useState<Tournament | null>(null);
  const [activeTournamentStatus, setActiveTournamentStatus] =
    useState<ActiveTournamentStatus>("loading");

  useEffect(() => {
    let cancelled = false;

    async function loadActiveTournament() {
      try {
        const storedId =
          window.localStorage.getItem("activeTournamentId") || "";
        const res = await fetch("/api/tournaments");

        if (cancelled) return;

        if (!res.ok) {
          setActiveTournamentStatus("error");
          return;
        }

        const data = await res.json();

        if (cancelled) return;

        if (!Array.isArray(data)) {
          setActiveTournamentStatus("error");
          return;
        }

        if (!storedId) {
          setActiveTournamentStatus("missing-selection");
          return;
        }

        const selectedTournament = data.find(
          (tournament: Tournament) => tournament.id === storedId
        );

        if (!selectedTournament) {
          setActiveTournamentStatus("missing-tournament");
          return;
        }

        setActiveTournament(selectedTournament);
        setActiveTournamentStatus("ready");
      } catch {
        if (!cancelled) setActiveTournamentStatus("error");
      }
    }

    loadActiveTournament();

    return () => {
      cancelled = true;
    };
  }, []);

  const activeFormula = activeTournament
    ? getRankingFormulaMetadata(activeTournament.rankingFormulaVersion)
    : null;

  async function createTournament(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");
    setFormula(null);

    const res = await fetch("/api/tournaments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, rounds, format }),
    });
    const data = await res.json();

    if (res.ok) {
      setMessage(`Created tournament: ${data.name}`);
      setFormula(data.formula);
    } else {
      setMessage(data.error || "Something went wrong");
    }
  }

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="text-sm text-black hover:underline">
          ← Back
        </Link>
        <h1 className="mt-6 text-3xl font-semibold">Setup Tournament</h1>
        <p className="mt-2 text-black">
          Create a tournament. Its ranking formula is saved at creation and is
          read-only during normal operations.
        </p>

        <section
          className="mt-8 rounded-2xl border border-neutral-300 bg-white p-6 text-black"
          aria-live="polite"
        >
          <h2 className="text-xl font-semibold">Active Tournament</h2>

          {activeTournamentStatus === "loading" && (
            <p className="mt-3 text-sm">Loading active tournament...</p>
          )}

          {activeTournamentStatus === "missing-selection" && (
            <p className="mt-3 text-sm">No active tournament selected.</p>
          )}

          {activeTournamentStatus === "missing-tournament" && (
            <p className="mt-3 text-sm">
              Active tournament could not be found. Select it again on the home
              page.
            </p>
          )}

          {activeTournamentStatus === "error" && (
            <p className="mt-3 text-sm">Failed to load active tournament.</p>
          )}

          {activeTournamentStatus === "ready" &&
            activeTournament &&
            activeFormula && (
              <div className="mt-3 text-sm">
                <p className="font-medium">{activeTournament.name}</p>
                <div className="mt-4 border-t border-neutral-300 pt-4">
                  <p className="font-medium">Ranking formula (read-only)</p>
                  <p className="mt-1">{activeFormula.displayName}</p>
                </div>
              </div>
            )}
        </section>

        <form
          onSubmit={createTournament}
          className="mt-6 space-y-5 rounded-2xl border border-neutral-300 bg-white p-6"
        >
          <div>
            <label className="block text-sm text-black">Tournament Name</label>
            <input
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-sm text-black">Number of Rounds</label>
            <input
              type="number"
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={rounds}
              onChange={(e) => setRounds(Number(e.target.value))}
            />
          </div>

          <div>
            <label className="block text-sm text-black">Team Format</label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={format}
              onChange={(e) => setFormat(e.target.value)}
            >
              <option value="4v4">4v4</option>
            </select>
          </div>

          <button className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100">
            Create Tournament
          </button>

          {message && <p className="text-sm text-black">{message}</p>}

          {formula && (
            <div className="border-t border-neutral-300 pt-4 text-sm text-black">
              <p className="font-medium">Ranking formula (read-only)</p>
              <p className="mt-1">{formula.displayName}</p>
              <p className="mt-1">{formula.shortExplanation}</p>
            </div>
          )}
        </form>
      </div>
    </main>
  );
}

function OfficialSetupPage() {
  const [state, setState] = useState<AdminDashboardResult | { kind: "LOADING" }>({
    kind: "LOADING",
  });
  const [tournamentId, setTournamentId] = useState("");

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      if (result.kind !== "AUTHORIZED") {
        setState(result);
        return;
      }
      const requestedId = new URLSearchParams(window.location.search).get(
        "tournamentId"
      );
      const selected = selectAuthorizedAdminTournament(
        result.tournaments,
        requestedId,
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setState({ kind: "FORBIDDEN" });
        return;
      }
      window.localStorage.setItem("activeTournamentId", selected.id);
      window.localStorage.setItem("activeTournamentName", selected.name);
      setTournamentId(selected.id);
      setState(result);
    });
    return () => {
      active = false;
    };
  }, []);

  const tournament =
    state.kind === "AUTHORIZED"
      ? state.tournaments.find(({ id }) => id === tournamentId)
      : null;
  const officialReady = tournament?.rankingFormulaVersion === "opponent_adjusted_v2";

  return (
    <main className="min-h-screen bg-white p-6 text-black sm:p-10">
      <div className="mx-auto max-w-2xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-300 pb-5">
          <Link href="/" className="text-sm font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]">
            ← Official workflow
          </Link>
          <ApplicationModeSwitcher />
        </header>
        <h1 className="mt-8 text-3xl font-semibold">Setup Tournament</h1>
        {state.kind === "LOADING" ? <p className="mt-6" role="status">Loading authorized tournament...</p> : null}
        {tournament ? (
          <section className="mt-8 rounded-2xl border border-neutral-300 bg-white p-6">
            <h2 className="text-xl font-semibold">{tournament.name}</h2>
            <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-3">
              <div><dt className="text-neutral-600">Format</dt><dd className="mt-1 font-semibold">{tournament.format}</dd></div>
              <div><dt className="text-neutral-600">Rounds</dt><dd className="mt-1 font-semibold">{tournament.rounds}</dd></div>
              <div><dt className="text-neutral-600">Ranking</dt><dd className="mt-1 font-semibold">{officialReady ? "Opponent-adjusted" : "Legacy (retired)"}</dd></div>
            </dl>
            {!officialReady ? (
              <p className="mt-5 border-l-4 border-red-700 pl-3 text-sm font-semibold text-red-800" role="alert">
                Current opponent-adjusted scoring is required. This tournament is
                blocked from Official Scoring.
              </p>
            ) : null}
            <p className="mt-6 border-t border-neutral-300 pt-5 text-sm leading-6">
              Creating the first tournament is an operator-controlled provisioning action. It is intentionally unavailable in the browser and cannot be performed by an ordinary tournament ADMIN.
            </p>
          </section>
        ) : state.kind !== "LOADING" ? (
          <p className="mt-8 border-l-4 border-black pl-4" role="alert">
            This tournament is unavailable or your ADMIN access has changed.
          </p>
        ) : null}
      </div>
    </main>
  );
}

export default function SetupPage() {
  return PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official" ? (
    <OfficialSetupPage />
  ) : (
    <BetaSetupPage />
  );
}
