"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import TeamAccessPanel from "@/components/team-access-panel";
import TeamMemberImport from "@/components/team-member-import";
import TeamRosterPanel from "@/components/team-roster-panel";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import {
  createAdminTeam,
  loadAdminTeams,
  updateAdminTeamName,
  type AdminTeam,
  type AdminTeamMutationResult,
} from "@/lib/authorization/admin-teams-client";
import {
  loadTeamRoster,
  type RosterTeam,
} from "@/lib/authorization/admin-team-roster-client";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type TeamListState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; teams: readonly AdminTeam[] }>;
type Notice = Readonly<{ kind: "SUCCESS" | "ERROR"; text: string }>;
type RosterState =
  | Readonly<{ kind: "LOADING" | "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; teams: readonly RosterTeam[] }>;


function compareTeamNumbers(a: string, b: string) {
  const numericA = Number(a);
  const numericB = Number(b);
  if (Number.isFinite(numericA) && Number.isFinite(numericB)) {
    return numericA - numericB;
  }
  return a.localeCompare(b);
}

function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function mutationError(
  result: Exclude<AdminTeamMutationResult, { kind: "SUCCESS" }>
) {
  if (result.kind === "INVALID") {
    if (result.error === "CONCURRENT_MODIFICATION") {
      return "Teams changed while this was saving. Reload the page, then try again.";
    }
    return result.error === "INVALID_REQUEST"
      ? "Check the team number and name, then try again."
      : "That team could not be saved. Check for a duplicate team number.";
  }
  if (result.kind === "UNAVAILABLE") {
    return "TrialTab could not save this change. Try again.";
  }
  return "Your tournament access changed. Refresh the page to continue.";
}

function AccessState({ state }: Readonly<{ state: PageState }>) {
  const { homeLink } = useOperationsNavigation();
  if (state.kind === "LOADING") {
    return (
      <section
        className="flex min-h-[65vh] items-center justify-center"
        role="status"
      >
        <div className="text-center">
          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
          <p className="mt-4 text-sm font-medium">Loading Teams...</p>
        </div>
      </section>
    );
  }

  const anonymous = state.kind === "ANONYMOUS";
  const unavailable = state.kind === "UNAVAILABLE";
  return (
    <section className="flex min-h-[65vh] items-center py-16">
      <div className="max-w-xl border-l-4 border-black pl-6">
        <h1 className="text-3xl font-semibold">
          {anonymous
            ? "Sign in to continue"
            : unavailable
              ? "Teams unavailable"
              : "Admin access required"}
        </h1>
        <p className="mt-4 leading-7 text-neutral-700">
          {anonymous
            ? "Team management requires a current TrialTab Session."
            : unavailable
              ? "TrialTab could not verify the current Session and tournament access. No cached authority was used."
              : "Your account does not currently have ADMIN membership in an available tournament."}
        </p>
        <Link
          href={anonymous ? "/login" : homeLink.href}
          className="mt-6 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
        >
          {anonymous ? "Sign in" : homeLink.returnLabel}
        </Link>
      </div>
    </section>
  );
}

export default function TeamsPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [teamListState, setTeamListState] = useState<TeamListState>({
    kind: "IDLE",
  });
  const [teamNameDrafts, setTeamNameDrafts] = useState<Record<string, string>>(
    {}
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [teamNumber, setTeamNumber] = useState("");
  const [teamName, setTeamName] = useState("");
  const [creating, setCreating] = useState(false);
  const [savingTeamId, setSavingTeamId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const teamNumberInput = useRef<HTMLInputElement>(null);
  const teamRequestId = useRef(0);
  const [rosterState, setRosterState] = useState<RosterState>({ kind: "LOADING" });
  const [openRosterTeamId, setOpenRosterTeamId] = useState<string | null>(null);
  const [openAccessTeamId, setOpenAccessTeamId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const rosterRequestId = useRef(0);

  // Participant details (role, side, character, notes) for every team. ADMIN-only.
  const loadRoster = useCallback(async (tournamentId: string) => {
    const requestId = rosterRequestId.current + 1;
    rosterRequestId.current = requestId;
    const result = await loadTeamRoster(tournamentId);
    if (rosterRequestId.current !== requestId) return;
    if (result.kind === "SUCCESS") setRosterState({ kind: "READY", teams: result.teams });
    else if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") setPageState({ kind: result.kind });
    else setRosterState({ kind: "UNAVAILABLE" });
  }, []);

  const loadTeams = useCallback(async (tournamentId: string) => {
    const requestId = teamRequestId.current + 1;
    teamRequestId.current = requestId;
    const result = await loadAdminTeams(tournamentId);
    if (teamRequestId.current !== requestId) return;

    if (result.kind === "SUCCESS") {
      setTeamListState({ kind: "READY", teams: result.teams });
      setTeamNameDrafts(
        Object.fromEntries(
          result.teams.map((team) => [team.id, team.name ?? ""])
        )
      );
      return;
    }
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    if (result.kind === "FORBIDDEN") {
      setPageState({ kind: "FORBIDDEN" });
      return;
    }
    setTeamListState({ kind: "UNAVAILABLE" });
  }, []);

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      setPageState(result);
      if (result.kind !== "AUTHORIZED") return;

      const requestedId = new URLSearchParams(window.location.search).get("tournamentId");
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
      void loadTeams(selected.id);
      void loadRoster(selected.id);
    });
    return () => {
      active = false;
      teamRequestId.current += 1;
      rosterRequestId.current += 1;
    };
  }, [loadTeams, loadRoster]);

  useEffect(() => {
    if (createOpen) teamNumberInput.current?.focus();
  }, [createOpen]);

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
    setTeamListState({ kind: "LOADING" });
    setNotice(null);
    setSelectedTournamentId(tournament.id);
    void loadTeams(tournament.id);
    setRosterState({ kind: "LOADING" });
    setOpenRosterTeamId(null);
    setImportOpen(false);
    void loadRoster(tournament.id);
    rememberTournament(tournament);
    setCreateOpen(false);
    setTeamNumber("");
    setTeamName("");
  }

  function handleMutationFailure(
    result: Exclude<AdminTeamMutationResult, { kind: "SUCCESS" }>
  ) {
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
    } else if (result.kind === "FORBIDDEN") {
      setPageState({ kind: "FORBIDDEN" });
    } else {
      setNotice({ kind: "ERROR", text: mutationError(result) });
    }
  }

  async function createTeam(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTournament || creating) return;
    setCreating(true);
    setNotice(null);
    const result = await createAdminTeam({
      tournamentId: selectedTournament.id,
      teamNumber,
      name: teamName,
    });
    setCreating(false);
    if (result.kind !== "SUCCESS") {
      handleMutationFailure(result);
      return;
    }

    setTeamListState((current) => {
      if (current.kind !== "READY") return current;
      return {
        kind: "READY",
        teams: [...current.teams, result.team].sort((a, b) =>
          compareTeamNumbers(a.teamNumber, b.teamNumber)
        ),
      };
    });
    setTeamNameDrafts((current) => ({
      ...current,
      [result.team.id]: result.team.name ?? "",
    }));
    setTeamNumber("");
    setTeamName("");
    setCreateOpen(false);
    setNotice({
      kind: "SUCCESS",
      text: `Team ${result.team.teamNumber} created.`,
    });
  }

  // After a participant change, refresh both the team list (member names) and the roster.
  async function refreshParticipants(tournamentId: string, message: string) {
    await Promise.all([loadTeams(tournamentId), loadRoster(tournamentId)]);
    setNotice({ kind: "SUCCESS", text: message });
  }

  async function saveTeamName(team: AdminTeam) {
    if (savingTeamId) return;
    setSavingTeamId(team.id);
    setNotice(null);
    const result = await updateAdminTeamName({
      id: team.id,
      name: teamNameDrafts[team.id] ?? "",
    });
    setSavingTeamId(null);
    if (result.kind !== "SUCCESS") {
      handleMutationFailure(result);
      return;
    }

    setTeamListState((current) => {
      if (current.kind !== "READY") return current;
      return {
        kind: "READY",
        teams: current.teams.map((item) =>
          item.id === result.team.id ? result.team : item
        ),
      };
    });
    setTeamNameDrafts((current) => ({
      ...current,
      [result.team.id]: result.team.name ?? "",
    }));
    setNotice({
      kind: "SUCCESS",
      text: `Team ${result.team.teamNumber} updated.`,
    });
  }

  return (
    <TournamentOperationsShell navigation={navigation}>
      {pageState.kind !== "AUTHORIZED" || !selectedTournament ? (
        <AccessState state={pageState} />
      ) : (
        <div className="py-8 sm:py-10">
          <section className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div>
              <Link
                href={homeLink.href}
                className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
              >
                ← {homeLink.backLabel}
              </Link>
              <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
                Teams
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
                Manage team numbers, school names, and current roster context for
                {` ${selectedTournament.name}`}.
              </p>
            </div>
            <div className="flex flex-wrap gap-2 sm:justify-self-end">
              <button
                type="button"
                aria-expanded={importOpen}
                aria-controls="import-members-panel"
                onClick={() => {
                  setImportOpen((current) => !current);
                  setNotice(null);
                }}
                className="inline-flex min-h-11 items-center justify-center rounded-md border border-black bg-white px-5 py-2.5 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
              >
                {importOpen ? "Close import" : "Import participants"}
              </button>
              <button
                type="button"
                aria-expanded={createOpen}
                aria-controls="create-team-form"
                onClick={() => {
                  setCreateOpen((current) => !current);
                  setNotice(null);
                }}
                className="inline-flex min-h-11 items-center justify-center rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
              >
                {createOpen ? "Close form" : "Add team"}
              </button>
            </div>
          </section>

          <section className="mt-7 grid gap-x-8 gap-y-4 border-y border-neutral-300 py-5 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_8rem] sm:items-end">
            <div>
              <p className="text-neutral-600">Tournament</p>
              {pageState.tournaments.length > 1 ? (
                <label className="mt-1 block font-semibold">
                  <span className="sr-only">Selected tournament</span>
                  <select
                    value={selectedTournament.id}
                    onChange={(event) => selectTournament(event.target.value)}
                    className="w-full max-w-md rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm font-semibold focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    {pageState.tournaments.map((tournament) => (
                      <option key={tournament.id} value={tournament.id}>
                        {tournament.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="mt-1 font-semibold">{selectedTournament.name}</p>
              )}
            </div>
            <div>
              <p className="text-neutral-600">Format</p>
              <p className="mt-1 font-semibold">{selectedTournament.format}</p>
            </div>
            <div>
              <p className="text-neutral-600">Rounds</p>
              <p className="mt-1 font-semibold">{selectedTournament.rounds}</p>
            </div>
          </section>

          {createOpen ? (
            <section
              id="create-team-form"
              aria-labelledby="create-team-heading"
              className="border-b border-neutral-300 bg-neutral-50 px-4 py-6 sm:px-6"
            >
              <h2 id="create-team-heading" className="text-lg font-semibold">
                Add a team
              </h2>
              <p className="mt-1 text-sm text-neutral-600">
                Team number is required. School or team name is optional.
              </p>
              <form
                onSubmit={createTeam}
                className="mt-5 grid gap-4 sm:grid-cols-[minmax(9rem,0.6fr)_minmax(14rem,1.4fr)_auto] sm:items-end"
              >
                <label className="block text-sm font-medium">
                  Team number
                  <input
                    ref={teamNumberInput}
                    value={teamNumber}
                    onChange={(event) => setTeamNumber(event.target.value)}
                    required
                    autoComplete="off"
                    placeholder="101"
                    className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  />
                </label>
                <label className="block text-sm font-medium">
                  School or team name
                  <input
                    value={teamName}
                    onChange={(event) => setTeamName(event.target.value)}
                    autoComplete="off"
                    placeholder="Optional"
                    className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  />
                </label>
                <button
                  type="submit"
                  disabled={creating}
                  className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#061f92] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {creating ? "Adding..." : "Add team"}
                </button>
              </form>
            </section>
          ) : null}

          {importOpen ? (
            <TeamMemberImport
              tournamentId={selectedTournament.id}
              onClose={() => setImportOpen(false)}
              onAccessLost={(kind) => setPageState({ kind })}
              onImported={(summary) =>
                refreshParticipants(
                  selectedTournament.id,
                  `Participants imported: ${summary.created} created, ${summary.updated} updated.`
                )
              }
            />
          ) : null}

          <div
            aria-live="polite"
            className={notice ? "min-h-12 py-4" : "h-4"}
          >
            {notice ? (
              <p
                className={`text-sm font-medium ${
                  notice.kind === "SUCCESS"
                    ? "text-[#0727bd]"
                    : "text-red-700"
                }`}
              >
                {notice.text}
              </p>
            ) : null}
          </div>

          <section aria-labelledby="team-list-heading" className="mt-3">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h2 id="team-list-heading" className="text-2xl font-semibold">
                  Team list
                </h2>
                <p className="mt-2 text-sm text-neutral-600">
                  Names remain editable; team numbers are fixed after creation.
                </p>
              </div>
              {teamListState.kind === "READY" && teamListState.teams.length > 0 ? (
                <p className="shrink-0 text-sm text-neutral-600">
                  {teamListState.teams.length}{" "}
                  {teamListState.teams.length === 1 ? "team" : "teams"}
                </p>
              ) : null}
            </div>

            {teamListState.kind === "LOADING" || teamListState.kind === "IDLE" ? (
              <div
                className="mt-5 border-y border-neutral-300 py-12 text-center"
                role="status"
              >
                <p className="text-sm font-medium">Loading teams...</p>
              </div>
            ) : null}

            {teamListState.kind === "UNAVAILABLE" ? (
              <div className="mt-5 border-y border-neutral-300 py-12 text-center">
                <h3 className="font-semibold">Team list unavailable</h3>
                <p className="mt-2 text-sm text-neutral-600">
                  TrialTab could not load this tournament’s teams.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setTeamListState({ kind: "LOADING" });
                    setNotice(null);
                    void loadTeams(selectedTournament.id);
                  }}
                  className="mt-4 text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
                >
                  Try again
                </button>
              </div>
            ) : null}

            {teamListState.kind === "READY" && teamListState.teams.length === 0 ? (
              <div className="mt-5 border-y border-neutral-300 py-14 text-center">
                <h3 className="text-lg font-semibold">No teams yet</h3>
                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-neutral-600">
                  Add the first team for {selectedTournament.name} to begin
                  building the tournament field.
                </p>
                {!createOpen ? (
                  <button
                    type="button"
                    onClick={() => setCreateOpen(true)}
                    className="mt-5 rounded-md border border-black px-4 py-2.5 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                  >
                    Add the first team
                  </button>
                ) : null}
              </div>
            ) : null}

            {teamListState.kind === "READY" && teamListState.teams.length > 0 ? (
              <ul className="mt-5 divide-y divide-neutral-300 border-y border-neutral-300">
                {teamListState.teams.map((team) => {
                  const draft = teamNameDrafts[team.id] ?? "";
                  const unchanged = draft === (team.name ?? "");
                  return (
                    <li key={team.id} className="py-5 sm:py-6">
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveTeamName(team);
                        }}
                        className="grid gap-5 md:grid-cols-[8rem_minmax(0,1fr)_minmax(10rem,0.8fr)_auto] md:items-end"
                      >
                        <div>
                          <p className="text-xs text-neutral-600">Team number</p>
                          <p className="mt-1 text-xl font-semibold">
                            {team.teamNumber}
                          </p>
                        </div>
                        <label className="block text-sm font-medium">
                          School or team name
                          <input
                            value={draft}
                            onChange={(event) =>
                              setTeamNameDrafts((current) => ({
                                ...current,
                                [team.id]: event.target.value,
                              }))
                            }
                            placeholder="Optional display name"
                            className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                          />
                        </label>
                        <div>
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm font-medium">
                              Members{" "}
                              <span className="font-normal text-neutral-600">· {team.members.length}</span>
                            </p>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                aria-expanded={openAccessTeamId === team.id}
                                aria-controls={`team-access-${team.id}`}
                                onClick={() =>
                                  setOpenAccessTeamId((current) =>
                                    current === team.id ? null : team.id
                                  )
                                }
                                className="inline-flex min-h-11 items-center text-xs font-semibold text-neutral-700 underline decoration-transparent underline-offset-4 hover:text-black hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] md:min-h-0"
                              >
                                {openAccessTeamId === team.id ? "Hide access" : "Team Access"}
                              </button>
                              <button
                                type="button"
                                aria-expanded={openRosterTeamId === team.id}
                                aria-controls={`team-roster-${team.id}`}
                                aria-label={`${openRosterTeamId === team.id ? "Hide" : "Manage"} Team ${team.teamNumber} members`}
                                onClick={() =>
                                  setOpenRosterTeamId((current) => (current === team.id ? null : team.id))
                                }
                                className="inline-flex min-h-11 items-center text-xs font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] md:min-h-0"
                              >
                                {openRosterTeamId === team.id ? "Hide" : "Manage"}
                              </button>
                            </div>
                          </div>
                          {team.members.length > 0 ? (
                            <p className="mt-2 text-sm leading-6 text-neutral-600">
                              {team.members.map((member) => member.name).join(", ")}
                            </p>
                          ) : (
                            <p className="mt-2 text-sm text-neutral-500">
                              No members added
                            </p>
                          )}
                        </div>
                        <button
                          type="submit"
                          disabled={unchanged || savingTeamId !== null}
                          className="min-h-11 rounded-md border border-black px-4 py-2.5 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400 disabled:hover:bg-white"
                        >
                          {savingTeamId === team.id ? "Saving..." : "Save name"}
                        </button>
                      </form>
                      {openAccessTeamId === team.id ? (
                        <div id={`team-access-${team.id}`}>
                          <TeamAccessPanel
                            tournamentId={selectedTournament.id}
                            teamId={team.id}
                            teamNumber={team.teamNumber}
                            onAccessLost={(kind) => setPageState({ kind })}
                          />
                        </div>
                      ) : null}
                      {openRosterTeamId === team.id ? (
                        <div id={`team-roster-${team.id}`}>
                          {rosterState.kind === "READY" &&
                          rosterState.teams.some((item) => item.id === team.id) ? (
                            <TeamRosterPanel
                              team={rosterState.teams.find((item) => item.id === team.id)!}
                              onChanged={(message) => refreshParticipants(selectedTournament.id, message)}
                              onAccessLost={(kind) => setPageState({ kind })}
                            />
                          ) : rosterState.kind === "UNAVAILABLE" ? (
                            <p role="alert" className="mt-4 text-sm text-red-700">
                              Participant details could not be loaded.{" "}
                              <button
                                type="button"
                                onClick={() => {
                                  setRosterState({ kind: "LOADING" });
                                  void loadRoster(selectedTournament.id);
                                }}
                                className="font-semibold underline underline-offset-4"
                              >
                                Try again
                              </button>
                            </p>
                          ) : (
                            <p role="status" className="mt-4 text-sm text-neutral-600">
                              Loading participants...
                            </p>
                          )}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        </div>
      )}
    </TournamentOperationsShell>
  );
}
