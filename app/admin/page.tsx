"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import { recentAdminDashboardResult } from "@/lib/identity/recent-access-results";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;

const workflowLinks = [
  {
    href: "/teams",
    title: "Teams",
    description: "Manage team numbers, school names, and team members.",
  },
  {
    href: "/judges",
    title: "Judges",
    description: "Invite Judges and manage their tournament access.",
    includeTournament: true,
  },
  {
    href: "/pairings",
    title: "Pairings",
    description: "Build round matchups and assign Presiding and Scoring Judges.",
  },
  {
    href: "/ballots",
    title: "Ballots",
    description: "Enter paper Ballots and review submitted scoring.",
  },
  {
    href: "/standings",
    title: "Standings",
    description: "Calculate, review, and export tournament results.",
  },
] as const;

const roundTools = [
  {
    href: "/rosters",
    title: "Roster review",
    description: "Review official round rosters and role assignments.",
  },
  {
    href: "/courtrooms",
    title: "Courtroom schedule",
    description: "Manage rooms and legacy display assignments.",
  },
  {
    href: "/ballot-review",
    title: "Ballot review",
    description: "Inspect Ballot details and audited correction history.",
  },
] as const;

const resultsTools = [
  {
    href: "/awards",
    title: "Awards",
    description: "Review individual award nominations.",
  },
  {
    href: "/championship",
    title: "Championship",
    description: "Manage the championship round workflow.",
  },
  // Reconciliation compares against Official Scoring and exists only in Beta.
  ...(PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "beta"
    ? ([
        {
          href: "/reconciliation",
          title: "Scoring reconciliation",
          description: "Compare an Official snapshot with Beta, pairing by pairing.",
        },
      ] as const)
    : []),
] as const;

function rankingFormulaLabel(value: AdminTournament["rankingFormulaVersion"]) {
  return value === "legacy_v1"
    ? "Legacy ranking"
    : "Opponent-adjusted ranking";
}

function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function judgePortalHref(tournamentId: string) {
  return `/judge?tournamentId=${encodeURIComponent(tournamentId)}`;
}

