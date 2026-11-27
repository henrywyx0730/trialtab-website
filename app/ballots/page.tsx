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
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import {
  correctAdminPaperBallot,
  createAdminPaperBallot,
  loadAdminBallotPairings,
  loadAdminBallotTeamMembers,
  loadAdminEditableBallot,
  updateAdminPairingAllLoss,
  type AdminBallotAward,
  type AdminBallotContent,
  type AdminBallotMutationResult,
  type AdminBallotPairing,
  type AdminBallotTeamMember,
  type AdminEditableBallot,
} from "@/lib/authorization/admin-ballot-entry-client";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import {
  buildAwardFields,
  buildScoreFields,
  calculateBallotPreview,
  type AwardField,
  type ScoreField,
} from "@/lib/ballots/judge-ballot-portal";
import { acceptedScoreInput, SCORE_INPUT_ATTRIBUTES } from "@/lib/ballots/score-input";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type WorkspaceState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; pairings: readonly AdminBallotPairing[] }>;
type MembersState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{
      kind: "READY";
      prosecution: readonly AdminBallotTeamMember[];
      defense: readonly AdminBallotTeamMember[];
    }>;
type Notice = Readonly<{ kind: "SUCCESS" | "ERROR"; text: string }>;
type JudgeOption = Readonly<{
  role: "Presiding" | "Scoring";
  name: string;
  label: string;
}>;

const manualJudgeSelection = "__manual__";

function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function scoringFormat(format: string): "4v4" | "6v6" | null {
  return format === "4v4" || format === "6v6" ? format : null;
}

