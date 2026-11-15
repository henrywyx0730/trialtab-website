"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import OfficialHeaderBar, {
  ClassicTabulatorBrand,
  OFFICIAL_HEADER_ACTION_CLASS,
} from "@/components/official-header-bar";
import { useTrialTabInterface } from "@/components/trialtab-interface-context";
import {
  loadHomepage,
  type HomepageLoadResult,
  type HomepageTournament,
} from "@/lib/identity/homepage-client";
import { logoutAuthenticatedUser } from "@/lib/identity/authentication-entry-client";
import { recentHomepageResult } from "@/lib/identity/recent-access-results";
import { adminHomeOpensModern, interfaceHref } from "@/lib/interface-navigation";

type PageState =
  | HomepageLoadResult
  | Readonly<{ kind: "LOADING" }>
  | Readonly<{ kind: "OPENING_MODERN" }>;

const workflow = [
  ["1", "Setup Tournament", "Create or select the tournament.", "/setup", "Open Setup"],
  ["2", "Teams", "Confirm team numbers, names, and members.", "/teams", "Manage Teams"],
  ["3", "Pairings", "Create round matchups and assign each side.", "/pairings", "Create Pairings"],
  ["4", "Courtroom Schedule", "Assign rooms and judges, then export the round schedule.", "/courtrooms", "Open Schedule"],
  ["5", "Paper Ballot Entry", "Enter collected paper ballots and mark Courtroom All Loss if needed.", "/ballots", "Enter Ballots"],
  ["6", "Ballot Review", "Review online and paper Ballots with their audit history.", "/ballot-review", "Review Ballots"],
  ["7", "Standings / Export", "View current opponent-adjusted standings and export results.", "/standings", "Standings & Export"],
  ["8", "Individual Awards", "Check current attorney and witness award calculations.", "/awards", "Individual Awards"],
  ["9", "Championship Round", "Enter final-round Ballots without changing preliminary results.", "/championship", "Open Championship"],
] as const;

function tournamentHref(path: string, tournamentId: string) {
  return `${path}?tournamentId=${encodeURIComponent(tournamentId)}`;
}

function chooseInitialTournament(tournaments: readonly HomepageTournament[]) {
  const admins = tournaments.filter(({ roles }) => roles.includes("ADMIN"));
  // A tournament carried by the interface switch is honored only if this account administers it.
  const requested = new URLSearchParams(window.location.search).get("tournamentId");
  const remembered = window.localStorage.getItem("activeTournamentId");
  return (
    admins.find(({ id }) => id === requested) ??
    admins.find(({ id }) => id === remembered) ??
    admins[0]
  );
}

