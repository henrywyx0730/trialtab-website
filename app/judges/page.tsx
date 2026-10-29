"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import TournamentOperationsShell from "@/components/tournament-operations-shell";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import {
  adminJudgeNeedsAttention,
  assignAdminJudge,
  describeAdminJudgeAssignment,
  inviteAdminJudge,
  loadAdminJudges,
  reactivateAdminJudgeAssignment,
  removeAdminJudgeAssignment,
  resendAdminJudgeInvitation,
  restoreAdminJudgeAccess,
  revokeAdminJudgeAccess,
  revokeAdminJudgeInvitation,
  sendAdminJudgeInvitation,
  type AdminJudge,
  type AdminJudgeMutationResult,
} from "@/lib/authorization/admin-judges-client";
import {
  loadAdminPairings,
  type AdminPairing,
} from "@/lib/authorization/admin-pairings-client";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type DirectoryState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{
      kind: "READY";
      judges: readonly AdminJudge[];
      pairings: readonly AdminPairing[];
    }>;
type Notice = Readonly<{
  kind: "SUCCESS" | "ERROR";
  text: string;
  target: string;
}>;
type MutationOperation =
  | "INVITE"
  | "SEND_INVITATION"
  | "RESEND_INVITATION"
  | "REVOKE_INVITATION"
  | "REVOKE_ACCESS"
  | "RESTORE_ACCESS"
  | "ASSIGN"
  | "REMOVE_ASSIGNMENT"
  | "REACTIVATE_ASSIGNMENT";
type Confirmation =
  | Readonly<{ kind: "REVOKE_ACCESS"; judge: AdminJudge }>
  | Readonly<{ kind: "RESTORE_ACCESS"; judge: AdminJudge }>
  | Readonly<{ kind: "REVOKE_INVITATION"; judge: AdminJudge }>
  | Readonly<{
      kind: "REMOVE_ASSIGNMENT";
      judge: AdminJudge;
      assignment: AdminJudge["assignments"][number];
    }>
  | Readonly<{
      kind: "REACTIVATE_ASSIGNMENT";
      judge: AdminJudge;
      assignment: AdminJudge["assignments"][number];
    }>;

type StatusFilter = "ALL" | "ACTIVE" | "PENDING" | "ATTENTION";

const navigation = [
  { href: "/admin", label: "Dashboard" },
  { action: "SIGN_OUT", label: "Sign out" },
] as const;
const emptyJudges: readonly AdminJudge[] = [];
const emptyPairings: readonly AdminPairing[] = [];

