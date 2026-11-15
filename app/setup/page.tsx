"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import { interfaceHref, readActiveTournamentId } from "@/lib/interface-navigation";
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

// Official: the Classic "Setup Tournament" page is retired. It was read-only (tournament creation
// is an operator-controlled provisioning action), and the Modern dashboard shows the same
// details, so the legacy URL opens the dashboard with the same tournament. The dashboard
// re-authorizes that tournament before showing anything.
function RetiredOfficialSetupRedirect() {
  const router = useRouter();
  useEffect(() => {
    let remembered: string | null = null;
    try {
      remembered = window.localStorage.getItem("activeTournamentId");
    } catch {
      // Storage may be unavailable; the dashboard picks an authorized tournament itself.
    }
    const storage = { getItem: () => remembered };
    router.replace(interfaceHref("/admin", readActiveTournamentId(window.location.search, storage)));
  }, [router]);
  return (
    <main className="flex min-h-screen items-center justify-center bg-white p-6 text-black" role="status">
      <p className="text-sm font-medium">Opening the dashboard...</p>
    </main>
  );
}

export default function SetupPage() {
  return PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official" ? (
    <RetiredOfficialSetupRedirect />
  ) : (
    <BetaSetupPage />
  );
}
