"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import TrialTabBrand from "@/components/trialtab-brand";
import ApplicationModeSwitcher from "@/components/application-mode-switcher";
import { PUBLIC_TRIALTAB_APPLICATION_MODE } from "@/lib/application-mode";
import {
  addTournamentAdmin,
  createPlatformTournament,
  homepageTournamentDestinations,
  loadHomepage,
  loadTournamentAdmins,
  removeTournamentAdmin,
  updateTournamentStatus,
  type HomepageTournament,
  type HomepageLoadResult,
  type TournamentAdminEntry,
  type TournamentStatus,
} from "@/lib/identity/homepage-client";
import { logoutAuthenticatedUser } from "@/lib/identity/authentication-entry-client";

type PageState = HomepageLoadResult | Readonly<{ kind: "LOADING" }>;

const official = PUBLIC_TRIALTAB_APPLICATION_MODE.mode === "official";

const STATUS_GROUPS: readonly Readonly<{
  status: TournamentStatus;
  label: string;
  badgeClass: string;
}>[] = [
  {
    status: "IN_PROGRESS",
    label: "In Progress",
    badgeClass: "bg-emerald-100 text-emerald-900",
  },
  {
    status: "UPCOMING",
    label: "Upcoming",
    badgeClass: "bg-blue-100 text-[#0727bd]",
  },
  {
    status: "PAST",
    label: "Past",
    badgeClass: "bg-neutral-200 text-neutral-800",
  },
];

function formatRankingFormula(value: HomepageTournament["rankingFormulaVersion"]) {
  return value === "legacy_v1" ? "Legacy" : "Opponent-adjusted";
}

function formatTournamentDate(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(parsed);
}

