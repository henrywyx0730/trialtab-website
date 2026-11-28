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
import {
  loadAdminDashboardStatus,
  type DashboardStatus,
  type DashboardStatusKey,
  type DashboardStatusLine,
} from "@/lib/authorization/admin-dashboard-status";
import { recentAdminDashboardResult } from "@/lib/identity/recent-access-results";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;

// One column in tournament order. Paper Ballot entry, the Official Roster, and the Courtroom
// Schedule stay reachable by URL (and from Ballot Review's Edit), but are not dashboard entries.
const dashboardGroups = [
  {
    label: "Setup",
    links: [
      {
        href: "/registrations",
        title: "Registrations",
        description: "Public sign-up form and auto team formation",
        includeTournament: true,
      },
      {
        href: "/teams",
        title: "Teams",
        description: "Team numbers, schools, and members",
        status: "teams",
      },
      {
        href: "/judges",
        title: "Judges",
        description: "Invitations and access",
        status: "judges",
        includeTournament: true,
      },
    ],
  },
  {
    label: "Rounds",
    links: [
      {
        href: "/pairings",
        title: "Pairings",
        description: "Matchups, rooms, and Judges",
        status: "pairings",
      },
      {
        href: "/ballot-review",
        title: "Ballot review",
        description: "Check and correct Ballots",
        status: "ballotReview",
      },
    ],
  },
  {
    label: "Results",
    links: [
      {
        href: "/standings",
        title: "Standings",
        description: "Team rankings and exports",
        status: "standings",
      },
      {
        href: "/awards",
        title: "Individual awards",
        description: "Outstanding attorneys and witnesses",
      },
      {
        href: "/championship",
        title: "Championship",
        description: "Final round, separate from standings",
        status: "championship",
      },
    ],
  },
] as const;

// Reconciliation compares against Official Scoring and exists only in Beta.
const betaTools =
  PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "beta"
    ? ([
        {
          href: "/reconciliation",
          title: "Scoring reconciliation",
          description: "Compare an Official snapshot with Beta",
        },
      ] as const)
    : [];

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

const dashboardRowClass =
  "group grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-[#0727bd] focus-visible:ring-offset-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]";

function DashboardRow({
  title,
  description,
  status,
}: Readonly<{
  title: string;
  description: string;
  status?: DashboardStatusLine;
}>) {
  return (
    <>
      <span className="col-start-1 row-start-1 min-w-0">
        <span className="block font-semibold text-black group-hover:text-[#0727bd]">{title}</span>
        <span className="mt-0.5 block text-sm text-neutral-600">{description}</span>
      </span>
      {status ? (
        <span className="col-start-1 row-start-2 text-sm text-neutral-700 sm:col-start-2 sm:row-start-1 sm:pt-0.5 sm:text-right">
          {status.map((part, index) => (
            <span key={part.text}>
              {index > 0 ? " · " : null}
              <span className={part.attention ? "font-semibold text-amber-800" : undefined}>
                {part.text}
              </span>
            </span>
          ))}
        </span>
      ) : null}
      <span
        aria-hidden="true"
        className="col-start-2 row-start-1 text-lg leading-6 text-neutral-400 transition group-hover:translate-x-1 group-hover:text-[#0727bd] motion-reduce:transform-none sm:col-start-3"
      >
        →
      </span>
    </>
  );
}

function DashboardLink({
  href,
  title,
  description,
  status,
  tournament,
  includeTournament,
}: Readonly<{
  href: string;
  title: string;
  description: string;
  status?: DashboardStatusLine;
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
      className={dashboardRowClass}
    >
      <DashboardRow title={title} description={description} status={status} />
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

  // Progress lines are read-only extras: they load after the dashboard is authorized, ignore a
  // late answer for a tournament that is no longer selected, and simply stay hidden on failure.
  const [status, setStatus] = useState<
    Readonly<{ tournamentId: string; lines: DashboardStatus }> | null
  >(null);
  const statusTournamentId = selectedTournament?.id ?? "";
  const statusTournamentRounds = selectedTournament?.rounds ?? 0;
  useEffect(() => {
    if (!statusTournamentId) return;
    let current = true;
    void loadAdminDashboardStatus({
      id: statusTournamentId,
      rounds: statusTournamentRounds,
    }).then((lines) => {
      if (current) setStatus({ tournamentId: statusTournamentId, lines });
    });
    return () => {
      current = false;
    };
  }, [statusTournamentId, statusTournamentRounds]);
  const statusLines =
    status && status.tournamentId === statusTournamentId ? status.lines : {};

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
          <div className="mx-auto max-w-4xl py-8 sm:py-10">
            <h1 className="text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
              {selectedTournament.name}
            </h1>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <p className="text-sm text-neutral-600 sm:text-base">
                {selectedTournament.format} · {selectedTournament.rounds}{" "}
                {selectedTournament.rounds === 1 ? "round" : "rounds"}
                {selectedTournament.rankingFormulaVersion === "legacy_v1"
                  ? ` · ${rankingFormulaLabel(selectedTournament.rankingFormulaVersion)}`
                  : ""}
              </p>
              {pageState.tournaments.length > 1 ? (
                <label className="block text-sm">
                  <span className="sr-only">Tournament</span>
                  <select
                    value={selectedTournament.id}
                    onChange={(event) => selectTournament(event.target.value)}
                    className="w-full min-w-56 rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    {pageState.tournaments.map((tournament) => (
                      <option key={tournament.id} value={tournament.id}>
                        {tournament.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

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

            <nav aria-labelledby="workflow-heading" className="mt-8">
              <h2 id="workflow-heading" className="sr-only">
                Tournament workflow
              </h2>
              {dashboardGroups.map((group) => (
                <section key={group.label} aria-label={group.label}>
                  <p className="pb-1 pt-5 text-xs text-neutral-500">{group.label}</p>
                  <ul className="divide-y divide-neutral-200 border-y border-t-neutral-400 border-b-neutral-200">
                    {group.links.map((link) => (
                      <li key={link.href}>
                        <DashboardLink
                          {...link}
                          status={
                            "status" in link
                              ? statusLines[link.status as DashboardStatusKey]
                              : undefined
                          }
                          tournament={selectedTournament}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}

              {/* Beta-only tools. Official's legacy setup page is retired (it redirects here). */}
              {PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "beta" ? (
                <section aria-label="Beta tools">
                  <p className="pb-1 pt-5 text-xs text-neutral-500">Beta tools</p>
                  <ul className="divide-y divide-neutral-200 border-y border-t-neutral-400 border-b-neutral-200">
                    {betaTools.map((link) => (
                      <li key={link.href}>
                        <DashboardLink {...link} tournament={selectedTournament} />
                      </li>
                    ))}
                    <li>
                      <Link
                        href="/setup"
                        onClick={() => rememberTournament(selectedTournament)}
                        className={dashboardRowClass}
                      >
                        <DashboardRow
                          title="Review tournament setup"
                          description="Create a tournament and see its saved formula"
                        />
                      </Link>
                    </li>
                  </ul>
                </section>
              ) : null}
            </nav>
          </div>
        ) : null}

    </TournamentOperationsShell>
  );
}