function teamLabel(team: AdminBallotPairing["prosecutionTeam"]) {
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

function splitJudgeNames(value: string | null | undefined) {
  return (value || "")
    .split(/[,，;\r\n/]+/)
    .map((name) => name.trim())
    .filter(Boolean);
}

function buildJudgeOptions(pairing: AdminBallotPairing | undefined) {
  if (!pairing) return [];
  const seenNames = new Set<string>();
  const options: JudgeOption[] = [];
  const addOption = (role: JudgeOption["role"], name: string) => {
    const key = name.toLocaleLowerCase();
    if (seenNames.has(key)) return;
    seenNames.add(key);
    options.push({ role, name, label: `${role}: ${name}` });
  };
  splitJudgeNames(pairing.presidingJudgeName).forEach((name) =>
    addOption("Presiding", name)
  );
  splitJudgeNames(pairing.scoringJudgeNames).forEach((name) =>
    addOption("Scoring", name)
  );
  return options;
}

function displayStudentName(name: string) {
  return name
    .replace(/^\d{3}-/, "")
    .replace(/\s+(Attorney|Witness)$/i, "");
}

function sideName(side: "P" | "D") {
  return side === "P" ? "Prosecution" : "Defense";
}

function resultLabel(preview: ReturnType<typeof calculateBallotPreview>) {
  if (preview.winner === "TIE") return "Tie · 0.5 ballot wins each";
  return `${sideName(preview.winner)} wins`;
}

function mutationMessage(
  result: Exclude<AdminBallotMutationResult, { kind: "SUCCESS" }>
) {
  if (result.kind === "CONFLICT") {
    if (result.error === "DUPLICATE_JUDGE_BALLOT") {
      return "This pairing already has a submitted ballot from this Judge, so this one was not saved. It may already have been entered. Check Ballot Review, and correct that ballot if it needs changes.";
    }
    return result.error === "CONCURRENT_MODIFICATION"
      ? "This ballot changed after you opened it. Reload before correcting it."
      : "This ballot could not be submitted because its current state changed.";
  }
  if (result.kind === "INVALID") {
    return "Review every score and award nomination, then try again.";
  }
  if (result.kind === "UNAVAILABLE") {
    // The connection can fail after the server saved the ballot, so never say
    // it was not saved: a blind retry would enter it twice.
    return "TrialTab could not confirm whether this ballot was saved. Check Ballot Review for this pairing before submitting it again.";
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
          <p className="mt-4 text-sm font-medium">Loading Ballot Entry...</p>
        </div>
      </section>
    );
  }

  const anonymous = state.kind === "ANONYMOUS";
  const unavailable = state.kind === "UNAVAILABLE";
  const empty = state.kind === "EMPTY";
  return (
    <section className="flex min-h-[65vh] items-center py-16">
      <div className="max-w-xl border-l-4 border-black pl-6">
        <h1 className="text-3xl font-semibold">
          {anonymous
            ? "Sign in to continue"
            : unavailable
              ? "Ballot Entry unavailable"
              : empty
                ? "No tournaments available"
                : "Admin access required"}
        </h1>
        <p className="mt-4 leading-7 text-neutral-700">
          {anonymous
            ? "Paper-ballot entry requires a current TrialTab Session."
            : unavailable
              ? "TrialTab could not verify the current Session and tournament access. No cached authority was used."
              : empty
                ? "Your account does not currently have an available tournament."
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

function ScoreInput({
  field,
  witnessSide,
  disabled,
  onChange,
}: Readonly<{
  field: ScoreField;
  witnessSide?: "P" | "D";
  disabled: boolean;
  onChange: (key: string, field: "value" | "comment", value: string) => void;
}>) {
  const witnessContext = witnessSide
    ? ` for ${sideName(witnessSide)} Witness ${field.slot}`
    : "";
  const inputId = `score-${field.key.replaceAll(":", "-")}`;
  const commentId = `${inputId}-comment`;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(8rem,12rem)] items-start gap-3 py-3">
      <label htmlFor={inputId} className="min-w-0 text-sm font-medium">
        <span className="block">{field.label}</span>
        {witnessSide && field.side !== witnessSide ? (
          <span className="mt-0.5 block text-xs font-normal text-neutral-500">
            {sideName(field.side)} score
          </span>
        ) : null}
      </label>
      <input
        id={inputId}
        aria-label={`${sideName(field.side)} ${field.label} score${witnessContext}`}
        {...SCORE_INPUT_ATTRIBUTES}
        required
        value={field.value}
        disabled={disabled}
        data-score-key={field.key}
        onChange={(event) => {
          const value = acceptedScoreInput(event.target.value);
          if (value !== null) onChange(field.key, "value", value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const inputs = Array.from(
            document.querySelectorAll<HTMLInputElement>("input[data-score-key]")
          );
          const index = inputs.indexOf(event.currentTarget);
          const next = inputs[index + 1];
          next?.focus();
          next?.select();
        }}
        placeholder="0–10"
        className="ml-auto block min-h-11 w-20 rounded-md border border-neutral-400 bg-white px-3 text-center text-lg font-semibold tabular-nums focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100 disabled:text-neutral-500"
      />
      <div className="col-start-2">
        <label
          htmlFor={commentId}
          className="mb-1 block text-xs font-medium text-neutral-600"
        >
          Comments
        </label>
        <textarea
          id={commentId}
          aria-label={`${sideName(field.side)} ${field.label} comments${witnessContext}`}
          rows={2}
          value={field.comment}
          disabled={disabled}
          data-score-comment-key={field.key}
          onChange={(event) =>
            onChange(field.key, "comment", event.target.value)
          }
          placeholder="Optional"
          className="min-h-16 w-full resize-y rounded-md border border-neutral-400 bg-white px-2.5 py-2 text-sm leading-5 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100 disabled:text-neutral-500"
        />
      </div>
    </div>
  );
}

function TeamScoreSheet({
  side,
  pairing,
  format,
  fields,
  total,
  disabled,
  onChange,
}: Readonly<{
  side: "P" | "D";
  pairing: AdminBallotPairing;
  format: "4v4" | "6v6";
  fields: readonly ScoreField[];
  total: number;
  disabled: boolean;
  onChange: (key: string, field: "value" | "comment", value: string) => void;
}>) {
  const team = side === "P" ? pairing.prosecutionTeam : pairing.defenseTeam;
  const field = (category: string, slot: number | null, fieldSide = side) =>
    fields.find(
      (item) =>
        item.side === fieldSide &&
        item.category === category &&
        item.slot === slot
    );
  const witnessCount = format === "4v4" ? 2 : 3;

  return (
    <section
      aria-labelledby={`${side}-team-score-heading`}
      className={`border-t-4 py-5 ${
        side === "P" ? "border-[#0727bd]" : "border-black"
      }`}
    >
      <div className="flex items-start justify-between gap-4 border-b border-neutral-300 pb-4">
        <div>
          <p className="text-sm font-medium text-neutral-600">
            {side === "P" ? "P Team · Prosecution" : "D Team · Defense"}
          </p>
          <h2
            id={`${side}-team-score-heading`}
            className="mt-1 text-xl font-semibold"
          >
            {teamLabel(team)}
          </h2>
        </div>
        <div className="text-right">
          <p className="text-xs text-neutral-600">Total</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums">{total}</p>
        </div>
      </div>

      <div className="divide-y divide-neutral-300">
        {field("opening", null) ? (
          <ScoreInput
            field={field("opening", null)!}
            disabled={disabled}
            onChange={onChange}
          />
        ) : null}
        {Array.from({ length: witnessCount }, (_, index) => index + 1).map(
          (slot) => {
            const opposite = side === "P" ? "D" : "P";
            const witnessFields = [
              field("direct_exam", slot),
              field("witness_direct", slot),
              field("cross_exam", slot, opposite),
              field("witness_cross", slot),
            ].filter((item): item is ScoreField => Boolean(item));
            return (
              <fieldset key={slot} className="py-4">
                <legend className="text-sm font-semibold">
                  {sideName(side)} Witness {slot}
                </legend>
                <div className="mt-1 divide-y divide-neutral-200">
                  {witnessFields.map((item) => (
                    <ScoreInput
                      key={item.key}
                      field={item}
                      witnessSide={side}
                      disabled={disabled}
                      onChange={onChange}
                    />
                  ))}
                </div>
              </fieldset>
            );
          }
        )}
        {field("closing", null) ? (
          <ScoreInput
            field={field("closing", null)!}
            disabled={disabled}
            onChange={onChange}
          />
        ) : null}
      </div>
    </section>
  );
}

function AwardSection({
  awards,
  members,
  disabled,
  onChange,
}: Readonly<{
  awards: readonly AwardField[];
  members: MembersState;
  disabled: boolean;
  onChange: (
    key: string,
    field: "studentName" | "side",
    value: string
  ) => void;
}>) {
  const allMembers =
    members.kind === "READY"
      ? [
          ...members.prosecution.map((member) => ({
            ...member,
            side: "P" as const,
          })),
          ...members.defense.map((member) => ({
            ...member,
            side: "D" as const,
          })),
        ]
      : [];

  function optionsFor(award: AwardField) {
    const role = award.category === "attorney" ? "Attorney" : "Witness";
    const usedNames = new Set(
      awards
        .filter(
          (item) =>
            item.category === award.category &&
            item.key !== award.key &&
            item.studentName
        )
        .map((item) => item.studentName)
    );
    return allMembers.filter(
      (member) =>
        (!award.side || member.side === award.side) &&
        !usedNames.has(member.name) &&
        (member.preferredRole === role ||
          member.preferredRole === "Both" ||
          !member.preferredRole)
    );
  }

  return (
    <section
      aria-labelledby="awards-heading"
      className="border-t border-neutral-300 pt-8"
    >
      <div className="max-w-2xl">
        <h2 id="awards-heading" className="text-2xl font-semibold">
          Individual awards
        </h2>
        <p className="mt-2 text-sm leading-6 text-neutral-600">
          Optional. Enter the ranked attorney and witness nominations recorded
          on the paper ballot. Rank 1 is highest.
        </p>
      </div>

      {members.kind === "UNAVAILABLE" ? (
        <p className="mt-4 border-l-4 border-red-700 pl-4 text-sm text-red-800">
          Team rosters are unavailable. Ballot scores can still be entered, but
          award nominations cannot be selected safely.
        </p>
      ) : null}

      <div className="mt-6 grid gap-x-10 gap-y-8 lg:grid-cols-2">
        {(["attorney", "witness"] as const).map((category) => (
          <fieldset key={category}>
            <legend className="text-lg font-semibold">
              {category === "attorney"
                ? "Outstanding attorneys"
                : "Outstanding witnesses"}
            </legend>
            <div className="mt-3 divide-y divide-neutral-300 border-y border-neutral-300">
              {awards
                .filter((award) => award.category === category)
                .map((award) => {
                  const options = optionsFor(award);
                  const hasSelected = options.some(
                    (member) => member.name === award.studentName
                  );
                  return (
                    <div
                      key={award.key}
                      className="grid gap-3 py-3 sm:grid-cols-[4.5rem_6rem_minmax(0,1fr)] sm:items-center"
                    >
                      <span className="text-sm font-semibold">
                        Rank {award.rank}
                      </span>
                      <label className="block">
                        <span className="sr-only">
                          {category} rank {award.rank} side
                        </span>
                        <select
                          value={award.side}
                          disabled={disabled || members.kind !== "READY"}
                          onChange={(event) =>
                            onChange(award.key, "side", event.target.value)
                          }
                          className="min-h-11 w-full rounded-md border border-neutral-400 bg-white px-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100"
                        >
                          <option value="">Side</option>
                          <option value="P">P</option>
                          <option value="D">D</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="sr-only">
                          {category} rank {award.rank} student
                        </span>
                        <select
                          value={award.studentName}
                          disabled={disabled || members.kind !== "READY"}
                          onChange={(event) =>
                            onChange(
                              award.key,
                              "studentName",
                              event.target.value
                            )
                          }
                          className="min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100"
                        >
                          <option value="">Select student</option>
                          {award.studentName && !hasSelected ? (
                            <option value={award.studentName}>
                              {displayStudentName(award.studentName)}
                            </option>
                          ) : null}
                          {options.map((member) => (
                            <option key={member.id} value={member.name}>
                              {displayStudentName(member.name)} · {member.side}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  );
                })}
            </div>
          </fieldset>
        ))}
      </div>
    </section>
  );
}

function PaperSubmissionConfirmation(props: Readonly<{
  tournament: AdminTournament;
  pairing: AdminBallotPairing;
  judgeName: string;
  preview: ReturnType<typeof calculateBallotPreview>;
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [reconciled, setReconciled] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    cancelButton.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="paper-ballot-confirmation-title"
      onCancel={(event) => {
        if (props.submitting) {
          event.preventDefault();
          return;
        }
        props.onCancel();
      }}
      className="m-auto w-[min(94vw,38rem)] rounded-md border border-black bg-white p-0 text-black shadow-2xl backdrop:bg-black/45"
    >
      <div className="p-6">
        <h2
          id="paper-ballot-confirmation-title"
          className="text-2xl font-semibold"
        >
          Submit committed paper Ballot?
        </h2>
        <p className="mt-3 border-l-4 border-red-700 pl-4 text-sm font-medium leading-6 text-red-800">
          Submission creates a committed scoring record that cannot currently
          be removed through the TrialTab interface.
        </p>
        <dl className="mt-5 grid gap-3 border-y border-neutral-300 py-4 text-sm sm:grid-cols-2">
          <div className="sm:col-span-2">
            <dt className="text-neutral-600">Tournament</dt>
            <dd className="font-semibold">{props.tournament.name}</dd>
          </div>
          <div>
            <dt className="text-neutral-600">Round and room</dt>
            <dd className="font-semibold">
              Round {props.pairing.roundNumber} · {props.pairing.room || "Room not assigned"}
            </dd>
          </div>
          <div>
            <dt className="text-neutral-600">Judge metadata</dt>
            <dd className="font-semibold">{props.judgeName}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-neutral-600">Pairing</dt>
            <dd className="font-semibold">
              P {teamLabel(props.pairing.prosecutionTeam)} vs D {teamLabel(props.pairing.defenseTeam)}
            </dd>
          </div>
          <div>
            <dt className="text-neutral-600">P total</dt>
            <dd className="font-semibold">{props.preview.prosecutionTotal}</dd>
          </div>
          <div>
            <dt className="text-neutral-600">D total</dt>
            <dd className="font-semibold">{props.preview.defenseTotal}</dd>
          </div>
        </dl>
        <label className="mt-5 flex items-start gap-3 text-sm leading-6">
          <input
            type="checkbox"
            checked={reconciled}
            onChange={(event) => setReconciled(event.target.checked)}
            className="mt-1 h-5 w-5 shrink-0 accent-[#0727bd]"
          />
          <span>
            A second person independently checked the tournament, pairing,
            Judge metadata, and Ballot Review and found no submitted online or
            paper Ballot that would duplicate this scoring position.
          </span>
        </label>
        {props.error ? (
          <p role="alert" className="mt-4 border-l-4 border-red-700 pl-3 text-sm font-medium text-red-800">
            {props.error}
          </p>
        ) : null}
        <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button
            ref={cancelButton}
            type="button"
            onClick={props.onCancel}
            disabled={props.submitting}
            className="min-h-11 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
          >
            Continue reviewing
          </button>
          <button
            type="button"
            onClick={props.onConfirm}
            disabled={props.submitting || !reconciled}
            className="min-h-11 rounded-md bg-red-800 px-4 py-2 text-sm font-semibold text-white hover:bg-red-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-800 disabled:cursor-not-allowed disabled:bg-neutral-500"
          >
            {props.submitting ? "Submitting..." : "Submit committed paper Ballot"}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export default function BallotsPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [workspaceState, setWorkspaceState] = useState<WorkspaceState>({
    kind: "IDLE",
  });
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [membersState, setMembersState] = useState<MembersState>({
    kind: "IDLE",
  });
  const [judgeSelection, setJudgeSelection] = useState("");
  const [judgeName, setJudgeName] = useState("");
  const [scores, setScores] = useState<readonly ScoreField[]>([]);
  const [awards, setAwards] = useState<readonly AwardField[]>(
    buildAwardFields()
  );
  const [editBallotId, setEditBallotId] = useState("");
  const [editBallot, setEditBallot] = useState<AdminEditableBallot | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const [dirty, setDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [allLossSaving, setAllLossSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pendingPaperContent, setPendingPaperContent] =
    useState<AdminBallotContent | null>(null);
  const [paperConfirmationError, setPaperConfirmationError] = useState<
    string | null
  >(null);
  const allowUnloadRef = useRef(false);
  const workspaceRequestId = useRef(0);
  const membersRequestId = useRef(0);
  const submissionInFlight = useRef(false);
  const editContextApplied = useRef(false);
  const paperSubmitButton = useRef<HTMLButtonElement>(null);

  const selectedTournament = useMemo(
    () =>
      pageState.kind === "AUTHORIZED"
        ? pageState.tournaments.find(
            (tournament) => tournament.id === selectedTournamentId
          )
        : undefined,
    [pageState, selectedTournamentId]
  );
  const pairings = useMemo(
    () => (workspaceState.kind === "READY" ? workspaceState.pairings : []),
    [workspaceState]
  );
  const selectedPairing = useMemo(
    () => pairings.find((pairing) => pairing.id === selectedPairingId),
    [pairings, selectedPairingId]
  );
  const format = selectedTournament
    ? scoringFormat(selectedTournament.format)
    : null;
  const judgeOptions = useMemo(
    () => buildJudgeOptions(selectedPairing),
    [selectedPairing]
  );
  const preview = useMemo(() => calculateBallotPreview(scores), [scores]);
  const correctionLocked = editBallot?.lifecycleStatus === "REOPENED";

  const applyPairingEditor = useCallback(
    (
      pairing: AdminBallotPairing,
      selectedFormat: "4v4" | "6v6",
      ballot?: AdminEditableBallot
    ) => {
      const options = buildJudgeOptions(pairing);
      setSelectedPairingId(pairing.id);
      setMembersState({ kind: "LOADING" });
      setScores(
        buildScoreFields(selectedFormat, ballot?.scores)
      );
      setAwards(buildAwardFields(ballot?.awardNominations));
      if (ballot) {
        const assigned = options.some((option) => option.name === ballot.judgeName);
        setJudgeSelection(assigned ? ballot.judgeName : manualJudgeSelection);
        setJudgeName(ballot.judgeName);
      } else if (options.length > 0) {
        setJudgeSelection(options[0].name);
        setJudgeName(options[0].name);
      } else {
        setJudgeSelection(manualJudgeSelection);
        setJudgeName("");
      }
      setCorrectionReason("");
      setDirty(false);
      setNotice(null);
      setPendingPaperContent(null);
      setPaperConfirmationError(null);
    },
    []
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      const dashboard = await loadAdminDashboard();
      if (!active) return;
      if (dashboard.kind !== "AUTHORIZED") {
        setPageState(dashboard);
        return;
      }

      const params = new URLSearchParams(window.location.search);
      const ballotId = params.get("editBallotId") || "";
      if (ballotId) {
        const ballotResult = await loadAdminEditableBallot(ballotId);
        if (!active) return;
        if (ballotResult.kind === "ANONYMOUS") {
          setPageState({ kind: "ANONYMOUS" });
          return;
        }
        if (ballotResult.kind === "FORBIDDEN") {
          setPageState({ kind: "FORBIDDEN" });
          return;
        }
        if (ballotResult.kind !== "SUCCESS") {
          setPageState({ kind: "UNAVAILABLE" });
          return;
        }
        if (
          !dashboard.tournaments.some(
            (tournament) =>
              tournament.id === ballotResult.ballot.pairing.tournamentId
          )
        ) {
          setPageState({ kind: "FORBIDDEN" });
          return;
        }
        setEditBallotId(ballotId);
        setEditBallot(ballotResult.ballot);
        setSelectedTournamentId(ballotResult.ballot.pairing.tournamentId);
        setPageState(dashboard);
        return;
      }

      const requestedId = params.get("tournamentId");
      const selected = selectAuthorizedAdminTournament(
        dashboard.tournaments,
        requestedId,
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      setSelectedTournamentId(selected.id);
      rememberTournament(selected);
      setPageState(dashboard);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedTournamentId) return;
    const requestId = workspaceRequestId.current + 1;
    workspaceRequestId.current = requestId;
    void loadAdminBallotPairings(selectedTournamentId).then((result) => {
      if (workspaceRequestId.current !== requestId) return;
      if (result.kind === "ANONYMOUS") {
        setPageState({ kind: "ANONYMOUS" });
        return;
      }
      if (result.kind === "FORBIDDEN") {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      if (result.kind !== "SUCCESS") {
        setWorkspaceState({ kind: "UNAVAILABLE" });
        return;
      }
      setWorkspaceState({ kind: "READY", pairings: result.pairings });

      if (
        editBallot &&
        editBallot.pairing.tournamentId === selectedTournamentId &&
        !editContextApplied.current
      ) {
        const pairing = result.pairings.find(
          (item) => item.id === editBallot.pairingId
        );
        const selectedFormat = selectedTournament
          ? scoringFormat(selectedTournament.format)
          : null;
        if (!pairing || !selectedFormat) {
          setWorkspaceState({ kind: "UNAVAILABLE" });
          return;
        }
        applyPairingEditor(pairing, selectedFormat, editBallot);
        editContextApplied.current = true;
      }
    });
  }, [
    applyPairingEditor,
    editBallot,
    selectedTournament,
    selectedTournamentId,
  ]);

  useEffect(() => {
    if (!selectedPairing) return;
    const requestId = membersRequestId.current + 1;
    membersRequestId.current = requestId;
    void Promise.all([
      loadAdminBallotTeamMembers(selectedPairing.prosecutionId),
      loadAdminBallotTeamMembers(selectedPairing.defenseId),
    ]).then(([prosecution, defense]) => {
      if (membersRequestId.current !== requestId) return;
      if (
        prosecution.kind === "ANONYMOUS" ||
        defense.kind === "ANONYMOUS"
      ) {
        setPageState({ kind: "ANONYMOUS" });
        return;
      }
      if (
        prosecution.kind === "FORBIDDEN" ||
        defense.kind === "FORBIDDEN"
      ) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      if (prosecution.kind !== "SUCCESS" || defense.kind !== "SUCCESS") {
        setMembersState({ kind: "UNAVAILABLE" });
        return;
      }
      setMembersState({
        kind: "READY",
        prosecution: prosecution.members,
        defense: defense.members,
      });
    });
  }, [selectedPairing]);

  useEffect(() => {
    if (!dirty) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      if (allowUnloadRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [dirty]);

  function resetEditor() {
    setSelectedPairingId("");
    setMembersState({ kind: "IDLE" });
    setScores([]);
    setAwards(buildAwardFields());
    setJudgeSelection("");
    setJudgeName("");
    setCorrectionReason("");
    setDirty(false);
    setNotice(null);
    setPendingPaperContent(null);
    setPaperConfirmationError(null);
  }

  function selectTournament(tournamentId: string) {
    if (tournamentId === selectedTournamentId || editBallotId) return;
    if (
      dirty &&
      !window.confirm(
        "You have unsaved ballot changes. Discard them and open another tournament?"
      )
    ) {
      return;
    }
    if (pageState.kind !== "AUTHORIZED") return;
    const tournament = pageState.tournaments.find(
      (item) => item.id === tournamentId
    );
    if (!tournament) return;
    workspaceRequestId.current += 1;
    membersRequestId.current += 1;
    resetEditor();
    setWorkspaceState({ kind: "LOADING" });
    setSelectedTournamentId(tournament.id);
    rememberTournament(tournament);
  }

  function selectPairing(pairingId: string) {
    if (pairingId === selectedPairingId || editBallotId) return;
    if (
      dirty &&
      !window.confirm(
        "You have unsaved ballot changes. Discard them and open another pairing?"
      )
    ) {
      return;
    }
    const pairing = pairings.find((item) => item.id === pairingId);
    if (!pairing || !format) {
      resetEditor();
      return;
    }
    applyPairingEditor(pairing, format);
  }

  function updateScore(
    key: string,
    field: "value" | "comment",
    value: string
  ) {
    setScores((current) =>
      current.map((item) =>
        item.key === key ? { ...item, [field]: value } : item
      )
    );
    setDirty(true);
    setNotice(null);
  }

  function updateAward(
    key: string,
    field: "studentName" | "side",
    value: string
  ) {
    setAwards((current) =>
      current.map((award) => {
        if (award.key !== key) return award;
        if (field === "side") {
          return {
            ...award,
            side: value as AwardField["side"],
            studentName: "",
          };
        }
        const member =
          membersState.kind === "READY"
            ? [...membersState.prosecution, ...membersState.defense].find(
                (item) => item.name === value
              )
            : undefined;
        const side =
          membersState.kind === "READY" && member
            ? membersState.prosecution.some((item) => item.id === member.id)
              ? "P"
              : "D"
            : award.side;
        return { ...award, studentName: value, side };
      })
    );
    setDirty(true);
    setNotice(null);
  }

  async function updateAllLoss(checked: boolean) {
    if (!selectedPairing || allLossSaving) return;
    setAllLossSaving(true);
    setNotice(null);
    const result = await updateAdminPairingAllLoss(selectedPairing.id, checked);
    setAllLossSaving(false);
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    if (result.kind === "FORBIDDEN") {
      setPageState({ kind: "FORBIDDEN" });
      return;
    }
    if (result.kind !== "SUCCESS") {
      setNotice({ kind: "ERROR", text: "Courtroom All Loss was not changed." });
      return;
    }
    setWorkspaceState((current) =>
      current.kind === "READY"
        ? {
            ...current,
            pairings: current.pairings.map((pairing) =>
              pairing.id === selectedPairing.id
                ? {
                    ...pairing,
                    prosecutionAllLossPenalty: checked,
                    defenseAllLossPenalty: checked,
                  }
                : pairing
            ),
          }
        : current
    );
    setNotice({ kind: "SUCCESS", text: "Courtroom All Loss updated." });
  }

  function ballotContent() {
    const trimmedJudgeName = judgeName.trim();
    if (!trimmedJudgeName) {
      setNotice({ kind: "ERROR", text: "Enter the judge name." });
      return null;
    }
    if (!preview.complete) {
      setNotice({
        kind: "ERROR",
        text: "Complete every score with a whole number from 0 to 10.",
      });
      return null;
    }
    const awardNominations: AdminBallotAward[] = [];
    for (const award of awards) {
      const studentName = award.studentName.trim();
      if (!award.side && !studentName) continue;
      if (!award.side || !studentName) {
        setNotice({
          kind: "ERROR",
          text: "Complete both the side and student for each award nomination, or clear both fields.",
        });
        return null;
      }
      awardNominations.push({
        category: award.category,
        rank: award.rank,
        side: award.side,
        studentName: displayStudentName(studentName),
      });
    }
    return {
      judgeName: trimmedJudgeName,
      scores: scores.map((field) => ({
        side: field.side,
        category: field.category,
        slot: field.slot,
        value: Number(field.value),
        comment: field.comment.trim() || null,
      })),
      awardNominations,
    };
  }

  async function persistBallot(
    content: AdminBallotContent,
    confirmedPaperSubmission: boolean
  ) {
    if (submissionInFlight.current || !selectedPairing) return;
    submissionInFlight.current = true;
    setSubmitting(true);
    if (confirmedPaperSubmission) setPaperConfirmationError(null);
    else setNotice(null);
    const result = editBallotId
      ? await correctAdminPaperBallot({
          ballotId: editBallotId,
          expectedRevisionNumber: editBallot?.revisionNumber ?? 0,
          reason: correctionReason,
          content,
        })
      : await createAdminPaperBallot({
          pairingId: selectedPairing.id,
          content,
        });
    submissionInFlight.current = false;
    setSubmitting(false);

    if (result.kind === "ANONYMOUS") {
      setPendingPaperContent(null);
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    if (result.kind === "FORBIDDEN") {
      setPendingPaperContent(null);
      setPageState({ kind: "FORBIDDEN" });
      return;
    }
    if (result.kind !== "SUCCESS") {
      const text = mutationMessage(result);
      if (confirmedPaperSubmission) setPaperConfirmationError(text);
      else setNotice({ kind: "ERROR", text });
      return;
    }

    const summary = `${result.prosecutionTotal}–${result.defenseTotal}, differential ${result.margin}`;
    if (editBallotId) {
      setEditBallot(result.ballot);
      setCorrectionReason("");
      setDirty(false);
      setNotice({
        kind: "SUCCESS",
        text: `Ballot correction saved (${summary}).`,
      });
      return;
    }

    setPendingPaperContent(null);
    setPaperConfirmationError(null);
    applyPairingEditor(selectedPairing, format!);
    setNotice({
      kind: "SUCCESS",
      text: `Paper ballot submitted (${summary}).`,
    });
  }

  async function submitBallot(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submissionInFlight.current || !selectedPairing) return;
    if (correctionLocked) {
      setNotice({
        kind: "ERROR",
        text: "This ballot is reopened for its assigned Judge and cannot be corrected here.",
      });
      return;
    }
    if (editBallotId && !correctionReason.trim()) {
      setNotice({
        kind: "ERROR",
        text: "Enter a reason for this audited ballot correction.",
      });
      return;
    }
    const content = ballotContent();
    if (!content) return;
    if (!editBallotId) {
      setPaperConfirmationError(null);
      setPendingPaperContent(content);
      return;
    }
    await persistBallot(content, false);
  }

  function cancelPaperConfirmation() {
    if (submitting) return;
    setPendingPaperContent(null);
    setPaperConfirmationError(null);
    requestAnimationFrame(() => paperSubmitButton.current?.focus());
  }

  return (
    <TournamentOperationsShell
      navigation={navigation}
      onBeforeSignOut={() =>
        !dirty ||
        window.confirm(
          "You have unsaved ballot changes. Discard them and sign out?"
        )
      }
      onSignOutSuccess={() => {
        allowUnloadRef.current = true;
      }}
    >
      {pageState.kind !== "AUTHORIZED" || !selectedTournament ? (
        <AccessState state={pageState} />
      ) : (
        <div className="py-8 sm:py-10">
          <section>
            <Link
              href={homeLink.href}
              className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
            >
              ← {homeLink.backLabel}
            </Link>
            <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
              Ballot Entry
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
              Record one submitted paper ballot at a time, exactly as scored by
              the named judge.
            </p>
          </section>

          <section className="mt-7 grid gap-x-8 gap-y-4 border-y border-neutral-300 py-5 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_8rem] sm:items-end">
            <div>
              <p className="text-neutral-600">Tournament</p>
              {pageState.tournaments.length > 1 && !editBallotId ? (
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

          <section aria-labelledby="pairing-context-heading" className="mt-8">
            <div className="max-w-2xl">
              <h2 id="pairing-context-heading" className="text-2xl font-semibold">
                Pairing context
              </h2>
              <p className="mt-2 text-sm leading-6 text-neutral-600">
                Select the exact round and courtroom before entering the paper
                ballot.
              </p>
            </div>

            {workspaceState.kind === "LOADING" ||
            workspaceState.kind === "IDLE" ? (
              <div
                className="mt-5 border-y border-neutral-300 py-10 text-center"
                role="status"
              >
                <p className="text-sm font-medium">Loading pairings...</p>
              </div>
            ) : null}

            {workspaceState.kind === "UNAVAILABLE" ? (
              <div className="mt-5 border-y border-neutral-300 py-10 text-center">
                <h3 className="font-semibold">Pairings unavailable</h3>
                <p className="mt-2 text-sm text-neutral-600">
                  TrialTab could not load this tournament’s pairing context.
                </p>
              </div>
            ) : null}

            {workspaceState.kind === "READY" && pairings.length === 0 ? (
              <div className="mt-5 border-y border-neutral-300 py-12 text-center">
                <h3 className="text-lg font-semibold">No pairings available</h3>
                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-neutral-600">
                  Create a pairing before recording a paper ballot for this
                  tournament.
                </p>
                <Link
                  href="/pairings"
                  className="mt-5 inline-flex rounded-md border border-black px-4 py-2.5 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  Manage pairings
                </Link>
              </div>
            ) : null}

            {workspaceState.kind === "READY" && pairings.length > 0 ? (
              <div className="mt-5 max-w-3xl">
                <label
                  className="block text-sm font-medium"
                  htmlFor="pairing-select"
                >
                  Pairing
                </label>
                <select
                  id="pairing-select"
                  aria-label="Selected pairing"
                  value={selectedPairingId}
                  disabled={Boolean(editBallotId)}
                  onChange={(event) => selectPairing(event.target.value)}
                  className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100"
                >
                  <option value="">Select a pairing</option>
                  {pairings.map((pairing) => (
                    <option key={pairing.id} value={pairing.id}>
                      Round {pairing.roundNumber} · {pairing.room || "Room not assigned"} · P Team {pairing.prosecutionTeam.teamNumber} vs D Team {pairing.defenseTeam.teamNumber}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </section>

          {!selectedPairing &&
          workspaceState.kind === "READY" &&
          pairings.length > 0 ? (
            <section className="mt-8 border-y border-neutral-300 py-12 text-center">
              <h2 className="text-lg font-semibold">Choose a pairing to begin</h2>
              <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-neutral-600">
                The scoring form remains closed until its tournament, round,
                teams, and room are known.
              </p>
            </section>
          ) : null}

          {selectedPairing && format ? (
            <>
              <section className="mt-8 grid gap-5 border-y border-neutral-300 py-5 text-sm sm:grid-cols-2 lg:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)_12rem]">
                <div>
                  <p className="text-neutral-600">Round</p>
                  <p className="mt-1 font-semibold">
                    {selectedPairing.roundNumber}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-600">P Team</p>
                  <p className="mt-1 font-semibold">
                    {teamLabel(selectedPairing.prosecutionTeam)}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-600">D Team</p>
                  <p className="mt-1 font-semibold">
                    {teamLabel(selectedPairing.defenseTeam)}
                  </p>
                </div>
                <div>
                  <p className="text-neutral-600">Room</p>
                  <p className="mt-1 font-semibold">
                    {selectedPairing.room || "Not assigned"}
                  </p>
                </div>
              </section>

              {editBallotId ? (
                <div className="mt-6 border-l-4 border-[#0727bd] pl-4 text-sm leading-6">
                  <p className="font-semibold">Audited ballot correction</p>
                  <p className="text-neutral-600">
                    Revision {editBallot?.revisionNumber ?? "—"} remains in the
                    permanent history. A correction reason is required.
                  </p>
                </div>
              ) : null}

              <form onSubmit={submitBallot} className="mt-8 space-y-10">
                <section aria-labelledby="ballot-details-heading">
                  <h2
                    id="ballot-details-heading"
                    className="text-2xl font-semibold"
                  >
                    Ballot details
                  </h2>
                  <div className="mt-5 grid gap-x-10 gap-y-5 border-y border-neutral-300 py-5 lg:grid-cols-2">
                    <div>
                      <label
                        htmlFor="judge-name"
                        className="block text-sm font-medium"
                      >
                        Judge name on paper ballot
                      </label>
                      {judgeOptions.length > 0 ? (
                        <>
                          <select
                            id="judge-name"
                            value={judgeSelection}
                            disabled={correctionLocked}
                            onChange={(event) => {
                              const value = event.target.value;
                              setJudgeSelection(value);
                              setJudgeName(
                                value === manualJudgeSelection ? "" : value
                              );
                              setDirty(true);
                              setNotice(null);
                            }}
                            className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100"
                          >
                            {judgeOptions.map((option) => (
                              <option
                                key={`${option.role}-${option.name}`}
                                value={option.name}
                              >
                                {option.label}
                              </option>
                            ))}
                            <option value={manualJudgeSelection}>
                              Other / manual entry
                            </option>
                          </select>
                          {judgeSelection === manualJudgeSelection ? (
                            <input
                              aria-label="Manual judge name"
                              value={judgeName}
                              disabled={correctionLocked}
                              onChange={(event) => {
                                setJudgeName(event.target.value);
                                setDirty(true);
                                setNotice(null);
                              }}
                              placeholder="Enter the name exactly as written"
                              className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100"
                            />
                          ) : null}
                        </>
                      ) : (
                        <>
                          <input
                            id="judge-name"
                            value={judgeName}
                            disabled={correctionLocked}
                            onChange={(event) => {
                              setJudgeName(event.target.value);
                              setDirty(true);
                              setNotice(null);
                            }}
                            placeholder="Enter the name exactly as written"
                            className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100"
                          />
                          <p className="mt-2 text-xs leading-5 text-neutral-600">
                            No display names are assigned to this pairing. This
                            field records paper-ballot metadata only.
                          </p>
                        </>
                      )}
                    </div>

                    <div>
                      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
                        <input
                          type="checkbox"
                          checked={
                            selectedPairing.prosecutionAllLossPenalty ||
                            selectedPairing.defenseAllLossPenalty
                          }
                          disabled={allLossSaving}
                          onChange={(event) =>
                            void updateAllLoss(event.target.checked)
                          }
                          className="h-4 w-4 accent-[#0727bd]"
                        />
                        Courtroom All Loss
                      </label>
                      <p className="text-xs leading-5 text-neutral-600">
                        Applies to both teams in this courtroom. Scores and point
                        differential still count; each team loses one tournament
                        ballot win in standings.
                      </p>
                    </div>
                  </div>
                </section>

                {editBallotId ? (
                  <section aria-labelledby="correction-reason-heading">
                    <h2
                      id="correction-reason-heading"
                      className="text-xl font-semibold"
                    >
                      Correction reason
                    </h2>
                    <textarea
                      value={correctionReason}
                      disabled={correctionLocked}
                      onChange={(event) => {
                        setCorrectionReason(event.target.value);
                        setDirty(true);
                        setNotice(null);
                      }}
                      aria-label="Correction reason"
                      placeholder="Required for the permanent revision history"
                      className="mt-3 min-h-24 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100"
                    />
                    {correctionLocked ? (
                      <p className="mt-3 border-l-4 border-red-700 pl-4 text-sm text-red-800">
                        This ballot is reopened for its assigned Judge and cannot
                        be corrected through ADMIN paper entry.
                      </p>
                    ) : null}
                  </section>
                ) : null}

                <section aria-labelledby="scoring-heading">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                    <div>
                      <h2 id="scoring-heading" className="text-2xl font-semibold">
                        Scoring
                      </h2>
                      <p className="mt-2 text-sm text-neutral-600">
                        Enter every score as a whole number from 0 to 10.
                      </p>
                    </div>
                    <p className="text-sm text-neutral-600">
                      {scores.filter((field) => field.value !== "").length} of {scores.length} scores entered
                    </p>
                  </div>
                  <div className="mt-6 grid gap-x-12 gap-y-8 lg:grid-cols-2">
                    <TeamScoreSheet
                      side="P"
                      pairing={selectedPairing}
                      format={format}
                      fields={scores}
                      total={preview.prosecutionTotal}
                      disabled={Boolean(correctionLocked)}
                      onChange={updateScore}
                    />
                    <TeamScoreSheet
                      side="D"
                      pairing={selectedPairing}
                      format={format}
                      fields={scores}
                      total={preview.defenseTotal}
                      disabled={Boolean(correctionLocked)}
                      onChange={updateScore}
                    />
                  </div>
                </section>

                <AwardSection
                  awards={awards}
                  members={membersState}
                  disabled={Boolean(correctionLocked)}
                  onChange={updateAward}
                />

                <section className="sticky bottom-0 z-10 border-y border-neutral-300 bg-white/95 py-4 backdrop-blur-sm supports-[backdrop-filter]:bg-white/90">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-sm font-semibold">
                        P {preview.prosecutionTotal} · D {preview.defenseTotal}
                      </p>
                      <p className="mt-1 text-sm text-neutral-600">
                        {resultLabel(preview)} · Differential {preview.differential}
                      </p>
                      {!editBallotId ? (
                        <p className="mt-2 max-w-xl text-xs leading-5 text-red-800">
                          Submitted paper Ballots become committed scoring
                          records and cannot currently be removed through the
                          TrialTab interface.
                        </p>
                      ) : null}
                    </div>
                    <button
                      ref={paperSubmitButton}
                      type="submit"
                      disabled={submitting || Boolean(correctionLocked)}
                      className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#061f92] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {submitting
                        ? editBallotId
                          ? "Saving correction..."
                          : "Submitting..."
                        : editBallotId
                          ? "Save audited correction"
                          : "Submit paper ballot"}
                    </button>
                  </div>
                  <div aria-live="polite" className={notice ? "pt-3" : "h-0"}>
                    {notice ? (
                      <p
                        className={`text-sm font-medium ${
                          notice.kind === "SUCCESS"
                            ? "text-[#0727bd]"
                            : "text-red-700"
                        }`}
                      >
                        {notice.text}
                        {editBallotId && notice.kind === "SUCCESS" ? (
                          <>
                            {" "}
                            <Link
                              href="/ballot-review"
                              className="underline underline-offset-4"
                            >
                              Back to Ballot Review
                            </Link>
                          </>
                        ) : null}
                      </p>
                    ) : null}
                  </div>
                </section>
              </form>
            </>
          ) : null}

          {pendingPaperContent && selectedTournament && selectedPairing ? (
            <PaperSubmissionConfirmation
              tournament={selectedTournament}
              pairing={selectedPairing}
              judgeName={pendingPaperContent.judgeName}
              preview={preview}
              submitting={submitting}
              error={paperConfirmationError}
              onCancel={cancelPaperConfirmation}
              onConfirm={() =>
                void persistBallot(pendingPaperContent, true)
              }
            />
          ) : null}

          {selectedPairing && !format ? (
            <section className="mt-8 border-y border-neutral-300 py-12 text-center">
              <h2 className="text-lg font-semibold">
                Unsupported scoring format
              </h2>
              <p className="mt-2 text-sm text-neutral-600">
                TrialTab cannot safely build a ballot for this tournament format.
              </p>
            </section>
          ) : null}
        </div>
      )}
    </TournamentOperationsShell>
  );
}
