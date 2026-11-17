"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import JudgeInvitationDialog, {
  type JudgeInvitationTarget,
  type JudgeInvitationValues,
} from "@/components/judge-invitation-dialog";
import JudgeRoster, { judgeRowId } from "@/components/judge-roster";
import OperationNotice, {
  type OperationNoticeValue,
} from "@/components/operation-notice";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import {
  deleteAdminJudge,
  inviteAdminJudge,
  loadAdminJudges,
  resendAdminJudgeInvitation,
  restoreAdminJudgeAccess,
  revokeAdminJudgeAccess,
  revokeAdminJudgeInvitation,
  sendAdminJudgeInvitation,
  type AdminJudge,
  type AdminJudgeMutationResult,
} from "@/lib/authorization/admin-judges-client";
import {
  filterJudgeRoster,
  judgeAccessMutationMessage,
  judgeDeletionEmail,
  judgeRosterSummary,
  type JudgeAccessOperation,
  type JudgeRosterFilter,
} from "@/lib/authorization/admin-judges-presentation";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type DirectoryState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; judges: readonly AdminJudge[] }>;
type Confirmation = Readonly<{
  kind: "REVOKE_ACCESS" | "RESTORE_ACCESS" | "REVOKE_INVITATION" | "DELETE_JUDGE";
  judge: AdminJudge;
}>;
type InvitationState = Readonly<{
  open: boolean;
  sessionKey: number;
  target: JudgeInvitationTarget;
  judgeId: string | null;
  submitting: boolean;
  error: string | null;
}>;