function ModernHome() {
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [signingOut, setSigningOut] = useState(false);
  const [accountMessage, setAccountMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  // Platform-owner tournament creation form state
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newFormat, setNewFormat] = useState<"4v4" | "6v6">("4v4");
  const [newRounds, setNewRounds] = useState("4");
  const [newStatus, setNewStatus] = useState<TournamentStatus>("UPCOMING");
  const [creating, setCreating] = useState(false);
  const [updatingTournamentId, setUpdatingTournamentId] = useState("");

  // Platform-owner per-tournament Admins panel
  const [adminsPanelTournamentId, setAdminsPanelTournamentId] = useState<string | null>(null);
  const [adminsList, setAdminsList] = useState<readonly TournamentAdminEntry[]>([]);
  const [adminsLoading, setAdminsLoading] = useState(false);
  const [adminsBusy, setAdminsBusy] = useState(false);
  const [newAdminEmail, setNewAdminEmail] = useState("");
  const [adminsError, setAdminsError] = useState("");

  const refresh = useCallback(async () => {
    setPageState({ kind: "LOADING" });
    setPageState(await loadHomepage());
  }, []);

  useEffect(() => {
    let active = true;
    void loadHomepage().then((result) => {
      if (!active) return;
      setPageState(result);
    });
    return () => {
      active = false;
    };
  }, []);

  async function signOut() {
    setSigningOut(true);
    setAccountMessage("");
    setErrorMessage("");
    const result = await logoutAuthenticatedUser();
    setSigningOut(false);
    if (result.kind === "UNAVAILABLE") {
      setAccountMessage(
        "TrialTab could not sign you out. Check your connection and try again."
      );
      return;
    }
    window.localStorage.removeItem("activeTournamentId");
    window.localStorage.removeItem("activeTournamentName");
    setPageState({ kind: "ANONYMOUS" });
  }

  async function handleCreateTournament(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    setErrorMessage("");
    setAccountMessage("");
    const roundsNumber = Number(newRounds);
    if (!newName.trim() || !Number.isSafeInteger(roundsNumber) || roundsNumber < 1 || roundsNumber > 20) {
      setErrorMessage("Enter a tournament name and a valid round count (1–20).");
      return;
    }
    setCreating(true);
    const result = await createPlatformTournament({
      name: newName.trim(),
      format: newFormat,
      rounds: roundsNumber,
      status: newStatus,
    });
    setCreating(false);
    if (result.kind === "SUCCESS") {
      setNewName("");
      setNewRounds("4");
      setNewStatus("UPCOMING");
      setCreateOpen(false);
      setAccountMessage("Tournament created.");
      await refresh();
      return;
    }
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    if (result.kind === "FORBIDDEN") {
      setErrorMessage("Your account is not authorized to create new tournaments.");
      return;
    }
    setErrorMessage("Could not create tournament. Check the fields and try again.");
  }

  async function handleStatusChange(
    tournamentId: string,
    status: TournamentStatus
  ) {
    if (updatingTournamentId) return;
    setUpdatingTournamentId(tournamentId);
    setErrorMessage("");
    setAccountMessage("");
    const result = await updateTournamentStatus({ tournamentId, status });
    setUpdatingTournamentId("");
    if (result.kind === "SUCCESS") {
      setPageState(await loadHomepage());
      return;
    }
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    setErrorMessage("Could not update tournament status.");
  }

  async function toggleAdminsPanel(tournamentId: string) {
    if (adminsPanelTournamentId === tournamentId) {
      setAdminsPanelTournamentId(null);
      setAdminsError("");
      setNewAdminEmail("");
      return;
    }
    setAdminsPanelTournamentId(tournamentId);
    setAdminsError("");
    setNewAdminEmail("");
    setAdminsList([]);
    setAdminsLoading(true);
    const result = await loadTournamentAdmins(tournamentId);
    setAdminsLoading(false);
    if (result.kind === "SUCCESS") {
      setAdminsList(result.admins);
    } else if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
    } else {
      setAdminsError("Could not load Admins for this tournament.");
    }
  }

  async function handleAddAdmin(
    event: FormEvent<HTMLFormElement>,
    tournamentId: string
  ) {
    event.preventDefault();
    if (adminsBusy || !newAdminEmail.trim()) return;
    setAdminsBusy(true);
    setAdminsError("");
    const result = await addTournamentAdmin({
      tournamentId,
      email: newAdminEmail.trim(),
    });
    setAdminsBusy(false);
    if (result.kind === "SUCCESS") {
      setAdminsList(result.admins);
      setNewAdminEmail("");
      return;
    }
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    setAdminsError(
      result.kind === "INVALID" && result.detail
        ? result.detail
        : "Could not add Admin."
    );
  }

  async function handleRemoveAdmin(tournamentId: string, userId: string) {
    if (adminsBusy) return;
    setAdminsBusy(true);
    setAdminsError("");
    const result = await removeTournamentAdmin({ tournamentId, userId });
    setAdminsBusy(false);
    if (result.kind === "SUCCESS") {
      setAdminsList(result.admins);
      return;
    }
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    setAdminsError(
      result.kind === "INVALID" && result.detail
        ? result.detail
        : "Could not remove Admin."
    );
  }

  return (
    <main className="min-h-screen bg-white px-5 py-6 text-black sm:px-8 lg:px-12">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-6xl flex-col">
        <header className="flex items-center justify-between border-b-2 border-black py-4">
          <TrialTabBrand />
          <nav aria-label="Account" className="flex items-center gap-5 text-sm font-semibold">
            {pageState.kind === "ANONYMOUS" ? (
              <Link href="/activate" className="hover:underline">
                Use invitation
              </Link>
            ) : null}
            {pageState.kind === "AUTHENTICATED" ? (
              <button
                type="button"
                onClick={() => void signOut()}
                disabled={signingOut}
                className="hover:underline disabled:cursor-not-allowed disabled:text-neutral-500"
              >
                {signingOut ? "Signing out..." : "Sign out"}
              </button>
            ) : (
              <Link href="/login" className="hover:underline">
                Sign in
              </Link>
            )}
          </nav>
        </header>
        {/* Beta labels itself as a separate environment; Official has nothing to show here. */}
        {official ? null : (
          <div className="flex justify-end border-b border-neutral-200 py-3">
            <ApplicationModeSwitcher />
          </div>
        )}

        {pageState.kind === "LOADING" ? (
          <section className="flex flex-1 items-center justify-center py-16" role="status">
            <div className="text-center">
              <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
              <p className="mt-4 text-sm font-medium">Checking your session...</p>
            </div>
          </section>
        ) : null}

        {pageState.kind === "ANONYMOUS" ? (
          <section className="grid flex-1 items-center gap-10 py-12 lg:grid-cols-[minmax(0,1fr)_minmax(300px,420px)] lg:gap-16 lg:py-20">
            <div className="max-w-3xl">
              <div className="flex items-center gap-5 sm:gap-7">
                <Image
                  src="/branding/trialtab-icon-dark-512.png"
                  alt=""
                  aria-hidden="true"
                  width={512}
                  height={512}
                  priority
                  draggable={false}
                  onDragStart={(event) => event.preventDefault()}
                  onContextMenu={(event) => event.preventDefault()}
                  className="h-24 w-24 shrink-0 select-none rounded-[1.35rem] sm:h-28 sm:w-28 sm:rounded-[1.6rem] [-webkit-user-drag:none]"
                />
                <div className="min-w-0">
                  <h1 className="text-4xl font-bold leading-none sm:text-5xl lg:text-6xl">
                    <span className="text-black">Trial</span>
                    <span className="text-[#0727bd]">Tab</span>
                  </h1>
                  <p className="mt-3 max-w-md text-sm leading-6 text-neutral-700 sm:text-base">
                    Mock Trial Tournament Management &amp; Tabulation
                  </p>
                </div>
              </div>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link
                  href="/login"
                  className="rounded-md bg-black px-5 py-3 text-center text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  Sign in with email
                </Link>
                <Link
                  href="/activate"
                  className="rounded-md border border-black px-5 py-3 text-center text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  Activate an invitation
                </Link>
              </div>
            </div>

            <div className="border-y border-neutral-300 py-7">
              <dl className="space-y-5 text-sm">
                <div>
                  <dt className="font-semibold">Judges</dt>
                  <dd className="mt-1 leading-6 text-neutral-700">
                    View assigned Pairings and submit audited Ballots.
                  </dd>
                </div>
                <div>
                  <dt className="font-semibold">Tournament staff</dt>
                  <dd className="mt-1 leading-6 text-neutral-700">
                    Run tabulation workflows with server-verified access.
                  </dd>
                </div>
              </dl>
            </div>
          </section>
        ) : null}

        {pageState.kind === "AUTHENTICATED" ? (
          <section className="flex-1 py-10 sm:py-14">
            {accountMessage ? (
              <p
                role="status"
                aria-live="polite"
                className="mb-6 border-l-4 border-emerald-700 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-950"
              >
                {accountMessage}
              </p>
            ) : null}
            {errorMessage ? (
              <p
                role="alert"
                className="mb-6 border-l-4 border-red-700 bg-red-50 px-4 py-3 text-sm font-medium text-red-900"
              >
                {errorMessage}
              </p>
            ) : null}

            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-neutral-300 pb-7">
              <div>
                <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
                  Your tournaments
                </h1>
                <p className="mt-3 max-w-2xl text-base leading-7 text-neutral-700">
                  Select a tournament to open its Admin dashboard or Judge Portal.
                </p>
              </div>
              {pageState.canCreateTournament ? (
                <button
                  type="button"
                  onClick={() => {
                    setCreateOpen((open) => !open);
                    setErrorMessage("");
                  }}
                  className="min-h-11 shrink-0 rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                >
                  {createOpen ? "Close form" : "+ New tournament"}
                </button>
              ) : null}
            </div>

            {pageState.canCreateTournament && createOpen ? (
              <form
                onSubmit={(event) => void handleCreateTournament(event)}
                className="mt-6 rounded-md border border-black bg-neutral-50 p-5"
              >
                <h2 className="text-lg font-semibold">Create new tournament</h2>
                <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(14rem,1.5fr)_8rem_7rem_10rem_auto] lg:items-end">
                  <label className="block text-sm font-medium">
                    Tournament name *
                    <input
                      type="text"
                      required
                      maxLength={120}
                      disabled={creating}
                      value={newName}
                      onChange={(event) => setNewName(event.target.value)}
                      placeholder="e.g. NUMT 2027 Spring"
                      className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Format
                    <select
                      disabled={creating}
                      value={newFormat}
                      onChange={(event) =>
                        setNewFormat(event.target.value as "4v4" | "6v6")
                      }
                      className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm"
                    >
                      <option value="4v4">4v4</option>
                      <option value="6v6">6v6</option>
                    </select>
                  </label>
                  <label className="block text-sm font-medium">
                    Rounds
                    <input
                      type="number"
                      min={1}
                      max={20}
                      required
                      disabled={creating}
                      value={newRounds}
                      onChange={(event) => setNewRounds(event.target.value)}
                      className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Status
                    <select
                      disabled={creating}
                      value={newStatus}
                      onChange={(event) =>
                        setNewStatus(event.target.value as TournamentStatus)
                      }
                      className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm"
                    >
                      <option value="UPCOMING">Upcoming</option>
                      <option value="IN_PROGRESS">In Progress</option>
                      <option value="PAST">Past</option>
                    </select>
                  </label>
                  <button
                    type="submit"
                    disabled={creating}
                    className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#061f94] disabled:cursor-not-allowed disabled:bg-neutral-400"
                  >
                    {creating ? "Creating..." : "Create"}
                  </button>
                </div>
              </form>
            ) : null}

            {pageState.tournaments.length === 0 ? (
              <div className="mt-10 max-w-2xl border-l-4 border-black py-2 pl-5">
                <h2 className="text-xl font-semibold">No tournament access yet</h2>
                <p className="mt-2 text-sm leading-6 text-neutral-700">
                  Your account is active, but it has no current tournament
                  memberships. Use an invitation to join a tournament.
                </p>
                <Link href="/activate" className="mt-4 inline-block text-sm font-semibold underline">
                  Activate an invitation
                </Link>
              </div>
            ) : (
              <div className="mt-8 space-y-10">
                {STATUS_GROUPS.map((group) => {
                  const groupItems = pageState.tournaments.filter(
                    (tournament) =>
                      (tournament.status ?? "IN_PROGRESS") === group.status
                  );
                  if (groupItems.length === 0) return null;
                  return (
                    <section key={group.status} aria-label={group.label}>
                      <div className="flex items-center gap-2.5 border-b border-black pb-2">
                        <h2 className="text-sm font-semibold uppercase tracking-wide text-black">
                          {group.label}
                        </h2>
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${group.badgeClass}`}
                        >
                          {groupItems.length}
                        </span>
                      </div>
                      <ul className="divide-y divide-neutral-300 border-b border-neutral-300">
                        {groupItems.map((tournament) => {
                          const destinations =
                            homepageTournamentDestinations(tournament);
                          const isAdmin = tournament.roles.includes("ADMIN");
                          const dateLabel = formatTournamentDate(
                            tournament.createdAt ?? null
                          );
                              return (
                            <li key={tournament.id} className="px-2 py-5">
                              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                                <div className="min-w-0">
                                  <h3 className="text-lg font-semibold text-black">
                                    {tournament.name}
                                  </h3>
                                  <p className="mt-1 text-sm leading-6 text-neutral-600">
                                    {tournament.format} · {tournament.rounds}{" "}
                                    {tournament.rounds === 1 ? "round" : "rounds"}
                                    {dateLabel ? ` · Created ${dateLabel}` : ""}
                                    {tournament.rankingFormulaVersion === "legacy_v1"
                                      ? ` · Ranking: ${formatRankingFormula(tournament.rankingFormulaVersion)}`
                                      : ""}
                                  </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-2.5">
                                  {pageState.canCreateTournament ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void toggleAdminsPanel(tournament.id)
                                      }
                                      className={`min-h-10 rounded-md border px-3 py-1.5 text-xs font-semibold ${
                                        adminsPanelTournamentId === tournament.id
                                          ? "border-black bg-black text-white"
                                          : "border-neutral-400 bg-white text-black hover:bg-neutral-100"
                                      }`}
                                    >
                                      Admins
                                    </button>
                                  ) : null}

                                  {isAdmin ? (
                                    <label className="inline-flex items-center text-xs font-medium text-neutral-600">
                                      <span className="sr-only">
                                        Status for {tournament.name}
                                      </span>
                                      <select
                                        value={tournament.status ?? "IN_PROGRESS"}
                                        disabled={
                                          updatingTournamentId === tournament.id
                                        }
                                        onChange={(event) =>
                                          void handleStatusChange(
                                            tournament.id,
                                            event.target.value as TournamentStatus
                                          )
                                        }
                                        className="min-h-10 rounded-md border border-neutral-400 bg-white px-2.5 py-1.5 text-xs font-semibold text-black focus:border-[#0727bd] focus:outline-none"
                                      >
                                        <option value="UPCOMING">Upcoming</option>
                                        <option value="IN_PROGRESS">
                                          In Progress
                                        </option>
                                        <option value="PAST">Past</option>
                                      </select>
                                    </label>
                                  ) : null}

                                  {destinations.length === 0 ? (
                                    <span className="shrink-0 text-sm font-medium text-neutral-500">
                                      Participant membership
                                    </span>
                                  ) : (
                                    destinations.map((item) => (
                                      <Link
                                        key={item.href}
                                        href={item.href}
                                        className="inline-flex min-h-10 items-center rounded-md border border-[#0727bd] px-3.5 py-2 text-sm font-semibold text-[#0727bd] hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                                      >
                                        {item.label} →
                                      </Link>
                                    ))
                                  )}
                                </div>
                              </div>

                              {pageState.canCreateTournament &&
                              adminsPanelTournamentId === tournament.id ? (
                                <div className="mt-4 rounded-md border border-neutral-300 bg-neutral-50 p-4">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-sm font-semibold text-black">
                                      Tournament Admins ({adminsList.length})
                                    </h4>
                                    <p className="text-xs text-neutral-600">
                                      Added Admins sign in at /login with their email to manage this tournament (cannot create new tournaments).
                                    </p>
                                  </div>

                                  {adminsError ? (
                                    <p
                                      role="alert"
                                      className="mt-3 text-xs font-medium text-red-800"
                                    >
                                      {adminsError}
                                    </p>
                                  ) : null}

                                  {adminsLoading ? (
                                    <p className="mt-3 text-xs text-neutral-600">
                                      Loading Admins...
                                    </p>
                                  ) : (
                                    <ul className="mt-3 divide-y divide-neutral-200 border-y border-neutral-200 text-sm">
                                      {adminsList.map((admin) => (
                                        <li
                                          key={admin.userId}
                                          className="flex flex-wrap items-center justify-between gap-2 py-2"
                                        >
                                          <span className="break-all font-medium text-black">
                                            {admin.displayEmail}
                                            {admin.isSelf ? (
                                              <span className="ml-2 rounded bg-neutral-200 px-1.5 py-0.5 text-[11px] font-semibold text-neutral-700">
                                                You
                                              </span>
                                            ) : null}
                                          </span>
                                          {!admin.isSelf ? (
                                            <button
                                              type="button"
                                              disabled={adminsBusy}
                                              onClick={() =>
                                                void handleRemoveAdmin(
                                                  tournament.id,
                                                  admin.userId
                                                )
                                              }
                                              className="text-xs font-semibold text-red-800 underline hover:text-red-950 disabled:opacity-50"
                                            >
                                              Remove
                                            </button>
                                          ) : null}
                                        </li>
                                      ))}
                                    </ul>
                                  )}

                                  <form
                                    onSubmit={(event) =>
                                      void handleAddAdmin(event, tournament.id)
                                    }
                                    className="mt-3 flex flex-wrap items-end gap-2"
                                  >
                                    <label className="min-w-[14rem] flex-1 text-xs font-medium text-neutral-700">
                                      Add Admin by email
                                      <input
                                        type="email"
                                        required
                                        disabled={adminsBusy}
                                        value={newAdminEmail}
                                        onChange={(event) =>
                                          setNewAdminEmail(event.target.value)
                                        }
                                        placeholder="teacher@example.com"
                                        className="mt-1 min-h-10 w-full rounded-md border border-neutral-400 bg-white px-3 py-1.5 text-sm text-black focus:border-[#0727bd] focus:outline-none"
                                      />
                                    </label>
                                    <button
                                      type="submit"
                                      disabled={adminsBusy}
                                      className="min-h-10 rounded-md bg-black px-4 py-1.5 text-xs font-semibold text-white hover:bg-neutral-800 disabled:opacity-50"
                                    >
                                      {adminsBusy ? "Saving..." : "Add Admin"}
                                    </button>
                                  </form>
                                </div>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}

        {pageState.kind === "FORBIDDEN" ? (
          <section className="flex flex-1 items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">Tournament list denied</h1>
              <p className="mt-4 leading-7 text-neutral-700">
                Your session is active, but TrialTab could not authorize this
                tournament request. No tournament information was displayed.
              </p>
              <div className="mt-6 flex gap-4 text-sm font-semibold">
                <Link href="/login" className="underline">Review account</Link>
                <button type="button" onClick={() => void refresh()} className="underline">
                  Try again
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {pageState.kind === "UNAVAILABLE" ? (
          <section className="flex flex-1 items-center py-16">
            <div className="max-w-xl border-l-4 border-black pl-6">
              <h1 className="text-3xl font-semibold">TrialTab could not load</h1>
              <p className="mt-4 leading-7 text-neutral-700">
                Your tournament list was not replaced with an empty result. Check
                your connection and try again.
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

        <footer className="border-t border-neutral-300 py-5 text-xs text-neutral-600">
          TrialTab · Secure tournament operations
        </footer>
      </div>
    </main>
  );
}

// Modern TrialTab is the only interface in both modes. The retired Classic home
// (components/official-scoring-home.tsx) is no longer routed.
export default function Home() {
  return <ModernHome />;
}
