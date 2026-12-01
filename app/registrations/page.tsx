"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import OperationNotice, {
  type OperationNoticeValue,
} from "@/components/operation-notice";
import FormSettingsCard from "@/components/registrations/form-settings-card";
import FreeAgentTeamsBoard from "@/components/registrations/free-agent-teams-board";
import SubmissionsTable from "@/components/registrations/submissions-table";
import {
  FullTeamsSection,
  RegistrationSummaryStrip,
  SyncToTeamsSection,
} from "@/components/registrations/teams-sync-sections";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import { downloadRegistrationExcel } from "@/lib/registration/registration-excel";
import {
  configureAdminRegistrationForm,
  deleteAdminRegistrationSubmission,
  loadAdminRegistrations,
  moveAdminFreeAgentGroup,
  resetAdminFreeAgentGroups,
  syncAdminRegistrationsToTeams,
  updateAdminRegistrationSubmission,
  type AdminRegistrationsData,
} from "@/lib/registration/registration-client";
import type { CodeBasedRegistrationRecord } from "@/lib/registration/team-formation";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type WorkspaceState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; data: AdminRegistrationsData }>;

function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function replaceTournamentPreference(tournamentId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("tournamentId", tournamentId);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function AccessState({ state }: Readonly<{ state: PageState }>) {
  const { homeLink } = useOperationsNavigation();
  if (state.kind === "LOADING") {
    return (
      <section className="flex min-h-[65vh] items-center justify-center" role="status">
        <div className="text-center">
          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
          <p className="mt-4 text-sm font-medium">Loading Registrations...</p>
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
              ? "Registrations unavailable"
              : "Admin access required"}
        </h1>
        <p className="mt-4 leading-7 text-neutral-700">
          {anonymous
            ? "Tournament registration management requires a current TrialTab Session."
            : unavailable
              ? "TrialTab could not verify the current Session and tournament access."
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

export default function AdminRegistrationsPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  const headerNavigation = navigation.filter((item) => "action" in item);

  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [workspaceState, setWorkspaceState] = useState<WorkspaceState>({
    kind: "IDLE",
  });
  const [notice, setNotice] = useState<OperationNoticeValue | null>(null);
  const [busy, setBusy] = useState(false);
  const [startingTeamNumber, setStartingTeamNumber] = useState("1");
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);

  const requestIdRef = useRef(0);

  const loadWorkspace = useCallback(async (tournamentId: string) => {
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    const result = await loadAdminRegistrations(tournamentId);
    if (requestIdRef.current !== reqId) return;
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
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
    setWorkspaceState({ kind: "UNAVAILABLE" });
  }, []);

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      setPageState(result);
      if (result.kind !== "AUTHORIZED") return;
      const selected = selectAuthorizedAdminTournament(
        result.tournaments,
        new URLSearchParams(window.location.search).get("tournamentId"),
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      setSelectedTournamentId(selected.id);
      rememberTournament(selected);
      setWorkspaceState({ kind: "LOADING" });
      void loadWorkspace(selected.id);
    });
    return () => {
      active = false;
      requestIdRef.current += 1;
    };
  }, [loadWorkspace]);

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
    setSelectedTournamentId(id);
    rememberTournament(tournament);
    replaceTournamentPreference(id);
    setNotice(null);
    setConfirmSyncOpen(false);
    setWorkspaceState({ kind: "LOADING" });
    void loadWorkspace(id);
  }

  async function handleSaveSettings(input: {
    slug: string;
    status: "OPEN" | "CLOSED";
    minTeamSize: number;
    maxTeamSize: number;
  }) {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await configureAdminRegistrationForm({
      tournamentId: selectedTournament.id,
      ...input,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: `Registration form saved (/register/${result.data.form?.slug}, ${result.data.form?.status}).`,
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not save registration settings.",
    });
  }

  async function handleSaveOverride(
    submissionId: string,
    override: number | null
  ) {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await updateAdminRegistrationSubmission({
      tournamentId: selectedTournament.id,
      submissionId,
      englishScoreOverride: override,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: "English score override saved and team grouping updated.",
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not update submission.",
    });
  }

  async function handleDeleteSubmission(record: CodeBasedRegistrationRecord) {
    if (!selectedTournament || busy) return;
    if (
      !window.confirm(
        `Remove registration for ${record.englishName} (${record.chineseName})?`
      )
    ) {
      return;
    }
    setBusy(true);
    setNotice(null);
    const result = await deleteAdminRegistrationSubmission({
      tournamentId: selectedTournament.id,
      submissionId: record.id,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: `Removed registration for ${record.englishName} (${record.chineseName}).`,
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not remove submission.",
    });
  }

  async function handleSyncToTeams() {
    if (!selectedTournament || busy) return;
    const startNum = Number(startingTeamNumber);
    if (!Number.isSafeInteger(startNum) || startNum < 1) {
      setNotice({
        kind: "ERROR",
        target: "page",
        text: "Starting Team Number must be a positive integer.",
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    const result = await syncAdminRegistrationsToTeams({
      tournamentId: selectedTournament.id,
      startingTeamNumber: startNum,
    });
    setBusy(false);
    setConfirmSyncOpen(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      const labels = result.createdTeams.map((t) => `Team ${t.teamNumber}`).join(", ");
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: `Synced ${result.syncedTeamCount} Teams (${labels}; ${result.syncedMemberCount} members) to Official Teams and locked the registration form.`,
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not sync registrations to Official Teams.",
    });
  }

  async function handleMoveFreeAgent(
    submissionId: string,
    targetGroupNumber: number
  ) {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await moveAdminFreeAgentGroup({
      tournamentId: selectedTournament.id,
      submissionId,
      targetGroupNumber,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not move Free Agent.",
    });
  }

  async function handleResetFreeAgentGroups() {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await resetAdminFreeAgentGroups(selectedTournament.id);
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: "Reset Free-Agent teams back to automatic English-level grouping.",
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not reset Free-Agent teams.",
    });
  }

  const data = workspaceState.kind === "READY" ? workspaceState.data : null;
  const startNumberPreview =
    Number.isSafeInteger(Number(startingTeamNumber)) &&
    Number(startingTeamNumber) >= 1
      ? Number(startingTeamNumber)
      : 1;

  const fullTeamLabelByGroupKey = useMemo(() => {
    const map = new Map<string, string>();
    if (!data) return map;
    data.plan.fullTeams.forEach((team, index) => {
      map.set(team.groupKey, `Team ${startNumberPreview + index} (Full Team)`);
    });
    return map;
  }, [data, startNumberPreview]);

  const syncBlockers = useMemo(() => {
    if (!data || !data.form) return ["Enable the registration form first."];
    if (data.form.status === "LOCKED") return [];
    const blockers: string[] = [];
    if (data.submissions.length === 0) {
      blockers.push("No submissions yet.");
    }
    data.plan.fullTeams.forEach((team, index) => {
      if (team.status !== "READY") {
        blockers.push(
          `Team ${startNumberPreview + index} (Full Team) has ${team.members.length} members (required: ${data.form!.minTeamSize}-${data.form!.maxTeamSize}).`
        );
      }
    });
    if (data.plan.unparsedFreeAgents.length > 0) {
      blockers.push(
        `${data.plan.unparsedFreeAgents.length} Free Agent(s) need an Admin English score override.`
      );
    }
    data.plan.freeAgentTeams.forEach((team, index) => {
      if (team.status !== "READY") {
        blockers.push(
          `Team ${startNumberPreview + data.plan.fullTeams.length + index} (Free Agent) has ${team.members.length} members (required: ${data.form!.minTeamSize}-${data.form!.maxTeamSize}).`
        );
      }
    });
    return blockers;
  }, [data, startNumberPreview]);

  const isLocked = Boolean(data?.form?.status === "LOCKED");
  const plannedTeamTotal = data
    ? data.plan.fullTeams.length + data.plan.freeAgentTeams.length
    : 0;

  return (
    <TournamentOperationsShell navigation={headerNavigation}>
      {pageState.kind !== "AUTHORIZED" ? (
        <AccessState state={pageState} />
      ) : selectedTournament ? (
        <div className="py-8 sm:py-10">
          <header className="flex flex-col gap-6 border-b border-neutral-300 pb-7 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <Link
                href={`${homeLink.href}?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
                className="inline-flex min-h-11 items-center text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
              >
                ← Back to Dashboard
              </Link>
              <p className="mt-2 text-sm font-medium text-neutral-600">
                Tournament setup
              </p>
              <h1 className="mt-2 text-4xl font-semibold tracking-tight sm:text-5xl">
                Registrations
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
                Collect Full Team and Free Agent sign-ups natively, review same-level Free-Agent team formation, and sync numbered Teams into{" "}
                <Link
                  href={`/teams?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
                  className="font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current"
                >
                  Teams
                </Link>
                .
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              {pageState.tournaments.length > 1 ? (
                <label className="block text-sm font-medium">
                  Tournament
                  <select
                    value={selectedTournament.id}
                    onChange={(event) => selectTournament(event.target.value)}
                    disabled={busy}
                    className="mt-2 min-h-11 w-full min-w-64 rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    {pageState.tournaments.map((tournament) => (
                      <option key={tournament.id} value={tournament.id}>
                        {tournament.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="text-sm">
                  <span className="text-neutral-500">Tournament</span>
                  <strong className="mt-1 block">{selectedTournament.name}</strong>
                </div>
              )}
              <button
                type="button"
                disabled={busy || !data || data.submissions.length === 0}
                onClick={() => {
                  if (data) downloadRegistrationExcel(data, startNumberPreview);
                }}
                className="min-h-11 shrink-0 rounded-md bg-[#0727bd] px-4 py-2 text-sm font-semibold text-white hover:bg-[#061f94] disabled:cursor-not-allowed disabled:bg-neutral-400"
              >
                Export Excel (.xlsx)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setWorkspaceState({ kind: "LOADING" });
                  void loadWorkspace(selectedTournament.id);
                }}
                className="min-h-11 shrink-0 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 disabled:opacity-50"
              >
                Refresh
              </button>
            </div>
          </header>

          {notice?.target === "page" ? (
            <div className="mt-6 max-w-3xl">
              <OperationNotice notice={notice} />
            </div>
          ) : null}

          {workspaceState.kind === "LOADING" || workspaceState.kind === "IDLE" ? (
            <p role="status" className="py-16 text-center text-sm font-medium">
              Loading registrations...
            </p>
          ) : workspaceState.kind === "UNAVAILABLE" || !data ? (
            <section className="py-14">
              <h2 className="text-2xl font-semibold">
                Registrations unavailable
              </h2>
              <p className="mt-3 text-sm text-neutral-600">
                TrialTab could not load registration data for this tournament.
              </p>
            </section>
          ) : (
            <>
              <FormSettingsCard
                key={`${data.tournament.id}:${data.form?.updatedAt ?? "none"}`}
                tournament={data.tournament}
                form={data.form}
                busy={busy}
                onSave={handleSaveSettings}
              />

              <RegistrationSummaryStrip data={data} />

              <FullTeamsSection
                fullTeams={data.plan.fullTeams}
                startNumberPreview={startNumberPreview}
              />

              <FreeAgentTeamsBoard
                key={data.tournament.id}
                plan={data.plan}
                startNumberPreview={startNumberPreview}
                isLocked={isLocked}
                busy={busy}
                onMoveFreeAgent={handleMoveFreeAgent}
                onResetFreeAgentGroups={handleResetFreeAgentGroups}
              />

              <SyncToTeamsSection
                tournamentId={selectedTournament.id}
                isLocked={isLocked}
                plannedTeamTotal={plannedTeamTotal}
                submissionCount={data.submissions.length}
                startNumberPreview={startNumberPreview}
                startingTeamNumber={startingTeamNumber}
                syncBlockers={syncBlockers}
                confirmSyncOpen={confirmSyncOpen}
                busy={busy}
                onStartingTeamNumberChange={setStartingTeamNumber}
                onConfirmSyncOpenChange={setConfirmSyncOpen}
                onSync={handleSyncToTeams}
              />

              <SubmissionsTable
                key={data.tournament.id}
                submissions={data.submissions}
                fullTeamLabelByGroupKey={fullTeamLabelByGroupKey}
                locked={isLocked}
                busy={busy}
                onSaveOverride={handleSaveOverride}
                onDelete={handleDeleteSubmission}
              />
            </>
          )}
        </div>
      ) : null}
    </TournamentOperationsShell>
  );
}
