"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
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
  const { homeLink, navigation } = useOperationsNavigation();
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
    <TournamentOperationsShell navigation={navigation}>
      <div className="max-w-2xl py-8 sm:py-10">
        <section>
          <Link
            href={homeLink.href}
            className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
          >
            ← {homeLink.backLabel}
          </Link>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
            Setup Tournament
          </h1>
          <p className="mt-3 text-sm leading-6 text-neutral-600 sm:text-base">
            Create a tournament. Its ranking formula is saved at creation and is
            read-only during normal operations.
          </p>
        </section>

        <section
          className="mt-7 border-y border-neutral-300 py-5 text-sm"
          aria-live="polite"
        >
          <h2 className="text-neutral-600">Active Tournament</h2>

          {activeTournamentStatus === "loading" && (
            <p className="mt-1">Loading active tournament...</p>
          )}

          {activeTournamentStatus === "missing-selection" && (
            <p className="mt-1">No active tournament selected.</p>
          )}

          {activeTournamentStatus === "missing-tournament" && (
            <p className="mt-1">
              Active tournament could not be found. Select it again on the home
              page.
            </p>
          )}

          {activeTournamentStatus === "error" && (
            <p className="mt-1">Failed to load active tournament.</p>
          )}

          {activeTournamentStatus === "ready" &&
            activeTournament &&
            activeFormula && (
              <dl className="mt-1 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                <div>
                  <dt className="sr-only">Name</dt>
                  <dd className="font-semibold">{activeTournament.name}</dd>
                </div>
                <div>
                  <dt className="text-neutral-600">Ranking formula (read-only)</dt>
                  <dd className="mt-1 font-semibold">{activeFormula.displayName}</dd>
                </div>
              </dl>
            )}
        </section>

        <form onSubmit={createTournament} className="mt-8 space-y-5">
          <h2 className="text-2xl font-semibold">New tournament</h2>
          <div>
            <label className="block text-sm font-semibold text-black">Tournament Name</label>
            <input
              className="mt-1 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label className="block text-sm font-semibold text-black">Number of Rounds</label>
              <input
                type="number"
                className="mt-1 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                value={rounds}
                onChange={(e) => setRounds(Number(e.target.value))}
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-black">Team Format</label>
              <select
                className="mt-1 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                value={format}
                onChange={(e) => setFormat(e.target.value)}
              >
                <option value="4v4">4v4</option>
              </select>
            </div>
          </div>

          <button className="inline-flex min-h-11 items-center justify-center rounded-md border border-black bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]">
            Create Tournament
          </button>

          {message && (
            <p role="status" className="text-sm text-neutral-700">
              {message}
            </p>
          )}

          {formula && (
            <div className="border-t border-neutral-300 pt-4 text-sm text-black">
              <p className="text-neutral-600">Ranking formula (read-only)</p>
              <p className="mt-1 font-semibold">{formula.displayName}</p>
              <p className="mt-1 text-neutral-700">{formula.shortExplanation}</p>
            </div>
          )}
        </form>
      </div>
    </TournamentOperationsShell>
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