// Mode-aware like Teams and Pairings: Official returns to the July workflow,
// Beta to the admin dashboard.
const emptyJudges: readonly AdminJudge[] = [];
const closedInvitation: InvitationState = {
  open: false,
  sessionKey: 0,
  target: { kind: "NEW" },
  judgeId: null,
  submitting: false,
  error: null,
};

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
          <p className="mt-4 text-sm font-medium">Loading Judges...</p>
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
              ? "Judges unavailable"
              : "Admin access required"}
        </h1>
        <p className="mt-4 leading-7 text-neutral-700">
          {anonymous
            ? "Judge management requires a current TrialTab Session."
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

export default function JudgesPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  // The page's own "← Back to Dashboard" replaces the header Dashboard link; Sign out stays.
  const headerNavigation = navigation.filter((item) => "action" in item);
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [directoryState, setDirectoryState] = useState<DirectoryState>({
    kind: "IDLE",
  });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [invitation, setInvitation] = useState<InvitationState>(closedInvitation);
  const [busyJudgeId, setBusyJudgeId] = useState("");
  const [notice, setNotice] = useState<OperationNoticeValue | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [revocationReason, setRevocationReason] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<JudgeRosterFilter>("ALL");
  const directoryRequestId = useRef(0);
  const invitationSubmitting = useRef(false);
  const invitationTrigger = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmationButton = useRef<HTMLButtonElement>(null);
  const confirmationTrigger = useRef<HTMLButtonElement | null>(null);

  const loadDirectory = useCallback(async (tournamentId: string) => {
    const requestId = directoryRequestId.current + 1;
    directoryRequestId.current = requestId;
    const result = await loadAdminJudges(tournamentId);
    if (directoryRequestId.current !== requestId) return;
    if (result.kind === "SUCCESS") {
      setDirectoryState({ kind: "READY", judges: result.judges });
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
    setDirectoryState({ kind: "UNAVAILABLE" });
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
      setDirectoryState({ kind: "LOADING" });
      void loadDirectory(selected.id);
    });
    return () => {
      active = false;
      directoryRequestId.current += 1;
    };
  }, [loadDirectory]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (confirmation && dialog && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => confirmationButton.current?.focus());
    } else if (!confirmation && dialog?.open) {
      dialog.close();
    }
  }, [confirmation]);

  const selectedTournament = useMemo(() => {
    if (pageState.kind !== "AUTHORIZED") return null;
    return (
      pageState.tournaments.find(({ id }) => id === selectedTournamentId) ??
      pageState.tournaments[0]
    );
  }, [pageState, selectedTournamentId]);

  function focusLater(element: HTMLElement | null | undefined) {
    requestAnimationFrame(() => {
      if (element?.isConnected) element.focus();
    });
  }

  function selectTournament(id: string) {
    if (pageState.kind !== "AUTHORIZED") return;
    const tournament = pageState.tournaments.find((item) => item.id === id);
    if (!tournament) return;
    setSelectedTournamentId(id);
    rememberTournament(tournament);
    replaceTournamentPreference(id);
    setNotice(null);
    setInvitation(closedInvitation);
    setSearchQuery("");
    setStatusFilter("ALL");
    setDirectoryState({ kind: "LOADING" });
    void loadDirectory(id);
  }

  function openInvitation(
    target: JudgeInvitationTarget,
    judgeId: string | null,
    trigger: HTMLButtonElement
  ) {
    invitationTrigger.current = trigger;
    setNotice(null);
    setInvitation((current) => ({
      open: true,
      sessionKey: current.sessionKey + 1,
      target,
      judgeId,
      submitting: false,
      error: null,
    }));
  }

  function closeInvitation() {
    if (invitationSubmitting.current) return;
    setInvitation((current) => ({ ...current, open: false }));
    focusLater(invitationTrigger.current);
  }

  async function submitInvitation(values: JudgeInvitationValues) {
    if (!selectedTournament || invitationSubmitting.current) return;
    invitationSubmitting.current = true;
    const judgeId = invitation.judgeId;
    const judgeName =
      invitation.target.kind === "EXISTING" ? invitation.target.judgeName : values.name;
    setInvitation((current) => ({ ...current, submitting: true, error: null }));
    const result = await inviteAdminJudge(
      judgeId
        ? { tournamentId: selectedTournament.id, judgeId, email: values.email }
        : {
            tournamentId: selectedTournament.id,
            name: values.name,
            email: values.email,
          }
    );
    invitationSubmitting.current = false;
    if (result.kind !== "SUCCESS") {
      if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
        setInvitation(closedInvitation);
        setPageState({ kind: result.kind });
        return;
      }
      if (
        result.kind === "NOT_FOUND" ||
        (result.kind === "INVALID" && result.error !== "INVALID_REQUEST")
      ) {
        await loadDirectory(selectedTournament.id);
      }
      setInvitation((current) => ({
        ...current,
        submitting: false,
        error: judgeAccessMutationMessage(result, "INVITE"),
      }));
      return;
    }
    setInvitation((current) => ({ ...current, open: false, submitting: false }));
    setNotice({
      kind: result.deliveryAccepted === false ? "ERROR" : "SUCCESS",
      target: judgeId ? `judge:${judgeId}` : "page",
      text:
        result.deliveryAccepted === false
          ? `${judgeName} was added, but the invitation email was not accepted. Use Resend invitation.`
          : `Invitation sent to ${judgeName}.`,
    });
    await loadDirectory(selectedTournament.id);
    focusLater(
      judgeId
        ? document.getElementById(judgeRowId(judgeId))
        : invitationTrigger.current
    );
  }

  async function handleFailure(
    result: Exclude<AdminJudgeMutationResult, { kind: "SUCCESS" }>,
    operation: JudgeAccessOperation,
    target: string
  ) {
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    if (
      selectedTournament &&
      (result.kind === "NOT_FOUND" ||
        (result.kind === "INVALID" && result.error !== "INVALID_REQUEST"))
    ) {
      await loadDirectory(selectedTournament.id);
    }
    setNotice({
      kind: "ERROR",
      text: judgeAccessMutationMessage(result, operation),
      target,
    });
  }

  async function deliverInvitation(judge: AdminJudge, resend: boolean) {
    if (!selectedTournament || busyJudgeId) return;
    setBusyJudgeId(judge.id);
    setNotice(null);
    const input = { tournamentId: selectedTournament.id, judgeId: judge.id };
    const result = resend
      ? await resendAdminJudgeInvitation(input)
      : await sendAdminJudgeInvitation(input);
    setBusyJudgeId("");
    if (result.kind !== "SUCCESS") {
      await handleFailure(
        result,
        resend ? "RESEND_INVITATION" : "SEND_INVITATION",
        `judge:${judge.id}`
      );
      return;
    }
    setNotice({
      kind: result.deliveryAccepted === false ? "ERROR" : "SUCCESS",
      target: `judge:${judge.id}`,
      text:
        result.deliveryAccepted === false
          ? "TrialTab prepared the invitation, but email delivery failed."
          : `Invitation ${resend ? "resent" : "sent"} to ${judge.name}.`,
    });
    await loadDirectory(selectedTournament.id);
  }

  function openConfirmation(next: Confirmation, trigger: HTMLButtonElement) {
    confirmationTrigger.current = trigger;
    setConfirmation(next);
  }

  function dismissConfirmation() {
    const trigger = confirmationTrigger.current;
    confirmationTrigger.current = null;
    setConfirmation(null);
    setRevocationReason("");
    focusLater(trigger);
  }

  async function confirmAction() {
    if (!confirmation || !selectedTournament || busyJudgeId) return;
    const { judge, kind } = confirmation;
    const target = `judge:${judge.id}`;
    setBusyJudgeId(judge.id);
    setNotice(null);
    const input = { tournamentId: selectedTournament.id, judgeId: judge.id };
    const result =
      kind === "REVOKE_ACCESS"
        ? await revokeAdminJudgeAccess(input)
        : kind === "RESTORE_ACCESS"
          ? await restoreAdminJudgeAccess(input)
          : kind === "DELETE_JUDGE"
            ? await deleteAdminJudge(input)
            : await revokeAdminJudgeInvitation({ ...input, reason: revocationReason });
    setBusyJudgeId("");
    confirmationTrigger.current = null;
    setConfirmation(null);
    setRevocationReason("");
    if (kind === "DELETE_JUDGE") {
      if (result.kind !== "SUCCESS") {
        await handleFailure(result, kind, target);
        focusLater(document.getElementById(judgeRowId(judge.id)));
        return;
      }
      // The row is gone; report at page level and move focus to the roster.
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: `${judge.name} was deleted from the Judge roster. Invitation and email delivery history was kept.`,
      });
      await loadDirectory(selectedTournament.id);
      focusLater(
        document.getElementById("judge-roster-title") ??
          document.getElementById("judges-page-title")
      );
      return;
    }
    if (result.kind !== "SUCCESS") {
      await handleFailure(result, kind, target);
    } else {
      setNotice({
        kind: "SUCCESS",
        target,
        text:
          kind === "REVOKE_ACCESS"
            ? `${judge.name}'s tournament access was revoked. Historical Ballots remain unchanged.`
            : kind === "RESTORE_ACCESS"
              ? `${judge.name}'s tournament access was restored. Existing assignments were not changed.`
              : `${judge.name}'s invitation was revoked.`,
      });
      await loadDirectory(selectedTournament.id);
    }
    focusLater(document.getElementById(judgeRowId(judge.id)));
  }

  const judges =
    directoryState.kind === "READY" ? directoryState.judges : emptyJudges;
  const filteredJudges = useMemo(
    () => filterJudgeRoster(judges, searchQuery, statusFilter),
    [judges, searchQuery, statusFilter]
  );
  const summary = judgeRosterSummary(judges);
  const working = Boolean(busyJudgeId) || invitation.submitting;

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
              <p className="mt-2 text-sm font-medium text-neutral-600">Tournament staff</p>
              <h1
                id="judges-page-title"
                tabIndex={-1}
                className="mt-2 text-4xl font-semibold tracking-tight sm:text-5xl focus:outline-none"
              >
                Judges
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
                Invite Judges and manage who can judge in this tournament.
                Assign Judges to individual rounds in{" "}
                <Link
                  href={`/pairings?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
                  className="font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                >
                  Pairings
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
                    disabled={working}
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
                onClick={(event) =>
                  openInvitation({ kind: "NEW" }, null, event.currentTarget)
                }
                disabled={working || directoryState.kind !== "READY"}
                className="min-h-11 shrink-0 whitespace-nowrap rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:bg-neutral-500"
              >
                Invite Judge
              </button>
            </div>
          </header>

          {notice?.target === "page" ? (
            <div className="mt-6 max-w-2xl">
              <OperationNotice notice={notice} />
            </div>
          ) : null}

          {directoryState.kind === "LOADING" || directoryState.kind === "IDLE" ? (
            <p role="status" className="py-16 text-center text-sm font-medium">
              Loading Judge roster...
            </p>
          ) : directoryState.kind === "UNAVAILABLE" ? (
            <section className="py-14">
              <h2 className="text-2xl font-semibold">Judge roster unavailable</h2>
              <p className="mt-3 max-w-xl text-sm leading-6 text-neutral-600">
                TrialTab could not load current Judge access for this tournament.
              </p>
              <button
                type="button"
                onClick={() => {
                  setDirectoryState({ kind: "LOADING" });
                  void loadDirectory(selectedTournament.id);
                }}
                className="mt-5 text-sm font-semibold text-[#0727bd] underline"
              >
                Try again
              </button>
            </section>
          ) : judges.length === 0 ? (
            <section className="max-w-xl py-16">
              <h2 className="text-2xl font-semibold">No Judges yet</h2>
              <p className="mt-3 text-sm leading-6 text-neutral-600">
                Invite Judges by email. Each Judge activates their account from
                the invitation, and then you can assign them to rounds in
                Pairings.
              </p>
              <button
                type="button"
                onClick={(event) =>
                  openInvitation({ kind: "NEW" }, null, event.currentTarget)
                }
                disabled={working}
                className="mt-5 min-h-11 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
              >
                Invite the first Judge
              </button>
            </section>
          ) : (
            <section className="mt-8" aria-labelledby="judge-roster-title">
              <div className="flex flex-col gap-4 border-b border-black pb-4 lg:flex-row lg:items-end lg:justify-between">
                <div>
                  <h2
                    id="judge-roster-title"
                    tabIndex={-1}
                    className="text-2xl font-semibold focus:outline-none"
                  >
                    Judge roster
                  </h2>
                  <p className="mt-1 text-sm text-neutral-600">
                    {summary.total} total · {summary.active} active ·{" "}
                    {summary.pending} pending · {summary.attention} need attention
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-[minmax(14rem,1fr)_11rem]">
                  <label className="text-sm font-medium">
                    Search Judges
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Name or email"
                      className="mt-1 min-h-11 w-full rounded-md border border-neutral-400 px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                    />
                  </label>
                  <label className="text-sm font-medium">
                    Status
                    <select
                      value={statusFilter}
                      onChange={(event) =>
                        setStatusFilter(event.target.value as JudgeRosterFilter)
                      }
                      className="mt-1 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                    >
                      <option value="ALL">All Judges</option>
                      <option value="ACTIVE">Active</option>
                      <option value="PENDING">Pending</option>
                      <option value="ATTENTION">Needs attention</option>
                    </select>
                  </label>
                </div>
              </div>
              {filteredJudges.length === 0 ? (
                <p className="py-10 text-sm text-neutral-600">
                  No Judges match this search and status filter.
                </p>
              ) : (
                <JudgeRoster
                  judges={filteredJudges}
                  tournamentId={selectedTournament.id}
                  busyJudgeId={busyJudgeId}
                  notice={notice}
                  handlers={{
                    onInvite: (judge, trigger) =>
                      openInvitation(
                        {
                          kind: "EXISTING",
                          judgeName: judge.name,
                          initialEmail: judge.legacyContactEmail ?? "",
                        },
                        judge.id,
                        trigger
                      ),
                    onSendInvitation: (judge) => void deliverInvitation(judge, false),
                    onResendInvitation: (judge) => void deliverInvitation(judge, true),
                    onRevokeInvitation: (judge, trigger) =>
                      openConfirmation({ kind: "REVOKE_INVITATION", judge }, trigger),
                    onRevokeAccess: (judge, trigger) =>
                      openConfirmation({ kind: "REVOKE_ACCESS", judge }, trigger),
                    onRestoreAccess: (judge, trigger) =>
                      openConfirmation({ kind: "RESTORE_ACCESS", judge }, trigger),
                    onDeleteJudge: (judge, trigger) =>
                      openConfirmation({ kind: "DELETE_JUDGE", judge }, trigger),
                  }}
                />
              )}
            </section>
          )}

          <JudgeInvitationDialog
            key={invitation.sessionKey}
            open={invitation.open}
            target={invitation.target}
            tournamentName={selectedTournament.name}
            submitting={invitation.submitting}
            serverError={invitation.error}
            onSubmit={(values) => void submitInvitation(values)}
            onClose={closeInvitation}
          />

          <dialog
            ref={dialogRef}
            aria-labelledby="judge-confirmation-title"
            onCancel={(event) => {
              event.preventDefault();
              if (!busyJudgeId) dismissConfirmation();
            }}
            className="m-auto w-[min(92vw,32rem)] rounded-md border border-black bg-white p-0 text-black shadow-2xl backdrop:bg-black/40"
          >
            {confirmation ? (
              <div className="p-6">
                <h2 id="judge-confirmation-title" className="text-2xl font-semibold">
                  {confirmation.kind === "REVOKE_ACCESS"
                    ? "Revoke Judge access?"
                    : confirmation.kind === "RESTORE_ACCESS"
                      ? "Restore Judge access?"
                      : confirmation.kind === "DELETE_JUDGE"
                        ? "Delete Judge?"
                        : "Revoke invitation?"}
                </h2>
                {confirmation.kind === "DELETE_JUDGE" ? (
                  <>
                    <dl className="mt-4 space-y-2 border-y border-neutral-300 py-3 text-sm">
                      <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-2">
                        <dt className="text-neutral-600">Judge</dt>
                        <dd className="break-words font-semibold" data-testid="delete-judge-name">
                          {confirmation.judge.name}
                        </dd>
                      </div>
                      <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-2">
                        <dt className="text-neutral-600">Invitation email</dt>
                        <dd className="break-all font-semibold" data-testid="delete-judge-email">
                          {judgeDeletionEmail(confirmation.judge) ?? "No email on file"}
                        </dd>
                      </div>
                    </dl>
                    <p className="mt-3 text-sm leading-6 text-neutral-700">
                      This permanently removes this entry from the Judge roster
                      and cannot be undone. Any outstanding invitation link stops
                      working immediately. Invitation and email delivery history
                      is kept for audit. No account, assignment, Ballot, or score
                      is affected.
                    </p>
                  </>
                ) : (
                  <p className="mt-3 text-sm leading-6 text-neutral-700">
                    {confirmation.kind === "REVOKE_ACCESS"
                      ? `${confirmation.judge.name} will immediately lose tournament access. Existing round assignments stay visible in Pairings for separate review. Historical Ballots, scores, comments, and revisions will remain unchanged.`
                      : confirmation.kind === "RESTORE_ACCESS"
                        ? `${confirmation.judge.name} will regain Judge access to this tournament. Existing assignments will not be changed or reactivated automatically.`
                        : `${confirmation.judge.name} will no longer be able to use the current invitation.`}
                  </p>
                )}
                {confirmation.kind === "REVOKE_INVITATION" ? (
                  <label className="mt-5 block text-sm font-medium">
                    Reason
                    <textarea
                      value={revocationReason}
                      onChange={(event) => setRevocationReason(event.target.value)}
                      required
                      maxLength={500}
                      rows={3}
                      className="mt-2 w-full rounded-md border border-neutral-400 px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                    />
                  </label>
                ) : null}
                <div className="mt-6 flex flex-wrap justify-end gap-3">
                  <button
                    type="button"
                    ref={confirmationButton}
                    onClick={dismissConfirmation}
                    disabled={Boolean(busyJudgeId)}
                    className="min-h-11 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void confirmAction()}
                    disabled={
                      Boolean(busyJudgeId) ||
                      (confirmation.kind === "REVOKE_INVITATION" &&
                        revocationReason.trim().length === 0)
                    }
                    className={`min-h-11 rounded-md px-4 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:bg-neutral-500 ${
                      confirmation.kind === "RESTORE_ACCESS"
                        ? "bg-[#0727bd] hover:bg-[#061f94] focus-visible:outline-[#0727bd]"
                        : "bg-red-800 hover:bg-red-900 focus-visible:outline-red-800"
                    }`}
                  >
                    {busyJudgeId
                      ? "Working..."
                      : confirmation.kind === "RESTORE_ACCESS"
                        ? "Restore access"
                        : confirmation.kind === "DELETE_JUDGE"
                          ? "Delete Judge"
                          : "Confirm revocation"}
                  </button>
                </div>
              </div>
            ) : null}
          </dialog>
        </div>
      ) : null}
    </TournamentOperationsShell>
  );
}