function replaceTournamentPreference(tournamentId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("tournamentId", tournamentId);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function DashboardLink({
  href,
  title,
  description,
  tournament,
  includeTournament,
}: Readonly<{
  href: string;
  title: string;
  description: string;
  tournament: AdminTournament;
  includeTournament?: boolean;
}>) {
  const destination = includeTournament
    ? `${href}?tournamentId=${encodeURIComponent(tournament.id)}`
    : href;
  return (
    <Link
      href={destination}
      onClick={() => rememberTournament(tournament)}
      className="group flex min-h-24 items-start justify-between gap-5 py-5 outline-none focus-visible:ring-2 focus-visible:ring-[#0727bd] focus-visible:ring-offset-4"
    >
      <div>
        <h3 className="font-semibold text-black group-hover:text-[#0727bd]">
          {title}
        </h3>
        <p className="mt-1 max-w-xl text-sm leading-6 text-neutral-600">
          {description}
        </p>
      </div>
      <span
        aria-hidden="true"
        className="mt-0.5 text-lg text-neutral-400 transition group-hover:translate-x-1 group-hover:text-[#0727bd] motion-reduce:transform-none"
      >
        →
      </span>
    </Link>
  );
}

// After a client-side switch, start from the result this tab verified moments ago instead of a
// blank loading screen. Only an AUTHORIZED result for a tournament this account administers is
// reused, and the mount effect below always replaces it with a fresh server answer.
function recentAuthorizedSelection() {
  const recent = recentAdminDashboardResult();
  if (!recent) return null;
  const selected = selectAuthorizedAdminTournament(
    recent.tournaments,
    new URLSearchParams(window.location.search).get("tournamentId"),
    window.localStorage.getItem("activeTournamentId")
  );
  return selected ? { state: recent, selectedId: selected.id } : null;
}

export default function AdminPage() {
  const [initial] = useState(recentAuthorizedSelection);
  const [pageState, setPageState] = useState<PageState>(
    initial?.state ?? { kind: "LOADING" }
  );
  const [selectedTournamentId, setSelectedTournamentId] = useState(
    initial?.selectedId ?? ""
  );

  const refresh = useCallback(async () => {
    setPageState({ kind: "LOADING" });
    const result = await loadAdminDashboard();
    setPageState(result);
    if (result.kind !== "AUTHORIZED") return;

    const requestedId = new URLSearchParams(window.location.search).get(
      "tournamentId"
    );
    const selected = selectAuthorizedAdminTournament(
      result.tournaments,
      requestedId,
      window.localStorage.getItem("activeTournamentId")
    );
    if (!selected) {
      setPageState({ kind: "FORBIDDEN" });
      return;
    }
    setSelectedTournamentId(selected.id);
    rememberTournament(selected);
  }, []);

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      setPageState(result);
      if (result.kind !== "AUTHORIZED") return;

      const requestedId = new URLSearchParams(window.location.search).get(
        "tournamentId"
      );
      const selected = selectAuthorizedAdminTournament(
        result.tournaments,
        requestedId,
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      setSelectedTournamentId(selected.id);
      rememberTournament(selected);
    });
    return () => {
      active = false;
    };
  }, []);

  const selectedTournament = useMemo(() => {
    if (pageState.kind !== "AUTHORIZED") return null;
    return (
      pageState.tournaments.find(({ id }) => id === selectedTournamentId) ??
      pageState.tournaments[0]
    );
  }, [pageState, selectedTournamentId]);

  function selectTournament(id: string) {
    if (pageState.kind !== "AUTHORIZED") return;
    const tournament = pageState.tournaments.find((item) => item.id === id);
    if (!tournament) return;
    setSelectedTournamentId(tournament.id);
    rememberTournament(tournament);
    replaceTournamentPreference(tournament.id);
  }

  return (
    <TournamentOperationsShell
      presentation="modern"
      navigation={[
        // In Official, "/" routes an ADMIN straight back here, so no Home link is needed.
        ...(PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "beta"
          ? ([{ href: "/", label: "Home" }] as const)
          : []),
        // ADMIN + JUDGE: the same account also judges this tournament (live server role grant).
        ...(pageState.kind === "AUTHORIZED" && selectedTournament?.judge
          ? [{ href: judgePortalHref(selectedTournament.id), label: "Judge Portal" }]
          : []),
        { action: "SIGN_OUT", label: "Sign out" },
      ]}
    >

        {pageState.kind === "LOADING" ? (
          <section
            className="flex min-h-[65vh] items-center justify-center"
            role="status"
          >
            <div className="text-center">
              <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
              <p className="mt-4 text-sm font-medium">Loading Admin access...</p>
            </div>
          </section>
        ) : null}

        {pageState.kind === "ANONYMOUS" ? (
          <section className="flex min-h-[65vh] items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">Sign in to continue</h1>
              <p className="mt-4 leading-7 text-neutral-700">
                The Admin dashboard requires a current TrialTab Session and live
                tournament authorization.
              </p>
              <Link
                href="/login"
                className="mt-6 inline-flex rounded-md bg-black px-5 py-3 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
              >
                Sign in
              </Link>
            </div>
          </section>
        ) : null}

        {pageState.kind === "FORBIDDEN" ? (
          <section className="flex min-h-[65vh] items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">Admin access required</h1>
              <p className="mt-4 leading-7 text-neutral-700">
                Your account does not currently have ADMIN membership in an
                available tournament. No tournament operations were displayed.
              </p>
              <Link
                href="/"
                className="mt-6 inline-block text-sm font-semibold underline"
              >
                Return home
              </Link>
            </div>
          </section>
        ) : null}

        {pageState.kind === "EMPTY" ? (
          <section className="flex min-h-[65vh] items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">
                No tournaments available
              </h1>
              <p className="mt-4 leading-7 text-neutral-700">
                Your account is active, but it has no current tournament
                memberships. An invitation can add access without changing your
                global account.
              </p>
              <Link
                href="/activate"
                className="mt-6 inline-block text-sm font-semibold underline"
              >
                Use an invitation
              </Link>
            </div>
          </section>
        ) : null}

        {pageState.kind === "UNAVAILABLE" ? (
          <section className="flex min-h-[65vh] items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">
                Admin dashboard unavailable
              </h1>
              <p className="mt-4 leading-7 text-neutral-700">
                TrialTab could not verify the current Session and tournament
                access. No cached authority was used.
              </p>
              <button
                type="button"
                onClick={() => void refresh()}
                className="mt-6 rounded-md bg-black px-5 py-3 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
              >
                Try again
              </button>
            </div>
          </section>
        ) : null}

        {pageState.kind === "AUTHORIZED" && selectedTournament ? (
          <div className="py-8 sm:py-10">
            <section className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-end">
              <div>
                <p className="text-sm font-medium text-neutral-600">
                  Admin dashboard
                </p>
                <h1 className="mt-2 max-w-4xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
                  {selectedTournament.name}
                </h1>
              </div>

              {pageState.tournaments.length > 1 ? (
                <label className="block text-sm font-medium">
                  Tournament
                  <select
                    value={selectedTournament.id}
                    onChange={(event) => selectTournament(event.target.value)}
                    className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    {pageState.tournaments.map((tournament) => (
                      <option key={tournament.id} value={tournament.id}>
                        {tournament.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </section>

            <dl className="mt-7 grid gap-x-8 gap-y-4 border-y border-neutral-300 py-5 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-neutral-600">Format</dt>
                <dd className="mt-1 font-semibold">
                  {selectedTournament.format}
                </dd>
              </div>
              <div>
                <dt className="text-neutral-600">Rounds</dt>
                <dd className="mt-1 font-semibold">
                  {selectedTournament.rounds}
                </dd>
              </div>
              <div>
                <dt className="text-neutral-600">Ranking method</dt>
                <dd className="mt-1 font-semibold">
                  {rankingFormulaLabel(
                    selectedTournament.rankingFormulaVersion
                  )}
                </dd>
              </div>
            </dl>

            {/* Carried over from the retired Classic home: Official scoring requires the current
                formula (the server enforces it; this keeps the warning visible). */}
            {PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official" &&
            selectedTournament.rankingFormulaVersion !== "opponent_adjusted_v2" ? (
              <p
                role="alert"
                className="mt-6 border-l-4 border-red-700 pl-3 text-sm font-semibold text-red-800"
              >
                Current opponent-adjusted scoring is required. This tournament is blocked from
                Official Scoring.
              </p>
            ) : null}

            <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1.55fr)_minmax(17rem,0.75fr)] lg:gap-14">
              <section aria-labelledby="workflow-heading">
                <div className="max-w-2xl">
                  <h2
                    id="workflow-heading"
                    className="text-2xl font-semibold"
                  >
                    Tournament workflow
                  </h2>
                  <p className="mt-2 text-sm leading-6 text-neutral-600">
                    Move through the core tab-room sequence. Every destination
                    revalidates your ADMIN membership against current data.
                  </p>
                </div>

                <ol className="mt-5 divide-y divide-neutral-300 border-y border-neutral-300">
                  {workflowLinks.map((link, index) => (
                    <li
                      key={link.href}
                      className="grid grid-cols-[2rem_minmax(0,1fr)] gap-3"
                    >
                      <span
                        className="pt-5 text-sm font-semibold text-[#0727bd]"
                        aria-hidden="true"
                      >
                        {index + 1}
                      </span>
                      <DashboardLink
                        {...link}
                        tournament={selectedTournament}
                      />
                    </li>
                  ))}
                </ol>
              </section>

              <div className="space-y-9 lg:border-l lg:border-neutral-300 lg:pl-9">
                <section aria-labelledby="round-tools-heading">
                  <h2
                    id="round-tools-heading"
                    className="text-lg font-semibold"
                  >
                    Round operations
                  </h2>
                  <div className="mt-2 divide-y divide-neutral-200">
                    {roundTools.map((link) => (
                      <DashboardLink
                        key={link.href}
                        {...link}
                        tournament={selectedTournament}
                      />
                    ))}
                  </div>
                </section>

                <section aria-labelledby="results-tools-heading">
                  <h2
                    id="results-tools-heading"
                    className="text-lg font-semibold"
                  >
                    Results and awards
                  </h2>
                  <div className="mt-2 divide-y divide-neutral-200">
                    {resultsTools.map((link) => (
                      <DashboardLink
                        key={link.href}
                        {...link}
                        tournament={selectedTournament}
                      />
                    ))}
                  </div>
                </section>

                <section
                  className="border-t border-neutral-300 pt-6"
                  aria-labelledby="configuration-heading"
                >
                  <h2
                    id="configuration-heading"
                    className="text-lg font-semibold"
                  >
                    Tournament configuration
                  </h2>
                  <p className="mt-2 text-sm leading-6 text-neutral-600">
                    Review the active tournament and its saved ranking method.
                    Tournament creation remains a separate operator-controlled
                    action.
                  </p>
                  {/* Official's legacy setup page is retired (it redirects here). */}
                  {PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "beta" ? (
                  <Link
                    href="/setup"
                    onClick={() => rememberTournament(selectedTournament)}
                    className="mt-4 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
                  >
                    Review tournament setup
                  </Link>
                  ) : null}
                </section>
              </div>
            </div>
          </div>
        ) : null}

    </TournamentOperationsShell>
  );
}