function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function replaceTournamentPreference(tournamentId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("tournamentId", tournamentId);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function accessLabel(status: AdminJudge["accessStatus"]) {
  const labels = {
    PENDING: "Invitation pending",
    ACTIVE: "Active access",
    REVOKED: "Access revoked",
    DISABLED: "Account disabled",
    CONFLICT: "Access needs review",
  } as const;
  return labels[status];
}

function invitationLabel(status: AdminJudge["invitationStatus"]) {
  const labels = {
    NOT_CREATED: "Not invited",
    NOT_SENT: "Invitation not sent",
    PENDING: "Sending",
    ACCEPTED: "Email accepted",
    DELIVERED: "Email delivered",
    FAILED: "Delivery failed",
    EXPIRED: "Invitation expired",
    REVOKED: "Invitation revoked",
    CONFLICT: "Invitation needs review",
    CLAIMED: "Invitation claimed",
  } as const;
  return labels[status];
}

function statusClass(judge: AdminJudge) {
  if (judge.accessStatus === "ACTIVE") return "border-[#0727bd] bg-blue-50 text-[#0727bd]";
  if (["FAILED", "EXPIRED", "REVOKED", "CONFLICT"].includes(judge.invitationStatus)) {
    return "border-red-700 bg-red-50 text-red-900";
  }
  if (judge.accessStatus === "PENDING") return "border-neutral-400 bg-neutral-50 text-neutral-700";
  return "border-neutral-500 bg-neutral-100 text-neutral-800";
}

function judgeStatusLabel(judge: AdminJudge) {
  if (judge.identityStatus === "LEGACY_ONLY") return "Not invited";
  if (judge.accessStatus !== "PENDING") return accessLabel(judge.accessStatus);
  return invitationLabel(judge.invitationStatus);
}

function assignmentSlotId(pairingId: string, position: string | null) {
  return `assignment-slot-${pairingId}-${position ?? "unknown"}`;
}

function judgeRowId(judgeId: string) {
  return `judge-row-${judgeId}`;
}

function judgeEligibleForPairing(judge: AdminJudge, pairing: AdminPairing) {
  return (
    judge.accessStatus === "ACTIVE" &&
    !judge.assignments.some(
      (assignment) =>
        assignment.pairingId === pairing.id ||
        (assignment.roundNumber === pairing.roundNumber &&
          ["assigned", "submitted", "membership_revoked"].includes(
            assignment.status
          ))
    )
  );
}

function NoticeMessage({ notice }: Readonly<{ notice: Notice }>) {
  return (
    <p
      role={notice.kind === "ERROR" ? "alert" : "status"}
      aria-live={notice.kind === "ERROR" ? "assertive" : "polite"}
      className={`border-l-4 px-3 py-2 text-sm leading-5 ${
        notice.kind === "SUCCESS"
          ? "border-[#0727bd] bg-blue-50 text-[#0727bd]"
          : "border-red-700 bg-red-50 text-red-900"
      }`}
    >
      {notice.text}
    </p>
  );
}

function teamLabel(team: AdminPairing["prosecutionTeam"]) {
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

type AssignmentWithJudge = Readonly<{
  judge: AdminJudge;
  assignment: AdminJudge["assignments"][number];
}>;

function AssignmentSlot({
  tournamentId,
  pairing,
  position,
  assignments,
  eligibleJudges,
  value,
  busy,
  notice,
  onChange,
  onAssign,
  onRemove,
  onReactivate,
}: Readonly<{
  tournamentId: string;
  pairing: AdminPairing;
  position: "PRESIDING" | "SCORING";
  assignments: readonly AssignmentWithJudge[];
  eligibleJudges: readonly AdminJudge[];
  value: string;
  busy: boolean;
  notice: Notice | null;
  onChange: (judgeId: string) => void;
  onAssign: () => void;
  onRemove: (item: AssignmentWithJudge, trigger: HTMLButtonElement) => void;
  onReactivate: (item: AssignmentWithJudge, trigger: HTMLButtonElement) => void;
}>) {
  const label = position === "PRESIDING" ? "Presiding Judge" : "Scoring Judge";
  const slotKey = `${pairing.id}:${position}`;
  return (
    <div
      id={assignmentSlotId(pairing.id, position)}
      role="group"
      aria-label={`${label} assignment controls for Round ${pairing.roundNumber}`}
      tabIndex={-1}
      className="border-t border-neutral-200 py-4 first:border-t-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd] lg:grid lg:grid-cols-[10rem_minmax(0,1fr)] lg:gap-5"
    >
      <h4 className="text-sm font-semibold">{label}</h4>
      <div className="mt-2 lg:mt-0">
        {assignments.length === 0 ? (
          <div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <label className="min-w-0 flex-1 text-sm text-neutral-600">
                Vacant position
                <select
                  aria-label={`${label} for Round ${pairing.roundNumber}, ${pairing.room ?? "room not set"}`}
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                  disabled={busy || eligibleJudges.length === 0}
                  className="mt-1 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                >
                  <option value="">Select an active Judge</option>
                  {eligibleJudges.map((judge) => (
                    <option key={judge.id} value={judge.id}>
                      {judge.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={onAssign}
                disabled={busy || !value}
                className="min-h-11 rounded-md bg-[#0727bd] px-4 py-2 text-sm font-semibold text-white hover:bg-[#061f94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:bg-neutral-400"
              >
                {busy ? "Assigning..." : "Assign"}
              </button>
            </div>
          </div>
        ) : (
          <ul className="space-y-3">
            {assignments.map((item) => {
              const presentation = describeAdminJudgeAssignment(
                item.judge,
                item.assignment
              );
              return (
                <li key={item.assignment.id} className="space-y-2">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="text-sm">
                      <span className="font-semibold">{item.judge.name}</span>
                      <span
                        className={`ml-2 ${
                          presentation.needsBallotReview
                            ? "font-semibold text-amber-900"
                            : presentation.label === "Submitted · counted"
                              ? "font-semibold text-[#0727bd]"
                              : "text-neutral-600"
                        }`}
                      >
                        {presentation.label}
                      </span>
                      {assignments.length > 1 ? (
                        <span className="ml-2 font-semibold text-red-800">
                          Position conflict
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {presentation.canReactivate ? (
                        <button
                          type="button"
                          onClick={(event) => onReactivate(item, event.currentTarget)}
                          disabled={busy}
                          className="min-h-11 rounded-md border border-[#0727bd] px-3 py-2 text-sm font-semibold text-[#0727bd] hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:text-neutral-400 sm:min-h-0"
                        >
                          Reactivate assignment
                        </button>
                      ) : null}
                      {presentation.canRemove ? (
                        <button
                          type="button"
                          onClick={(event) => onRemove(item, event.currentTarget)}
                          disabled={busy}
                          className="min-h-11 rounded-md border border-neutral-400 px-3 py-2 text-sm font-semibold hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:text-neutral-400 sm:min-h-0"
                        >
                          Remove
                        </button>
                      ) : presentation.needsBallotReview ? (
                        <Link
                          href={`/ballot-review?tournamentId=${encodeURIComponent(tournamentId)}`}
                          className="inline-flex min-h-11 items-center text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd] sm:min-h-0"
                        >
                          Open Ballot Review
                        </Link>
                      ) : presentation.label === "Submitted · counted" ? null : (
                        <span className="text-xs font-medium text-neutral-600">
                          {presentation.canReactivate
                              ? "Ballot preserved for reactivation"
                              : item.assignment.ballotStatus
                                ? "Ballot activity prevents removal"
                                : "Assignment preserved"}
                        </span>
                      )}
                    </div>
                  </div>
                  {notice?.target === `assignment:${item.assignment.id}` ? (
                    <NoticeMessage notice={notice} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {notice?.target === `slot:${slotKey}` ? (
          <div className="mt-3">
            <NoticeMessage notice={notice} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function mutationMessage(
  result: Exclude<AdminJudgeMutationResult, { kind: "SUCCESS" }>,
  operation: MutationOperation
) {
  if (result.kind === "INVALID") {
    if (result.error === "ASSIGNMENT_CONFLICT") {
      return operation === "REACTIVATE_ASSIGNMENT"
        ? "This assignment can no longer be reactivated because its position or Judge has another current assignment. The latest assignments are shown."
        : operation === "REMOVE_ASSIGNMENT"
          ? "This assignment changed or now has Ballot activity, so it was not removed. The latest assignment is shown."
          : "This position or Judge now conflicts with another assignment. The latest assignments are shown.";
    }
    if (result.error === "JUDGE_CONFLICT") {
      return operation === "INVITE"
        ? "That email is already associated with a Judge in this tournament."
        : "The Judge directory changed before this action completed. The latest information is shown.";
    }
    if (result.error === "INVITATION_CONFLICT") {
      return "This invitation changed before the action completed. The latest invitation status is shown.";
    }
    if (result.error === "ACCESS_CONFLICT") {
      return operation === "REVOKE_ACCESS"
        ? "Judge access changed before revocation completed. Access was not changed by this request."
        : "Judge access changed before restoration completed. Access was not changed by this request.";
    }
    if (result.error === "OPERATION_CONFLICT") {
      return "Another Judge-directory change completed first. The latest information is shown; try this action again if it is still needed.";
    }
    return "Check the Judge name, email, and confirmation details.";
  }
  if (result.kind === "UNAVAILABLE") {
    return "TrialTab could not complete this Judge operation. Try again.";
  }
  if (result.kind === "NOT_FOUND") {
    return "This Judge or assignment is no longer available. The latest directory has been reloaded.";
  }
  return "Your tournament access changed. Return to the dashboard and refresh.";
}

function AccessState({ state }: Readonly<{ state: PageState }>) {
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
          href={anonymous ? "/login" : "/admin"}
          className="mt-6 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
        >
          {anonymous ? "Sign in" : "Return to dashboard"}
        </Link>
      </div>
    </section>
  );
}

export default function JudgesPage() {
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [directoryState, setDirectoryState] = useState<DirectoryState>({
    kind: "IDLE",
  });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [judgeName, setJudgeName] = useState("");
  const [judgeEmail, setJudgeEmail] = useState("");
  const [existingInviteJudgeId, setExistingInviteJudgeId] = useState<
    string | null
  >(null);
  const [existingInviteEmail, setExistingInviteEmail] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [revocationReason, setRevocationReason] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [selectedRound, setSelectedRound] = useState(1);
  const [assignmentChoices, setAssignmentChoices] = useState<
    Record<string, string>
  >({});
  const directoryRequestId = useRef(0);
  const nameInput = useRef<HTMLInputElement>(null);
  const existingEmailInput = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmationButton = useRef<HTMLButtonElement>(null);
  const confirmationTrigger = useRef<HTMLButtonElement | null>(null);

  const loadDirectory = useCallback(async (tournamentId: string) => {
    const requestId = directoryRequestId.current + 1;
    directoryRequestId.current = requestId;
    const [result, pairingResult] = await Promise.all([
      loadAdminJudges(tournamentId),
      loadAdminPairings(tournamentId),
    ]);
    if (directoryRequestId.current !== requestId) return;
    if (result.kind === "SUCCESS" && pairingResult.kind === "SUCCESS") {
      setDirectoryState({
        kind: "READY",
        judges: result.judges,
        pairings: pairingResult.pairings,
      });
      setAssignmentChoices((current) => {
        const next: Record<string, string> = {};
        for (const [slotKey, judgeId] of Object.entries(current)) {
          const separator = slotKey.lastIndexOf(":");
          const pairingId = separator === -1 ? "" : slotKey.slice(0, separator);
          const pairing = pairingResult.pairings.find(
            (item) => item.id === pairingId
          );
          const judge = result.judges.find((item) => item.id === judgeId);
          if (pairing && judge && judgeEligibleForPairing(judge, pairing)) {
            next[slotKey] = judgeId;
          }
        }
        return next;
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || pairingResult.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    if (result.kind === "FORBIDDEN" || pairingResult.kind === "FORBIDDEN") {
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
    if (createOpen) nameInput.current?.focus();
  }, [createOpen]);

  useEffect(() => {
    if (existingInviteJudgeId) existingEmailInput.current?.focus();
  }, [existingInviteJudgeId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (confirmation && dialog && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => confirmationButton.current?.focus());
    } else if (!confirmation && dialog?.open) {
      dialog.close();
    }
  }, [confirmation]);

  function openConfirmation(
    next: Confirmation,
    trigger: HTMLButtonElement
  ) {
    confirmationTrigger.current = trigger;
    setConfirmation(next);
  }

  function dismissConfirmation() {
    const trigger = confirmationTrigger.current;
    confirmationTrigger.current = null;
    setConfirmation(null);
    setRevocationReason("");
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus();
    });
  }

  function focusOperationalTarget(id: string) {
    requestAnimationFrame(() => {
      document.getElementById(id)?.focus();
    });
  }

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
    setCreateOpen(false);
    setExistingInviteJudgeId(null);
    setSearchQuery("");
    setStatusFilter("ALL");
    setSelectedRound(1);
    setAssignmentChoices({});
    setDirectoryState({ kind: "LOADING" });
    void loadDirectory(id);
  }

  async function handleFailure(
    result: Exclude<AdminJudgeMutationResult, { kind: "SUCCESS" }>,
    operation: MutationOperation,
    target: string
  ) {
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
    } else if (result.kind === "FORBIDDEN") {
      setPageState({ kind: "FORBIDDEN" });
    } else {
      if (
        selectedTournament &&
        (result.kind === "NOT_FOUND" ||
          (result.kind === "INVALID" && result.error !== "INVALID_REQUEST"))
      ) {
        await loadDirectory(selectedTournament.id);
      }
      setNotice({
        kind: "ERROR",
        text: mutationMessage(result, operation),
        target,
      });
    }
  }

  async function createJudge(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTournament || busyAction) return;
    setBusyAction("create");
    setNotice(null);
    const result = await inviteAdminJudge({
      tournamentId: selectedTournament.id,
      name: judgeName,
      email: judgeEmail,
    });
    setBusyAction("");
    if (result.kind !== "SUCCESS") {
      await handleFailure(result, "INVITE", "create");
      return;
    }
    setJudgeName("");
    setJudgeEmail("");
    setCreateOpen(false);
    setNotice({
      kind: result.deliveryAccepted === false ? "ERROR" : "SUCCESS",
      target: "create",
      text:
        result.deliveryAccepted === false
          ? "The Judge was added, but the invitation email was not accepted. Use Resend invitation."
          : "Judge invitation sent.",
    });
    await loadDirectory(selectedTournament.id);
  }

  async function inviteExistingJudge(
    event: React.FormEvent<HTMLFormElement>,
    judge: AdminJudge
  ) {
    event.preventDefault();
    if (!selectedTournament || busyAction) return;
    setBusyAction(judge.id);
    setNotice(null);
    const result = await inviteAdminJudge({
      tournamentId: selectedTournament.id,
      judgeId: judge.id,
      email: existingInviteEmail,
    });
    setBusyAction("");
    if (result.kind !== "SUCCESS") {
      await handleFailure(result, "INVITE", `judge:${judge.id}`);
      return;
    }
    setExistingInviteJudgeId(null);
    setExistingInviteEmail("");
    setNotice({
      kind: result.deliveryAccepted === false ? "ERROR" : "SUCCESS",
      target: `judge:${judge.id}`,
      text:
        result.deliveryAccepted === false
          ? "The invitation was created, but email delivery failed. Use Resend invitation."
          : `Invitation sent to ${judge.name}.`,
    });
    await loadDirectory(selectedTournament.id);
  }

  async function resendInvitation(judge: AdminJudge) {
    if (!selectedTournament || busyAction) return;
    setBusyAction(judge.id);
    setNotice(null);
    const result = await resendAdminJudgeInvitation({
      tournamentId: selectedTournament.id,
      judgeId: judge.id,
    });
    setBusyAction("");
    if (result.kind !== "SUCCESS") {
      await handleFailure(result, "RESEND_INVITATION", `judge:${judge.id}`);
      return;
    }
    setNotice({
      kind: result.deliveryAccepted === false ? "ERROR" : "SUCCESS",
      target: `judge:${judge.id}`,
      text:
        result.deliveryAccepted === false
          ? "TrialTab prepared the invitation, but email delivery failed."
          : `Invitation resent to ${judge.name}.`,
    });
    await loadDirectory(selectedTournament.id);
  }

  async function sendInvitation(judge: AdminJudge) {
    if (!selectedTournament || busyAction) return;
    setBusyAction(judge.id);
    setNotice(null);
    const result = await sendAdminJudgeInvitation({
      tournamentId: selectedTournament.id,
      judgeId: judge.id,
    });
    setBusyAction("");
    if (result.kind !== "SUCCESS") {
      await handleFailure(result, "SEND_INVITATION", `judge:${judge.id}`);
      return;
    }
    setNotice({
      kind: result.deliveryAccepted === false ? "ERROR" : "SUCCESS",
      target: `judge:${judge.id}`,
      text:
        result.deliveryAccepted === false
          ? "TrialTab created the invitation, but email delivery failed."
          : `Invitation sent to ${judge.name}.`,
    });
    await loadDirectory(selectedTournament.id);
  }

  async function assignJudge(
    pairing: AdminPairing,
    position: "PRESIDING" | "SCORING"
  ) {
    if (!selectedTournament || busyAction) return;
    const slotKey = `${pairing.id}:${position}`;
    const judgeId = assignmentChoices[slotKey];
    if (!judgeId) {
      setNotice({
        kind: "ERROR",
        text: "Select an eligible Judge first.",
        target: `slot:${slotKey}`,
      });
      return;
    }
    setBusyAction(slotKey);
    setNotice(null);
    const result = await assignAdminJudge({ judgeId, pairingId: pairing.id, position });
    setBusyAction("");
    if (result.kind !== "SUCCESS") {
      await handleFailure(result, "ASSIGN", `slot:${slotKey}`);
      return;
    }
    setAssignmentChoices((current) => ({ ...current, [slotKey]: "" }));
    setNotice({
      kind: "SUCCESS",
      text: `${position === "PRESIDING" ? "Presiding" : "Scoring"} Judge assigned.`,
      target: `slot:${slotKey}`,
    });
    await loadDirectory(selectedTournament.id);
  }

  async function confirmAction() {
    if (!confirmation || !selectedTournament || busyAction) return;
    const judge = confirmation.judge;
    const operation: MutationOperation = confirmation.kind;
    const target =
      confirmation.kind === "REMOVE_ASSIGNMENT"
        ? `slot:${confirmation.assignment.pairingId}:${confirmation.assignment.position}`
        : confirmation.kind === "REACTIVATE_ASSIGNMENT"
        ? `assignment:${confirmation.assignment.id}`
        : `judge:${judge.id}`;
    const focusTargetId =
      confirmation.kind === "REMOVE_ASSIGNMENT" ||
      confirmation.kind === "REACTIVATE_ASSIGNMENT"
        ? assignmentSlotId(
            confirmation.assignment.pairingId,
            confirmation.assignment.position
          )
        : judgeRowId(judge.id);
    setBusyAction(judge.id);
    setNotice(null);
    const result = confirmation.kind === "REVOKE_ACCESS"
      ? await revokeAdminJudgeAccess({
            tournamentId: selectedTournament.id,
            judgeId: judge.id,
          })
      : confirmation.kind === "RESTORE_ACCESS"
        ? await restoreAdminJudgeAccess({
            tournamentId: selectedTournament.id,
            judgeId: judge.id,
          })
        : confirmation.kind === "REMOVE_ASSIGNMENT"
          ? await removeAdminJudgeAssignment(confirmation.assignment.id)
          : confirmation.kind === "REACTIVATE_ASSIGNMENT"
            ? await reactivateAdminJudgeAssignment(confirmation.assignment.id)
          : await revokeAdminJudgeInvitation({
            tournamentId: selectedTournament.id,
            judgeId: judge.id,
            reason: revocationReason,
          });
    setBusyAction("");
    confirmationTrigger.current = null;
    if (result.kind !== "SUCCESS") {
      setConfirmation(null);
      setRevocationReason("");
      await handleFailure(result, operation, target);
      focusOperationalTarget(focusTargetId);
      return;
    }
    setConfirmation(null);
    setRevocationReason("");
    setNotice({
      kind: "SUCCESS",
      target,
      text:
        confirmation.kind === "REVOKE_ACCESS"
          ? `${judge.name}'s tournament access was revoked. Historical Ballots remain unchanged.`
          : confirmation.kind === "RESTORE_ACCESS"
            ? `${judge.name}'s tournament access was restored. Existing assignments were not changed.`
            : confirmation.kind === "REMOVE_ASSIGNMENT"
              ? `${judge.name}'s assignment was removed. No other assignment changed.`
              : confirmation.kind === "REACTIVATE_ASSIGNMENT"
                ? `${judge.name}'s assignment was reactivated. Its existing Draft and Ballot history were preserved.`
              : `${judge.name}'s invitation was revoked.`,
    });
    await loadDirectory(selectedTournament.id);
    focusOperationalTarget(focusTargetId);
  }

  const readyJudges =
    directoryState.kind === "READY" ? directoryState.judges : emptyJudges;
  const readyPairings =
    directoryState.kind === "READY" ? directoryState.pairings : emptyPairings;
  const filteredJudges = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return readyJudges.filter((judge) => {
      const matchesQuery =
        query.length === 0 ||
        [
          judge.name,
          judge.verifiedAccountEmail,
          judge.identityContactEmail,
          judge.legacyContactEmail,
        ].some((value) => value?.toLowerCase().includes(query));
      const matchesStatus =
        statusFilter === "ALL" ||
        (statusFilter === "ACTIVE" && judge.accessStatus === "ACTIVE") ||
        (statusFilter === "PENDING" && judge.accessStatus === "PENDING") ||
        (statusFilter === "ATTENTION" && adminJudgeNeedsAttention(judge));
      return matchesQuery && matchesStatus;
    });
  }, [readyJudges, searchQuery, statusFilter]);
  const activeJudges = readyJudges.filter(
    (judge) => judge.accessStatus === "ACTIVE"
  );
  const rounds = selectedTournament
    ? Array.from({ length: selectedTournament.rounds }, (_, index) => index + 1)
    : [];
  const selectedRoundPairings = readyPairings.filter(
    (pairing) => pairing.roundNumber === selectedRound
  );

  return (
    <TournamentOperationsShell navigation={navigation}>
      {pageState.kind !== "AUTHORIZED" ? (
        <AccessState state={pageState} />
      ) : selectedTournament ? (
        <div className="py-8 sm:py-10">
          <header className="flex flex-col gap-6 border-b border-neutral-300 pb-7 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <p className="text-sm font-medium text-neutral-600">Tournament staff</p>
              <h1 className="mt-2 text-4xl font-semibold tracking-tight sm:text-5xl">
                Judges
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
                Invite Judges, review account access, and inspect round assignments.
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row lg:items-end">
              {pageState.tournaments.length > 1 ? (
                <label className="block text-sm font-medium">
                  Tournament
                  <select
                    value={selectedTournament.id}
                    onChange={(event) => selectTournament(event.target.value)}
                    disabled={Boolean(busyAction)}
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
                aria-expanded={createOpen}
                onClick={() => setCreateOpen((open) => !open)}
                disabled={Boolean(busyAction)}
                className="min-h-11 rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-wait disabled:bg-neutral-500"
              >
                {createOpen ? "Close invitation form" : "Invite Judge"}
              </button>
            </div>
          </header>

          {notice?.target === "create" ? (
            <div className="mt-6 max-w-2xl">
              <NoticeMessage notice={notice} />
            </div>
          ) : null}

          {createOpen ? (
            <form
              onSubmit={createJudge}
              className="mt-7 grid gap-4 border-y border-neutral-300 py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end"
            >
              <label className="text-sm font-medium">
                Judge name
                <input
                  ref={nameInput}
                  value={judgeName}
                  onChange={(event) => setJudgeName(event.target.value)}
                  required
                  maxLength={200}
                  className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                />
              </label>
              <label className="text-sm font-medium">
                Invitation email
                <input
                  type="email"
                  value={judgeEmail}
                  onChange={(event) => setJudgeEmail(event.target.value)}
                  required
                  maxLength={254}
                  className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                />
                <span className="mt-2 block text-xs font-normal leading-5 text-neutral-600">
                  The Judge must verify the invitation email address before
                  claiming access.
                </span>
              </label>
              <button
                type="submit"
                disabled={busyAction === "create"}
                className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#061f94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-wait disabled:bg-neutral-500"
              >
                {busyAction === "create" ? "Sending..." : "Send invitation"}
              </button>
            </form>
          ) : null}

          {directoryState.kind === "READY" ? (
            <section className="mt-8 border-b border-neutral-300 pb-8" aria-labelledby="assignment-management-title">
              <div className="flex flex-col gap-4 border-b border-black pb-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 id="assignment-management-title" className="text-2xl font-semibold">
                    Pairing assignments
                  </h2>
                  <p className="mt-1 text-sm text-neutral-600">
                    Fill each Presiding and Scoring position with an active Judge.
                  </p>
                </div>
                {rounds.length > 1 ? (
                  <label className="text-sm font-medium">
                    Round
                    <select
                      value={selectedRound}
                      onChange={(event) => setSelectedRound(Number(event.target.value))}
                      disabled={Boolean(busyAction)}
                      className="ml-3 min-h-11 rounded-md border border-neutral-400 bg-white px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                    >
                      {rounds.map((round) => (
                        <option key={round} value={round}>
                          Round {round}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>

              {selectedRoundPairings.length === 0 ? (
                <div className="py-8">
                  <p className="text-sm text-neutral-600">
                    No Pairings exist for Round {selectedRound}.
                  </p>
                  <Link
                    href="/pairings"
                    className="mt-3 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                  >
                    Open Pairings
                  </Link>
                </div>
              ) : (
                <div className="divide-y divide-neutral-300">
                  {selectedRoundPairings.map((pairing) => {
                    const pairingAssignments = readyJudges.flatMap((judge) =>
                      judge.assignments
                        .filter((assignment) => assignment.pairingId === pairing.id)
                        .map((assignment) => ({ judge, assignment }))
                    );
                    const eligibleForPairing = activeJudges.filter((judge) =>
                      judgeEligibleForPairing(judge, pairing)
                    );
                    const invalidAssignments = pairingAssignments.filter(
                      ({ assignment }) => assignment.position === null
                    );
                    return (
                      <article key={pairing.id} className="py-5">
                        <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
                          <h3 className="font-semibold">
                            {teamLabel(pairing.prosecutionTeam)} vs {teamLabel(pairing.defenseTeam)}
                          </h3>
                          <p className="text-sm text-neutral-600">
                            Round {pairing.roundNumber} · {pairing.room ?? "Room not set"}
                          </p>
                        </div>
                        {(["PRESIDING", "SCORING"] as const).map((position) => {
                          const slotKey = `${pairing.id}:${position}`;
                          return (
                            <AssignmentSlot
                              key={position}
                              tournamentId={selectedTournament.id}
                              pairing={pairing}
                              position={position}
                              assignments={pairingAssignments.filter(
                                ({ assignment }) => assignment.position === position
                              )}
                              eligibleJudges={eligibleForPairing}
                              value={assignmentChoices[slotKey] ?? ""}
                              busy={busyAction === slotKey}
                              notice={notice}
                              onChange={(judgeId) =>
                                setAssignmentChoices((current) => ({
                                  ...current,
                                  [slotKey]: judgeId,
                                }))
                              }
                              onAssign={() => void assignJudge(pairing, position)}
                              onRemove={({ judge, assignment }, trigger) =>
                                openConfirmation({
                                  kind: "REMOVE_ASSIGNMENT",
                                  judge,
                                  assignment,
                                }, trigger)
                              }
                              onReactivate={({ judge, assignment }, trigger) =>
                                openConfirmation({
                                  kind: "REACTIVATE_ASSIGNMENT",
                                  judge,
                                  assignment,
                                }, trigger)
                              }
                            />
                          );
                        })}
                        {invalidAssignments.length > 0 ? (
                          <div className="border-t border-red-300 pt-3 text-sm text-red-900">
                            <p className="font-semibold">
                              {invalidAssignments.length} assignment record
                              {invalidAssignments.length === 1 ? " has" : "s have"} no position.
                            </p>
                            <ul className="mt-2 space-y-2">
                              {invalidAssignments.map((item) => {
                                const presentation = describeAdminJudgeAssignment(
                                  item.judge,
                                  item.assignment
                                );
                                return (
                                  <li
                                    key={item.assignment.id}
                                    className="flex items-center justify-between gap-3"
                                  >
                                    <span>{item.judge.name}</span>
                                    {presentation.canRemove ? (
                                      <button
                                        type="button"
                                        onClick={(event) =>
                                          openConfirmation(
                                            {
                                              kind: "REMOVE_ASSIGNMENT",
                                              judge: item.judge,
                                              assignment: item.assignment,
                                            },
                                            event.currentTarget
                                          )
                                        }
                                        className="min-h-11 rounded-md border border-red-700 px-3 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-800 sm:min-h-0"
                                      >
                                        Remove invalid assignment
                                      </button>
                                    ) : presentation.needsBallotReview ? (
                                      <Link
                                        href={`/ballot-review?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
                                        className="font-semibold text-[#0727bd] underline underline-offset-4"
                                      >
                                        Open Ballot Review
                                      </Link>
                                    ) : (
                                      <span
                                        className={`text-xs font-medium ${
                                          presentation.label ===
                                          "Submitted · counted"
                                            ? "text-[#0727bd]"
                                            : "text-neutral-700"
                                        }`}
                                      >
                                        {presentation.label}
                                      </span>
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}

          {directoryState.kind === "LOADING" ||
          directoryState.kind === "IDLE" ? (
            <p role="status" className="py-16 text-center text-sm font-medium">
              Loading Judge directory...
            </p>
          ) : directoryState.kind === "UNAVAILABLE" ? (
            <section className="py-14">
              <h2 className="text-2xl font-semibold">Judge directory unavailable</h2>
              <p className="mt-3 max-w-xl text-sm leading-6 text-neutral-600">
                TrialTab could not load current Judge access and assignment data.
              </p>
              <button
                type="button"
                onClick={() => void loadDirectory(selectedTournament.id)}
                className="mt-5 text-sm font-semibold text-[#0727bd] underline"
              >
                Try again
              </button>
            </section>
          ) : readyJudges.length === 0 ? (
            <section className="py-16">
              <h2 className="text-2xl font-semibold">No Judges yet</h2>
              <p className="mt-3 max-w-xl text-sm leading-6 text-neutral-600">
                Invite the first Judge when the tournament roster is ready.
              </p>
              {!createOpen ? (
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="mt-5 text-sm font-semibold text-[#0727bd] underline"
                >
                  Invite the first Judge
                </button>
              ) : null}
            </section>
          ) : (
            <section className="mt-8" aria-labelledby="judge-directory-title">
              <div className="flex flex-col gap-4 border-b border-black pb-4 lg:flex-row lg:items-end lg:justify-between">
                <div>
                  <h2 id="judge-directory-title" className="text-2xl font-semibold">
                    Judge directory
                  </h2>
                  <p className="mt-1 text-sm text-neutral-600">
                    {readyJudges.length} total · {activeJudges.length} active · {readyJudges.filter((judge) => judge.accessStatus === "PENDING").length} pending · {readyJudges.filter(adminJudgeNeedsAttention).length} need attention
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
                      onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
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
              <div className="divide-y divide-neutral-300">
                {filteredJudges.length === 0 ? (
                  <p className="py-10 text-sm text-neutral-600">
                    No Judges match this search and status filter.
                  </p>
                ) : null}
                {filteredJudges.map((judge) => {
                  const invitationPending = judge.identityStatus === "PENDING";
                  const canRevokeInvitation =
                    invitationPending &&
                    ["PENDING", "ACCEPTED", "DELIVERED"].includes(
                      judge.invitationStatus
                    );
                  return (
                    <article
                      key={judge.id}
                      id={judgeRowId(judge.id)}
                      tabIndex={-1}
                      className="grid gap-6 py-6 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd] lg:grid-cols-[minmax(12rem,0.8fr)_minmax(15rem,1fr)_minmax(16rem,1.2fr)]"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-3">
                          <h3 className="text-lg font-semibold">{judge.name}</h3>
                          <span
                            className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${statusClass(judge)}`}
                          >
                            {judgeStatusLabel(judge)}
                          </span>
                        </div>
                        <div className="mt-4 flex flex-wrap gap-3 text-sm font-semibold">
                          {judge.identityStatus === "LEGACY_ONLY" ? (
                            <button
                              type="button"
                              onClick={() => {
                                setExistingInviteJudgeId(judge.id);
                                setExistingInviteEmail(
                                  judge.legacyContactEmail ?? ""
                                );
                              }}
                              className="text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                            >
                              Invite
                            </button>
                          ) : null}
                          {invitationPending && judge.invitationStatus === "NOT_SENT" ? (
                            <button
                              type="button"
                              onClick={() => void sendInvitation(judge)}
                              disabled={busyAction === judge.id}
                              className="min-h-11 text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:text-neutral-400 sm:min-h-0"
                            >
                              Send invitation
                            </button>
                          ) : null}
                          {invitationPending &&
                          judge.invitationStatus !== "NOT_SENT" &&
                          judge.invitationStatus !== "CONFLICT" ? (
                            <button
                              type="button"
                              onClick={() => void resendInvitation(judge)}
                              disabled={busyAction === judge.id}
                              className="min-h-11 text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:text-neutral-400 sm:min-h-0"
                            >
                              Resend invitation
                            </button>
                          ) : null}
                          {canRevokeInvitation ? (
                            <button
                              type="button"
                              onClick={(event) =>
                                openConfirmation(
                                  { kind: "REVOKE_INVITATION", judge },
                                  event.currentTarget
                                )
                              }
                              className="min-h-11 text-red-800 underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-800 sm:min-h-0"
                            >
                              Revoke invitation
                            </button>
                          ) : null}
                          {judge.accessStatus === "ACTIVE" ? (
                            <button
                              type="button"
                              onClick={(event) =>
                                openConfirmation(
                                  { kind: "REVOKE_ACCESS", judge },
                                  event.currentTarget
                                )
                              }
                              className="min-h-11 text-red-800 underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-800 sm:min-h-0"
                            >
                              Revoke access
                            </button>
                          ) : null}
                          {judge.accessStatus === "REVOKED" ? (
                            <button
                              type="button"
                              onClick={(event) =>
                                openConfirmation(
                                  { kind: "RESTORE_ACCESS", judge },
                                  event.currentTarget
                                )
                              }
                              className="min-h-11 text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] sm:min-h-0"
                            >
                              Restore access
                            </button>
                          ) : null}
                        </div>
                        {existingInviteJudgeId === judge.id ? (
                          <form
                            onSubmit={(event) =>
                              void inviteExistingJudge(event, judge)
                            }
                            className="mt-4 space-y-3 border-l-2 border-[#0727bd] pl-4"
                          >
                            <label className="block text-sm font-medium">
                              Invitation email
                              <input
                                ref={existingEmailInput}
                                type="email"
                                required
                                maxLength={254}
                                value={existingInviteEmail}
                                onChange={(event) =>
                                  setExistingInviteEmail(event.target.value)
                                }
                                className="mt-2 min-h-10 w-full rounded-md border border-neutral-400 px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                              />
                              <span className="mt-2 block text-xs font-normal leading-5 text-neutral-600">
                                The Judge must verify the invitation email address
                                before claiming access.
                              </span>
                            </label>
                            <div className="flex gap-3">
                              <button
                                type="submit"
                                disabled={busyAction === judge.id}
                                className="text-sm font-semibold text-[#0727bd] underline"
                              >
                                Send invitation
                              </button>
                              <button
                                type="button"
                                onClick={() => setExistingInviteJudgeId(null)}
                                className="text-sm font-semibold underline"
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        ) : null}
                        {notice?.target === `judge:${judge.id}` ? (
                          <div className="mt-4">
                            <NoticeMessage notice={notice} />
                          </div>
                        ) : null}
                      </div>

                      <dl className="space-y-3 text-sm">
                        {judge.verifiedAccountEmail ? (
                          <div>
                            <dt className="text-neutral-500">Verified account email</dt>
                            <dd className="mt-1 break-all font-medium">
                              {judge.verifiedAccountEmail}
                            </dd>
                          </div>
                        ) : null}
                        {judge.identityContactEmail ? (
                          <div>
                            <dt className="text-neutral-500">Invitation email</dt>
                            <dd className="mt-1 break-all font-medium">
                              {judge.identityContactEmail}
                            </dd>
                          </div>
                        ) : null}
                        {judge.legacyContactEmail ? (
                          <div>
                            <dt className="text-neutral-500">
                              Contact email · not verified
                            </dt>
                            <dd className="mt-1 break-all font-medium">
                              {judge.legacyContactEmail}
                            </dd>
                          </div>
                        ) : null}
                        {!judge.verifiedAccountEmail &&
                        !judge.identityContactEmail &&
                        !judge.legacyContactEmail ? (
                          <div>
                            <dt className="text-neutral-500">Contact</dt>
                            <dd className="mt-1">No email available</dd>
                          </div>
                        ) : null}
                      </dl>

                      <div>
                        <h4 className="text-sm font-semibold">Assignments</h4>
                        {judge.assignments.length === 0 ? (
                          <p className="mt-2 text-sm text-neutral-600">
                            No Pairings assigned.
                          </p>
                        ) : (
                          <ul className="mt-2 divide-y divide-neutral-200 border-y border-neutral-200">
                            {judge.assignments.map((assignment) => (
                              <li
                                key={assignment.id}
                                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"
                              >
                                <span>
                                  Round {assignment.roundNumber}
                                  {assignment.room ? ` · ${assignment.room}` : ""}
                                </span>
                                <span className="font-medium">
                                  {assignment.position === "PRESIDING"
                                    ? "Presiding"
                                    : assignment.position === "SCORING"
                                      ? "Scoring"
                                      : "Position not set"}
                                  {` · ${describeAdminJudgeAssignment(judge, assignment).label}`}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}

          <dialog
            ref={dialogRef}
            aria-labelledby="judge-confirmation-title"
            onCancel={(event) => {
              if (busyAction) {
                event.preventDefault();
                return;
              }
              dismissConfirmation();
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
                      : confirmation.kind === "REMOVE_ASSIGNMENT"
                        ? "Remove this assignment?"
                        : confirmation.kind === "REACTIVATE_ASSIGNMENT"
                          ? "Reactivate this assignment?"
                        : "Revoke invitation?"}
                </h2>
                <p className="mt-3 text-sm leading-6 text-neutral-700">
                  {confirmation.kind === "REVOKE_ACCESS"
                    ? `${confirmation.judge.name} will immediately lose tournament access. Existing assignments will remain visible and require separate review. Historical Ballots, scores, comments, and revisions will remain unchanged.`
                    : confirmation.kind === "RESTORE_ACCESS"
                      ? `${confirmation.judge.name} will regain Judge access to this tournament. Existing assignments will not be changed or reactivated automatically.`
                      : confirmation.kind === "REMOVE_ASSIGNMENT"
                        ? `${confirmation.judge.name} will no longer be assigned to this Pairing. This is allowed only before any Ballot activity and does not affect other positions.`
                        : confirmation.kind === "REACTIVATE_ASSIGNMENT"
                          ? `${confirmation.judge.name} will regain this exact Pairing position. Existing Draft scores, comments, ownership, and revisions will remain unchanged. Other assignments will not be restored.`
                        : `${confirmation.judge.name} will no longer be able to use the current invitation.`}
                </p>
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
                    disabled={Boolean(busyAction)}
                    className="min-h-11 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void confirmAction()}
                    disabled={
                      Boolean(busyAction) ||
                      (confirmation.kind === "REVOKE_INVITATION" &&
                        revocationReason.trim().length === 0)
                    }
                    className={`min-h-11 rounded-md px-4 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:bg-neutral-500 ${
                      confirmation.kind === "RESTORE_ACCESS" ||
                      confirmation.kind === "REACTIVATE_ASSIGNMENT"
                        ? "bg-[#0727bd] hover:bg-[#061f94] focus-visible:outline-[#0727bd]"
                        : "bg-red-800 hover:bg-red-900 focus-visible:outline-red-800"
                    }`}
                  >
                    {busyAction
                      ? "Working..."
                      : confirmation.kind === "RESTORE_ACCESS"
                        ? "Restore access"
                        : confirmation.kind === "REACTIVATE_ASSIGNMENT"
                          ? "Reactivate assignment"
                        : confirmation.kind === "REMOVE_ASSIGNMENT"
                          ? "Remove assignment"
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