export default function OfficialScoringHome() {
  const router = useRouter();
  const { forgetAdminAccess, recorded } = useTrialTabInterface();
  // Unless this browser recorded Classic, "/" is only a router for ADMINs: it shows a neutral
  // loading state (never the Classic page) until the server answers, then opens Modern.
  const [opensModern] = useState(() => adminHomeOpensModern(recorded));
  // After a client-side switch, start from the result this tab verified moments ago; the mount
  // effect below always replaces it with a fresh server answer.
  const [state, setState] = useState<PageState>(() => {
    const recent = recentHomepageResult();
    return recent && !(opensModern && chooseInitialTournament(recent.tournaments))
      ? recent
      : { kind: "LOADING" };
  });
  const [activeTournamentId, setActiveTournamentId] = useState(() => {
    const recent = recentHomepageResult();
    return recent ? (chooseInitialTournament(recent.tournaments)?.id ?? "") : "";
  });
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let active = true;
    void loadHomepage().then((result) => {
      if (!active) return;
      if (result.kind === "AUTHENTICATED" && opensModern) {
        const initial = chooseInitialTournament(result.tournaments);
        if (initial) {
          // The dashboard authorizes the carried tournament again before showing anything.
          setState({ kind: "OPENING_MODERN" });
          router.replace(interfaceHref("/admin", initial.id));
          return;
        }
      }
      setState(result);
      if (result.kind === "AUTHENTICATED") {
        const initial = chooseInitialTournament(result.tournaments);
        setActiveTournamentId(initial?.id ?? "");
        if (initial) {
          window.localStorage.setItem("activeTournamentId", initial.id);
          window.localStorage.setItem("activeTournamentName", initial.name);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [opensModern, router]);

  const adminTournaments = useMemo(
    () =>
      state.kind === "AUTHENTICATED"
        ? state.tournaments.filter(({ roles }) => roles.includes("ADMIN"))
        : [],
    [state]
  );
  const activeTournament = adminTournaments.find(
    ({ id }) => id === activeTournamentId
  );
  const officialReady =
    activeTournament?.rankingFormulaVersion === "opponent_adjusted_v2";

  function selectTournament(tournamentId: string) {
    const selected = adminTournaments.find(({ id }) => id === tournamentId);
    setActiveTournamentId(selected?.id ?? "");
    if (selected) {
      window.localStorage.setItem("activeTournamentId", selected.id);
      window.localStorage.setItem("activeTournamentName", selected.name);
    }
  }

  async function signOut() {
    setSigningOut(true);
    const result = await logoutAuthenticatedUser();
    setSigningOut(false);
    if (result.kind !== "SIGNED_OUT") return;
    forgetAdminAccess();
    window.localStorage.removeItem("activeTournamentId");
    window.localStorage.removeItem("activeTournamentName");
    setState({ kind: "ANONYMOUS" });
  }

  if (opensModern && (state.kind === "LOADING" || state.kind === "OPENING_MODERN")) {
    return (
      <div className="min-h-screen bg-white text-black">
        <OfficialHeaderBar brand={<ClassicTabulatorBrand />} />
        <main className="flex min-h-[65vh] items-center justify-center px-6" role="status">
          <div className="text-center">
            <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
            <p className="mt-4 text-sm font-medium">
              {state.kind === "OPENING_MODERN" ? "Opening your dashboard..." : "Checking your session..."}
            </p>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white text-black">
    <OfficialHeaderBar
      brand={<ClassicTabulatorBrand />}
      signOut={
        state.kind === "AUTHENTICATED" ? (
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void signOut()}
            className={OFFICIAL_HEADER_ACTION_CLASS}
          >
            {signingOut ? "Signing out..." : "Sign out"}
          </button>
        ) : (
          <Link href="/login" className={OFFICIAL_HEADER_ACTION_CLASS}>
            Sign in
          </Link>
        )
      }
    />
    <main className="px-6 py-8 md:px-10">
      <div className="mx-auto max-w-4xl space-y-8">

        <section className="border-b border-neutral-300 pb-8">
          <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">
            Paper Ballot Tabulation System
          </h1>
          <p className="mt-4 max-w-3xl text-base leading-7">
            Use this page as the tab room checklist after each round: confirm the
            tournament, teams, Pairings, courtroom schedule, Ballots, and results.
          </p>

          {state.kind === "LOADING" ? (
            <p className="mt-6 text-sm" role="status">Checking your session...</p>
          ) : null}
          {state.kind === "ANONYMOUS" ? (
            <div className="mt-6 border-l-4 border-black pl-4">
              <p className="font-semibold">Official scoring requires an authorized account.</p>
              <Link href="/login" className="mt-3 inline-block text-sm font-semibold underline">
                Sign in with email
              </Link>
            </div>
          ) : null}
          {state.kind === "FORBIDDEN" || state.kind === "UNAVAILABLE" ? (
            <p className="mt-6 border-l-4 border-black pl-4 text-sm" role="alert">
              Official tournament access is unavailable. No tournament data was shown.
            </p>
          ) : null}

          {state.kind === "AUTHENTICATED" && adminTournaments.length > 0 ? (
            <div className="mt-6 rounded-xl border border-neutral-300 p-4">
              <label htmlFor="official-active-tournament" className="block text-sm font-medium">
                Active Tournament
              </label>
              <select
                id="official-active-tournament"
                className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3"
                value={activeTournamentId}
                onChange={(event) => selectTournament(event.target.value)}
              >
                {adminTournaments.map((tournament) => (
                  <option key={tournament.id} value={tournament.id}>
                    {tournament.name} · {tournament.format} · {tournament.rounds} rounds
                  </option>
                ))}
              </select>
              <p className="mt-3 text-sm">
                Active Tournament: {activeTournament?.name ?? "None selected"}
              </p>
              {!officialReady ? (
                <p className="mt-3 border-l-4 border-red-700 pl-3 text-sm font-semibold text-red-800" role="alert">
                  Current opponent-adjusted scoring is required. This tournament is
                  blocked from Official Scoring.
                </p>
              ) : null}
            </div>
          ) : null}

          {state.kind === "AUTHENTICATED" && adminTournaments.length === 0 ? (
            <div className="mt-6 border-l-4 border-black pl-4">
              <p className="font-semibold">No official tab-room access</p>
              <p className="mt-2 text-sm leading-6">
                Your account has no current ADMIN membership. Judge access remains
                available only through the authorized Judge Portal.
              </p>
              {state.tournaments
                .filter(({ roles }) => roles.includes("JUDGE"))
                .map((tournament) => (
                  <Link
                    key={tournament.id}
                    href={tournamentHref("/judge", tournament.id)}
                    className="mt-3 block text-sm font-semibold underline"
                  >
                    Open {tournament.name} Judge Portal
                  </Link>
                ))}
            </div>
          ) : null}
        </section>

        {state.kind === "AUTHENTICATED" && activeTournament && officialReady ? (
          <section aria-label="Official tournament workflow" className="space-y-3">
            {workflow.map(([number, title, description, href, label]) => (
              <div
                key={number}
                className={`grid gap-4 rounded-xl bg-white p-4 md:grid-cols-[3rem_1fr_auto] md:items-center ${
                  number === "5" ? "border-2 border-black" : "border border-neutral-300"
                }`}
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-black text-sm font-semibold">
                  {number}
                </div>
                <div>
                  <h2 className="text-lg font-semibold">{title}</h2>
                  <p className="mt-1 text-sm leading-6">{description}</p>
                </div>
                <Link
                  href={tournamentHref(href, activeTournament.id)}
                  onClick={() => selectTournament(activeTournament.id)}
                  className="rounded-xl border border-black px-4 py-2 text-center text-sm font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                >
                  {label}
                </Link>
              </div>
            ))}
          </section>
        ) : null}
      </div>
    </main>
    </div>
  );
}
