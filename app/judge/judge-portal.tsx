"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";

import AutoSizeTextarea from "@/components/auto-size-textarea";
import BallotSubmittedConfirmation from "@/components/ballot-submitted-confirmation";
import CaseSideMark from "@/components/case-side-mark";
import JudgeAvailabilityConflicts from "@/components/judge-availability-conflicts";
import {
  JudgeBallotMobileNav,
  JudgeBallotSidebarNav,
  useBallotNavState,
} from "@/components/judge-ballot-nav";
import JudgeBallotFeedbackRecord from "@/components/judge-ballot-print-record";
import JudgeFeedbackExportControls from "@/components/judge-feedback-export-controls";
import TrialTabBrand from "@/components/trialtab-brand";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useTrialTabInterface } from "@/components/trialtab-interface-context";
import {
  awardCandidates,
  ballotEditorFingerprint,
  buildAwardFields,
  buildScoreFields,
  calculateBallotPreview,
  createJudgeBallotContent,
  loadAssignedJudgePairings,
  loadJudgeBallot,
  loadJudgeTournaments,
  findRoleAssignment,
  rosterRoleForCategory,
  saveJudgeBallot,
  savedBallotMatchesContent,
  saveJudgeRosterRole,
  selectAuthorizedJudgeTournament,
  submitJudgeBallot,
  type AwardField,
  type JudgeBallot,
  type JudgePairing,
  type JudgeRoleAssignment,
  type JudgeTeamMember,
  type RosterRole,
  type ScoreField,
  type TournamentOption,
} from "@/lib/ballots/judge-ballot-portal";
import {
  buildJudgeFeedbackDocument,
  feedbackCommentsFromScoreFields,
  type FeedbackSide,
} from "@/lib/ballots/judge-ballot-feedback";
import { acceptedScoreInput, SCORE_INPUT_ATTRIBUTES } from "@/lib/ballots/score-input";
import { caseSideLabel, caseSideName } from "@/lib/case-sides";
import { trialSequenceSections } from "@/lib/ballots/trial-sequence";
import {
  applyRecoveryContent,
  browserRecoveryStorage,
  classifyRecovery,
  clearRecoveryDraft,
  purgeRecoveryDrafts,
  readRecoveryDraft,
  recoveryContent,
  writeRecoveryDraft,
  type RecoveryDraft,
  type RecoveryIdentity,
} from "@/lib/ballots/judge-ballot-draft-recovery";
import { restoreAuthenticationContext } from "@/lib/identity/authentication-entry-client";

// Unsaved Ballot edits (never credentials or authority) are mirrored to this
// device so a refresh, navigation, or failed request never loses them.
const recoveryStorage = browserRecoveryStorage;

// A Judge who confirms discarding unsaved changes also discards this device's
// copy, so the discarded edits are not offered again.
function discardRecovery(identity: RecoveryIdentity | null) {
  const storage = recoveryStorage();
  if (storage && identity) clearRecoveryDraft(storage, identity);
}

type RecoveryState = Readonly<{
  pairingId: string;
  draft: RecoveryDraft;
  // RESTORED: applied automatically or on request; OFFER: the Ballot was
  // saved again after these edits, so they are only offered.
  mode: "RESTORED" | "OFFER";
}>;

type PageState = "CHECKING" | "SIGNED_OUT" | "READY" | "UNAVAILABLE";
type RequestState = "IDLE" | "LOADING" | "SAVING" | "SUBMITTING";
type AssignmentState = "IDLE" | "LOADING" | "READY" | "EMPTY" | "ERROR";
type AssignmentError = "FORBIDDEN" | "UNAVAILABLE";
type Notice = Readonly<{
  kind: "SUCCESS" | "ERROR";
  text: string;
  // Set only from a server response that confirmed the Ballot as SUBMITTED.
  submission?: Readonly<{ key: string; animate: boolean }>;
}>;
type BrowserNavigateEvent = Event & Readonly<{ navigationType?: string }>;

type PairingEntry = Readonly<{
  pairing: JudgePairing;
  ballot: JudgeBallot | null;
  revisionNumber: number | null;
}>;

// Per-role participant save feedback. "Saved" is shown only after the server
// confirmed the Round roster write.
type RosterSaveState = Readonly<{
  state: "SAVING" | "SAVED" | "ERROR" | "CHANGED" | "LOCKED";
  pendingMemberId?: string | null;
  // The selection to send again from the Retry control after a failed save.
  retryMemberId?: string | null;
  message: string;
}>;

type ParticipantSelection = (
  side: "P" | "D",
  role: RosterRole,
  witnessSlot: number | null,
  memberId: string | null
) => void;

function pairingTeamMemberName(pairing: JudgePairing, memberId: string) {
  return pairing.teamMembers.find((member) => member.id === memberId)?.name ?? null;
}

function rosterSaveKey(
  pairingId: string,
  side: "P" | "D",
  role: RosterRole,
  witnessSlot: number | null
) {
  return `${pairingId}|${side}:${role}:${witnessSlot ?? "none"}`;
}

function teamLabel(team: JudgePairing["prosecutionTeam"]) {
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

function lifecycleLabel(ballot: JudgeBallot | null) {
  if (!ballot) return "Not started";
  if (ballot.lifecycleStatus === "REOPENED") return "Reopened";
  if (ballot.lifecycleStatus === "SUBMITTED") return "Submitted";
  return "Draft";
}

function lifecycleClass(ballot: JudgeBallot | null) {
  if (ballot?.lifecycleStatus === "REOPENED") {
    return "border border-[#0727bd] bg-blue-50 text-[#0727bd]";
  }
  if (ballot?.lifecycleStatus === "SUBMITTED") {
    return "bg-neutral-200 text-neutral-800";
  }
  return "border border-current";
}

function resultLabel(preview: ReturnType<typeof calculateBallotPreview>) {
  if (!preview.complete) return "Scoring incomplete";
  if (preview.winner === "TIE") return "Tie · 0.5 ballot wins each";
  return `${caseSideLabel(preview.winner).full} wins`;
}

function requestMessage(kind: string) {
  if (kind === "CONFLICT") {
    return "This Ballot was saved again after you opened it, possibly by an earlier save whose confirmation was lost. Select Refresh to load the saved Ballot. Your unsaved changes stay on this device and can be restored after the refresh.";
  }
  if (kind === "FORBIDDEN") {
    return "Your current Judge assignment no longer permits this operation.";
  }
  if (kind === "INVALID") {
    return "The Ballot could not be accepted. Check every score and nomination.";
  }
  return "TrialTab could not complete the request. Check your connection and try again.";
}

function browserNavigationTarget() {
  return (
    window as typeof window & Readonly<{ navigation?: EventTarget }>
  ).navigation;
}

export default function JudgePortal() {
  const { hasAdminAccess } = useTrialTabInterface();
  const [pageState, setPageState] = useState<PageState>("CHECKING");
  const [requestState, setRequestState] = useState<RequestState>("IDLE");
  const [tournaments, setTournaments] = useState<readonly TournamentOption[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [entries, setEntries] = useState<readonly PairingEntry[]>([]);
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [assignmentState, setAssignmentState] = useState<AssignmentState>("IDLE");
  const [assignmentError, setAssignmentError] = useState<AssignmentError | null>(
    null
  );
  const [scoreFields, setScoreFields] = useState<readonly ScoreField[]>([]);
  const [awardFields, setAwardFields] = useState<readonly AwardField[]>([]);
  const [generalComments, setGeneralComments] = useState("");
  const [persistedFingerprint, setPersistedFingerprint] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmingSubmission, setConfirmingSubmission] = useState(false);
  const [rosterSaves, setRosterSaves] = useState<
    Readonly<Record<string, RosterSaveState>>
  >({});
  const [userId, setUserId] = useState("");
  const userIdRef = useRef("");
  const [recovery, setRecovery] = useState<RecoveryState | null>(null);
  const openRecoveryIdentityRef = useRef<RecoveryIdentity | null>(null);
  // Round roster saves and refreshes run one at a time so a slower response
  // never replaces a newer roster.
  const rosterQueue = useRef<Promise<void>>(Promise.resolve());
  const loadGeneration = useRef(0);
  const editorRequestGeneration = useRef(0);
  const selectedPairingIdRef = useRef("");
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const submissionNoticeRef = useRef<HTMLDivElement>(null);
  // Each confirmed submission (Ballot and revision) celebrates once in this tab, so a repeated or
  // duplicate confirmation shows the same static success state without replaying the burst.
  const celebratedSubmissions = useRef(new Set<string>());
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  const focusNextNotice = useRef(false);
  const allowUnloadRef = useRef(false);
  // Set when the Judge already confirmed leaving the open Ballot, so the
  // resulting history traversal is not guarded a second time.
  const allowTraverseRef = useRef(false);
  const entriesRef = useRef<readonly PairingEntry[]>([]);
  const selectedTournamentRef = useRef<TournamentOption | undefined>(undefined);
  const dirtyRef = useRef(false);

  const selectedTournament = tournaments.find(
    (tournament) => tournament.id === selectedTournamentId
  );
  const selectedEntry = entries.find(
    (entry) => entry.pairing.id === selectedPairingId
  );
  const editable =
    Boolean(selectedEntry) &&
    selectedEntry?.ballot?.lifecycleStatus !== "SUBMITTED";

  const currentFingerprint = useMemo(
    () => ballotEditorFingerprint({ scoreFields, awardFields, generalComments }),
    [scoreFields, awardFields, generalComments]
  );
  const dirty =
    editable &&
    Boolean(persistedFingerprint) &&
    currentFingerprint !== persistedFingerprint;
  const preview = useMemo(
    () => calculateBallotPreview(scoreFields),
    [scoreFields]
  );
  const ballotNav = useBallotNavState(
    selectedTournament?.format ?? "4v4",
    scoreFields,
    awardFields
  );
  // Participant-facing feedback export choices belong to one open Ballot; any
  // other Ballot starts with no recipient and General Comments included.
  const [feedbackExport, setFeedbackExport] = useState<Readonly<{
    pairingId: string;
    recipient: FeedbackSide | "";
    includeGeneralComments: boolean;
  }>>({ pairingId: "", recipient: "", includeGeneralComments: true });
  const feedbackChoice =
    feedbackExport.pairingId === selectedPairingId
      ? feedbackExport
      : { pairingId: selectedPairingId, recipient: "" as const, includeGeneralComments: true };
  const feedbackDocument = useMemo(() => {
    if (!selectedTournament || !selectedEntry || !feedbackChoice.recipient) return null;
    return buildJudgeFeedbackDocument(
      {
        tournamentName: selectedTournament.name,
        format: selectedTournament.format,
        roundNumber: selectedEntry.pairing.roundNumber,
        isChampionship: selectedEntry.pairing.isChampionship,
        prosecutionTeam: selectedEntry.pairing.prosecutionTeam,
        defenseTeam: selectedEntry.pairing.defenseTeam,
        judgeName: selectedEntry.ballot?.judgeName ?? null,
        lifecycleStatus: selectedEntry.ballot?.lifecycleStatus ?? null,
        roleAssignments: selectedEntry.pairing.roleAssignments,
        comments: feedbackCommentsFromScoreFields(scoreFields),
        generalComments,
      },
      {
        recipient: feedbackChoice.recipient,
        includeGeneralComments: feedbackChoice.includeGeneralComments,
      }
    );
  }, [
    feedbackChoice.includeGeneralComments,
    feedbackChoice.recipient,
    generalComments,
    scoreFields,
    selectedEntry,
    selectedTournament,
  ]);

  const applyEditor = useCallback(
    (
      entry: PairingEntry | null,
      tournament: TournamentOption | undefined,
      // offerOnly: show the saved Ballot and only offer this device's copy.
      options?: Readonly<{ recover?: boolean; offerOnly?: boolean }>
    ) => {
      editorRequestGeneration.current += 1;
      selectedPairingIdRef.current = entry?.pairing.id ?? "";
      setRecovery(null);
      if (!entry || !tournament) {
        setSelectedPairingId("");
        setScoreFields([]);
        setAwardFields([]);
        setGeneralComments("");
        setPersistedFingerprint("");
        setConfirmingSubmission(false);
        return;
      }
      const scores = buildScoreFields(
        tournament.format,
        entry.ballot?.scores,
        entry.pairing.roleAssignments
      );
      const awards = buildAwardFields(entry.ballot?.awardNominations);
      const comments = entry.ballot?.generalComments ?? "";
      let shownScores = scores;
      let shownAwards = awards;
      let shownComments = comments;
      const storage = recoveryStorage();
      if (options?.recover && storage && userIdRef.current) {
        const identity = {
          userId: userIdRef.current,
          tournamentId: tournament.id,
          pairingId: entry.pairing.id,
        };
        const draft = readRecoveryDraft(storage, identity, Date.now());
        if (draft) {
          const decision = classifyRecovery(draft, {
            ballotId: entry.ballot?.id ?? null,
            revisionNumber: entry.revisionNumber,
            submitted: entry.ballot?.lifecycleStatus === "SUBMITTED",
          }, { applyAutomatically: !options.offerOnly });
          if (decision === "APPLY") {
            const restored = applyRecoveryContent(scores, awards, draft.content);
            shownScores = restored.scoreFields;
            shownAwards = restored.awardFields;
            shownComments = restored.generalComments;
            setRecovery({ pairingId: entry.pairing.id, draft, mode: "RESTORED" });
          } else if (decision === "OFFER") {
            setRecovery({ pairingId: entry.pairing.id, draft, mode: "OFFER" });
          } else {
            clearRecoveryDraft(storage, identity);
          }
        }
      }
      setSelectedPairingId(entry.pairing.id);
      setScoreFields(shownScores);
      setAwardFields(shownAwards);
      setGeneralComments(shownComments);
      // The persisted fingerprint is always the server's, so restored edits
      // show as unsaved until the Judge saves them.
      setPersistedFingerprint(
        ballotEditorFingerprint({
          scoreFields: scores,
          awardFields: awards,
          generalComments: comments,
        })
      );
      setConfirmingSubmission(false);
      setNotice(null);
      setRosterSaves({});
    },
    []
  );

  const isCurrentEditorRequest = useCallback(
    (generation: number, pairingId: string) =>
      generation === editorRequestGeneration.current &&
      pairingId === selectedPairingIdRef.current,
    []
  );

  const handleAuthenticationRequired = useCallback(() => {
    loadGeneration.current += 1;
    editorRequestGeneration.current += 1;
    setTournaments([]);
    setSelectedTournamentId("");
    setEntries([]);
    setAssignmentState("IDLE");
    setAssignmentError(null);
    applyEditor(null, undefined);
    setPageState("SIGNED_OUT");
    setRequestState("IDLE");
    setConfirmingSubmission(false);
    setNotice({
      kind: "ERROR",
      text: "Your session expired before TrialTab could complete the request. Unsaved changes were not sent to the server; they are kept on this device. Sign in again and reopen your assignment to recover them.",
    });
  }, [applyEditor]);

  const handleJudgeAccessRevoked = useCallback(() => {
    loadGeneration.current += 1;
    editorRequestGeneration.current += 1;
    setEntries([]);
    setAssignmentState("ERROR");
    setAssignmentError("FORBIDDEN");
    applyEditor(null, undefined);
    setRequestState("IDLE");
    setConfirmingSubmission(false);
  }, [applyEditor]);

  const loadTournament = useCallback(
    async (
      tournamentId: string,
      options?: {
        skipWarning?: boolean;
        // Reopens this Ballot after loading (page refresh on a Ballot URL).
        reopen?: Readonly<{ pairingId: string; tournament: TournamentOption }>;
      }
    ) => {
      if (requestState !== "IDLE" && !options?.skipWarning) return;
      if (dirty && !options?.skipWarning) {
        const leave = window.confirm(
          "You have unsaved Ballot changes. Discard them and change tournaments?"
        );
        if (!leave) return;
        discardRecovery(openRecoveryIdentityRef.current);
      }

      const generation = ++loadGeneration.current;
      if (!options?.skipWarning) {
        const url = new URL(window.location.href);
        url.searchParams.set("tournamentId", tournamentId);
        url.searchParams.delete("pairingId");
        window.history.replaceState(
          null,
          "",
          `${url.pathname}${url.search}${url.hash}`
        );
      }
      setSelectedTournamentId(tournamentId);
      setEntries([]);
      setAssignmentError(null);
      setAssignmentState(tournamentId ? "LOADING" : "IDLE");
      applyEditor(null, undefined);
      if (!tournamentId) return;

      setRequestState("LOADING");
      setNotice(null);
      const pairingResult = await loadAssignedJudgePairings(tournamentId);
      if (generation !== loadGeneration.current) return;
      if (pairingResult.kind === "AUTHENTICATION_REQUIRED") {
        setRequestState("IDLE");
        handleAuthenticationRequired();
        return;
      }
      if (pairingResult.kind !== "OK") {
        setRequestState("IDLE");
        setAssignmentState("ERROR");
        setAssignmentError(
          pairingResult.kind === "FORBIDDEN" ? "FORBIDDEN" : "UNAVAILABLE"
        );
        return;
      }

      const ballotResults = await Promise.all(
        pairingResult.pairings.map(async (pairing) => ({
          pairing,
          result: await loadJudgeBallot(pairing.id),
        }))
      );
      if (generation !== loadGeneration.current) return;
      if (
        ballotResults.some(
          ({ result }) => result.kind === "AUTHENTICATION_REQUIRED"
        )
      ) {
        setRequestState("IDLE");
        handleAuthenticationRequired();
        return;
      }
      if (ballotResults.some(({ result }) => result.kind !== "OK")) {
        setRequestState("IDLE");
        setAssignmentState("ERROR");
        setAssignmentError("UNAVAILABLE");
        return;
      }
      const nextEntries = ballotResults.map(({ pairing, result }) => {
        if (result.kind !== "OK") throw new Error("Unreachable Ballot result");
        return {
          pairing,
          ballot: result.ballot,
          revisionNumber: result.revisionNumber ?? null,
        };
      });
      setEntries(nextEntries);
      setRequestState("IDLE");
      setAssignmentState(nextEntries.length > 0 ? "READY" : "EMPTY");
      const reopen = options?.reopen
        ? nextEntries.find((entry) => entry.pairing.id === options.reopen!.pairingId)
        : undefined;
      if (reopen && options?.reopen) {
        applyEditor(reopen, options.reopen.tournament, { recover: true });
      } else if (options?.reopen) {
        // The Ballot in the URL is not assigned to this Judge: show the portal.
        const url = new URL(window.location.href);
        url.searchParams.delete("pairingId");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    },
    [applyEditor, dirty, handleAuthenticationRequired, requestState]
  );

  const loadTournamentRef = useRef(loadTournament);
  useEffect(() => {
    loadTournamentRef.current = loadTournament;
  }, [loadTournament]);

  useEffect(() => {
    let active = true;
    void restoreAuthenticationContext().then(async (authentication) => {
      if (!active) return;
      if (authentication.kind === "ANONYMOUS") {
        setPageState("SIGNED_OUT");
        return;
      }
      if (authentication.kind !== "AUTHENTICATED") {
        setPageState("UNAVAILABLE");
        return;
      }
      // Recovery entries are per account; another account's entries are
      // removed so a shared device never shows them to this user.
      userIdRef.current = authentication.context.user.id;
      setUserId(authentication.context.user.id);
      const storage = recoveryStorage();
      if (storage) purgeRecoveryDrafts(storage, authentication.context.user.id, Date.now());
      const tournamentResult = await loadJudgeTournaments();
      if (!active) return;
      if (tournamentResult.kind === "AUTHENTICATION_REQUIRED") {
        setPageState("SIGNED_OUT");
        return;
      }
      if (tournamentResult.kind !== "OK") {
        setPageState("UNAVAILABLE");
        return;
      }
      setTournaments(tournamentResult.tournaments);
      const requestedTournamentId = new URLSearchParams(
        window.location.search
      ).get("tournamentId");
      const initialTournament = selectAuthorizedJudgeTournament(
        tournamentResult.tournaments,
        requestedTournamentId
      );
      setSelectedTournamentId(initialTournament?.id ?? "");
      setPageState("READY");
      if (initialTournament) {
        const requestedPairingId = new URLSearchParams(
          window.location.search
        ).get("pairingId");
        void loadTournamentRef.current(initialTournament.id, {
          skipWarning: true,
          reopen: requestedPairingId
            ? { pairingId: requestedPairingId, tournament: initialTournament }
            : undefined,
        });
      } else {
        setAssignmentState("IDLE");
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Mirrors unsaved edits of the open Ballot to this device on every change,
  // and removes the copy once the editor matches the server-saved Ballot
  // (after a confirmed save). An offered, not yet resolved copy is kept.
  const openRecoveryIdentity = useMemo(
    () =>
      userId && selectedTournamentId && selectedPairingId
        ? { userId, tournamentId: selectedTournamentId, pairingId: selectedPairingId }
        : null,
    [selectedPairingId, selectedTournamentId, userId]
  );
  useEffect(() => {
    openRecoveryIdentityRef.current = openRecoveryIdentity;
  }, [openRecoveryIdentity]);
  const openBallotId = selectedEntry?.ballot?.id ?? null;
  const openRevision = selectedEntry?.revisionNumber ?? null;
  const offerPending = recovery?.mode === "OFFER";
  useEffect(() => {
    const storage = recoveryStorage();
    if (!storage || !openRecoveryIdentity || !editable || !persistedFingerprint) return;
    if (!dirty) {
      if (!offerPending) clearRecoveryDraft(storage, openRecoveryIdentity);
      return;
    }
    writeRecoveryDraft(storage, {
      ...openRecoveryIdentity,
      version: 1,
      ballotId: openBallotId,
      baseRevision: openRevision,
      savedAt: Date.now(),
      content: recoveryContent(scoreFields, awardFields, generalComments),
    });
  }, [
    awardFields,
    dirty,
    editable,
    generalComments,
    offerPending,
    openBallotId,
    openRecoveryIdentity,
    openRevision,
    persistedFingerprint,
    scoreFields,
  ]);

  function clearOpenRecoveryDraft() {
    const storage = recoveryStorage();
    if (storage && openRecoveryIdentity) clearRecoveryDraft(storage, openRecoveryIdentity);
  }

  function restoreOfferedDraft() {
    if (!recovery || recovery.pairingId !== selectedPairingId) return;
    const restored = applyRecoveryContent(scoreFields, awardFields, recovery.draft.content);
    setScoreFields(restored.scoreFields);
    setAwardFields(restored.awardFields);
    setGeneralComments(restored.generalComments);
    setRecovery({ ...recovery, mode: "RESTORED" });
  }

  function discardRecoveredDraft() {
    if (!recovery || !selectedEntry || recovery.pairingId !== selectedPairingId) return;
    const restoredOnScreen = recovery.mode === "RESTORED";
    clearOpenRecoveryDraft();
    setRecovery(null);
    // Restored edits are replaced by the server-saved Ballot again.
    if (restoredOnScreen) applyEditor(selectedEntry, selectedTournament);
  }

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

  useEffect(() => {
    if (!dirty && requestState === "IDLE") return;
    const navigation = browserNavigationTarget();
    if (!navigation) return;

    const guardHistoryTraversal = (event: Event) => {
      const navigationEvent = event as BrowserNavigateEvent;
      if (
        navigationEvent.navigationType !== "traverse" ||
        !navigationEvent.cancelable ||
        allowTraverseRef.current
      ) {
        return;
      }
      if (requestState !== "IDLE") {
        navigationEvent.preventDefault();
        return;
      }
      if (!dirty) return;
      if (
        !window.confirm(
          "You have unsaved Ballot changes. Discard them and leave the Judge Portal?"
        )
      ) {
        navigationEvent.preventDefault();
        return;
      }
      discardRecovery(openRecoveryIdentityRef.current);
    };

    navigation.addEventListener("navigate", guardHistoryTraversal);
    return () =>
      navigation.removeEventListener("navigate", guardHistoryTraversal);
  }, [dirty, requestState]);

  useEffect(() => {
    if (!notice || !focusNextNotice.current) return;
    focusNextNotice.current = false;
    (submissionNoticeRef.current ?? noticeRef.current)?.focus();
  }, [notice]);

  const guardUnsavedNavigation = useCallback<
    NonNullable<ComponentProps<typeof Link>["onNavigate"]>
  >(
    (event) => {
      if (requestState !== "IDLE") {
        event.preventDefault();
        return;
      }
      if (!dirty) return;
      if (
        !window.confirm(
          "You have unsaved Ballot changes. Discard them and leave the Judge Portal?"
        )
      ) {
        event.preventDefault();
        return;
      }
      discardRecovery(openRecoveryIdentityRef.current);
    },
    [dirty, requestState]
  );

  useEffect(() => {
    entriesRef.current = entries;
    selectedTournamentRef.current = selectedTournament;
    dirtyRef.current = dirty;
  });

  function ballotUrl(pairingId: string | null) {
    const url = new URL(window.location.href);
    if (selectedTournamentId) url.searchParams.set("tournamentId", selectedTournamentId);
    if (pairingId) url.searchParams.set("pairingId", pairingId);
    else url.searchParams.delete("pairingId");
    return `${url.pathname}${url.search}${url.hash}`;
  }

  // Judge Portal → Round → Ballot. Opening a Ballot adds a history entry, so
  // the browser Back button and "Back to Judge Portal" both return here.
  function openBallot(entry: PairingEntry) {
    if (requestState !== "IDLE" || confirmingSubmission) return;
    window.history.pushState(
      { trialtabJudgeBallot: entry.pairing.id },
      "",
      ballotUrl(entry.pairing.id)
    );
    applyEditor(entry, selectedTournament, { recover: true });
    window.scrollTo(0, 0);
    refreshRoster(entry.pairing.id);
  }

  function enqueueRosterWork(work: () => Promise<void>) {
    rosterQueue.current = rosterQueue.current.then(work, work);
  }

  function applyRoster(
    pairingId: string,
    roster: Readonly<{
      roleAssignments: readonly JudgeRoleAssignment[];
      teamMembers?: readonly JudgeTeamMember[];
    }>
  ) {
    setEntries((current) =>
      current.map((entry) =>
        entry.pairing.id === pairingId
          ? {
              ...entry,
              pairing: {
                ...entry.pairing,
                roleAssignments: roster.roleAssignments,
                teamMembers: roster.teamMembers ?? entry.pairing.teamMembers,
              },
            }
          : entry
      )
    );
  }

  // Picks up participants recorded since the portal loaded (by the other
  // assigned Judge or the tab room). Scores and drafts are not touched; a
  // failed refresh keeps the roster already shown.
  function refreshRoster(pairingId: string) {
    const tournamentId = selectedTournamentId;
    if (!tournamentId) return;
    enqueueRosterWork(async () => {
      const result = await loadAssignedJudgePairings(tournamentId);
      if (result.kind !== "OK") return;
      const pairing = result.pairings.find((candidate) => candidate.id === pairingId);
      if (pairing) applyRoster(pairingId, pairing);
    });
  }

  // Records the participant for one role on the shared Round roster. The
  // Judge's Ballot (scores, comments, awards, lifecycle) is never involved.
  const selectParticipant: ParticipantSelection = (side, role, witnessSlot, memberId) => {
    if (!selectedEntry || !editable) return;
    const pairingId = selectedEntry.pairing.id;
    const key = rosterSaveKey(pairingId, side, role, witnessSlot);
    if (rosterSaves[key]?.state === "SAVING") return;
    const expectedMemberId =
      findRoleAssignment(selectedEntry.pairing.roleAssignments, side, role, witnessSlot)
        ?.memberId ?? null;
    if (expectedMemberId === memberId) return;
    const setSave = (save: RosterSaveState) =>
      setRosterSaves((current) => ({ ...current, [key]: save }));
    setSave({ state: "SAVING", pendingMemberId: memberId, message: "Saving…" });
    enqueueRosterWork(async () => {
      const result = await saveJudgeRosterRole({
        pairingId,
        side,
        role,
        witnessSlot,
        memberId,
        expectedMemberId,
      });
      switch (result.kind) {
        case "OK":
          applyRoster(pairingId, result);
          setSave({ state: "SAVED", message: "Saved" });
          return;
        case "CHANGED": {
          // Only this role's roster is affected; scores and comments are not.
          applyRoster(pairingId, result);
          const now = findRoleAssignment(result.roleAssignments, side, role, witnessSlot);
          if ((now?.memberId ?? null) === memberId) {
            // The roster already records exactly this participant.
            setSave({ state: "SAVED", message: "Saved" });
            return;
          }
          const chosenName = memberId
            ? pairingTeamMemberName(selectedEntry.pairing, memberId)
            : null;
          setSave({
            state: "CHANGED",
            message:
              chosenName && now?.participantName === chosenName
                ? `Not saved: the roster records a different "${chosenName}" entry (two roster members share this name). Choose again if needed.`
                : `Not saved: another Judge or the tab room changed this first. Now recorded: ${
                    now?.participantName ?? "Unassigned"
                  }. Choose again if needed.`,
          });
          return;
        }
        case "BALLOT_SUBMITTED":
          setSave({
            state: "LOCKED",
            message:
              "Not saved: this Ballot is submitted. Ask a tournament administrator to correct participants.",
          });
          return;
        case "AUTHENTICATION_REQUIRED":
          handleAuthenticationRequired();
          return;
        case "FORBIDDEN":
          handleJudgeAccessRevoked();
          return;
        default:
          setSave({
            state: "ERROR",
            retryMemberId: memberId,
            message: "Not saved. Your scores and comments are unaffected. Check your connection and retry.",
          });
      }
    });
  };

  function returnToPortal() {
    if (requestState !== "IDLE" || confirmingSubmission) return;
    if (
      dirty &&
      !window.confirm(
        "You have unsaved Ballot changes. Discard them and return to the Judge Portal?"
      )
    ) {
      return;
    }
    if (dirty) discardRecovery(openRecoveryIdentityRef.current);
    const pushedByPortal =
      (window.history.state as { trialtabJudgeBallot?: unknown } | null)
        ?.trialtabJudgeBallot === selectedPairingId;
    applyEditor(null, undefined);
    if (pushedByPortal) {
      allowTraverseRef.current = true;
      window.history.back();
    } else {
      window.history.replaceState(null, "", ballotUrl(null));
    }
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    const onPopState = () => {
      const confirmed = allowTraverseRef.current;
      allowTraverseRef.current = false;
      const pairingId = new URLSearchParams(window.location.search).get("pairingId");
      const openId = selectedPairingIdRef.current;
      if (!pairingId && openId) {
        // Browsers without the Navigation API cannot cancel Back; ask here
        // and restore the Ballot URL if the Judge keeps editing.
        if (
          !confirmed &&
          !browserNavigationTarget() &&
          dirtyRef.current &&
          !window.confirm(
            "You have unsaved Ballot changes. Discard them and return to the Judge Portal?"
          )
        ) {
          window.history.pushState({ trialtabJudgeBallot: openId }, "", ballotUrl(openId));
          return;
        }
        if (dirtyRef.current) discardRecovery(openRecoveryIdentityRef.current);
        applyEditor(null, undefined);
        return;
      }
      if (pairingId && pairingId !== openId) {
        const entry = entriesRef.current.find((candidate) => candidate.pairing.id === pairingId);
        if (entry && !dirtyRef.current) {
          applyEditor(entry, selectedTournamentRef.current, { recover: true });
        }
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
    // ballotUrl reads only the current URL and selected tournament.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyEditor]);

  function updateScore(
    key: string,
    field: "value" | "comment",
    value: string
  ) {
    if (field === "value" && value !== "") {
      const number = Number(value);
      if (!Number.isInteger(number) || number < 0 || number > 10) return;
    }
    setScoreFields((current) =>
      current.map((item) =>
        item.key === key ? { ...item, [field]: value } : item
      )
    );
  }

  function updateAward(
    key: string,
    patch: Partial<Pick<AwardField, "side" | "studentName">>
  ) {
    setAwardFields((current) =>
      current.map((award) =>
        award.key === key ? { ...award, ...patch } : award
      )
    );
  }

  function replaceEntry(ballot: JudgeBallot, revisionNumber: number) {
    setEntries((current) =>
      current.map((entry) =>
        entry.pairing.id === ballot.pairingId
          ? { ...entry, ballot, revisionNumber }
          : entry
      )
    );
  }

  async function persistDraft() {
    if (!selectedEntry) return null;
    const pairingId = selectedEntry.pairing.id;
    const generation = ++editorRequestGeneration.current;
    // Comments are saved with or without a score. The fingerprint is taken
    // now, so edits typed while the save is in flight stay unsaved changes.
    const savedFingerprint = currentFingerprint;
    const content = createJudgeBallotContent({
      scoreFields,
      awardFields,
      generalComments,
      requireComplete: false,
    });
    if (content.kind !== "READY") {
      setNotice({
        kind: "ERROR",
        text: "Use whole-number scores from 0 to 10 and complete or clear each award nomination.",
      });
      return null;
    }
    setRequestState("SAVING");
    setNotice(null);
    const result = await saveJudgeBallot({
      pairingId,
      ballotId: selectedEntry.ballot?.id ?? null,
      expectedRevisionNumber: selectedEntry.revisionNumber,
      content: content.content,
    });
    if (!isCurrentEditorRequest(generation, pairingId)) return null;
    setRequestState("IDLE");
    if (result.kind === "AUTHENTICATION_REQUIRED") {
      handleAuthenticationRequired();
      return null;
    }
    if (result.kind === "FORBIDDEN") {
      handleJudgeAccessRevoked();
      return null;
    }
    if (result.kind !== "OK") {
      setNotice({ kind: "ERROR", text: requestMessage(result.kind) });
      return null;
    }
    replaceEntry(result.ballot, result.revisionNumber);
    // Report "Draft saved" (and let the device copy be cleared) only when the
    // server's Ballot holds everything that was sent. Otherwise the edits stay
    // unsaved, on this device, and the Judge is told to save again.
    if (!savedBallotMatchesContent(result.ballot, content.content)) {
      setNotice({
        kind: "ERROR",
        text: "Some changes were not confirmed by the server. They are still on this device. Select Save Draft again.",
      });
      return null;
    }
    setPersistedFingerprint(savedFingerprint);
    setNotice({ kind: "SUCCESS", text: "Draft saved." });
    return result;
  }

  async function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await persistDraft();
  }

  function reviewSubmission() {
    const content = createJudgeBallotContent({
      scoreFields,
      awardFields,
      generalComments,
      requireComplete: true,
    });
    if (content.kind !== "READY") {
      setNotice({
        kind: "ERROR",
        text: "Complete every score with a whole number from 0 to 10, and complete or clear each award nomination.",
      });
      return;
    }
    setNotice(null);
    setConfirmingSubmission(true);
  }

  async function confirmSubmission() {
    if (!selectedEntry) return;
    const pairingId = selectedEntry.pairing.id;
    const generation = ++editorRequestGeneration.current;
    const submittedFingerprint = currentFingerprint;
    const content = createJudgeBallotContent({
      scoreFields,
      awardFields,
      generalComments,
      requireComplete: true,
    });
    if (content.kind !== "READY") {
      restoreFocusAfterSubmissionDialog();
      setNotice({
        kind: "ERROR",
        text: "The Ballot is no longer complete. Review every score.",
      });
      return;
    }

    setRequestState("SUBMITTING");
    setNotice(null);
    let ballotId = selectedEntry.ballot?.id ?? null;
    let expectedRevisionNumber = selectedEntry.revisionNumber;
    if (!ballotId || dirty) {
      const saved = await saveJudgeBallot({
        pairingId,
        ballotId,
        expectedRevisionNumber,
        content: content.content,
      });
      if (!isCurrentEditorRequest(generation, pairingId)) return;
      if (saved.kind !== "OK") {
        setRequestState("IDLE");
        restoreFocusAfterSubmissionDialog();
        if (saved.kind === "AUTHENTICATION_REQUIRED") {
          handleAuthenticationRequired();
        } else if (saved.kind === "FORBIDDEN") {
          handleJudgeAccessRevoked();
        } else {
          setNotice({ kind: "ERROR", text: requestMessage(saved.kind) });
        }
        return;
      }
      ballotId = saved.ballot.id;
      expectedRevisionNumber = saved.revisionNumber;
      replaceEntry(saved.ballot, saved.revisionNumber);
      setPersistedFingerprint(submittedFingerprint);
    }
    if (expectedRevisionNumber === null) {
      setRequestState("IDLE");
      restoreFocusAfterSubmissionDialog();
      setNotice({
        kind: "ERROR",
        text: "Refresh this Ballot before submitting it.",
      });
      return;
    }
    const result = await submitJudgeBallot({
      ballotId,
      expectedRevisionNumber,
      content: content.content,
    });
    if (!isCurrentEditorRequest(generation, pairingId)) return;
    setRequestState("IDLE");
    if (result.kind === "AUTHENTICATION_REQUIRED") {
      setConfirmingSubmission(false);
      handleAuthenticationRequired();
      return;
    }
    if (result.kind === "FORBIDDEN") {
      handleJudgeAccessRevoked();
      return;
    }
    if (result.kind !== "OK") {
      restoreFocusAfterSubmissionDialog();
      setNotice({ kind: "ERROR", text: requestMessage(result.kind) });
      return;
    }
    setConfirmingSubmission(false);
    replaceEntry(result.ballot, result.revisionNumber);
    clearOpenRecoveryDraft();
    setRecovery(null);
    const scores = buildScoreFields(
      selectedTournament!.format,
      result.ballot.scores,
      selectedEntry.pairing.roleAssignments
    );
    const awards = buildAwardFields(result.ballot.awardNominations);
    const comments = result.ballot.generalComments ?? "";
    setScoreFields(scores);
    setAwardFields(awards);
    setGeneralComments(comments);
    setPersistedFingerprint(
      ballotEditorFingerprint({
        scoreFields: scores,
        awardFields: awards,
        generalComments: comments,
      })
    );
    focusNextNotice.current = true;
    if (result.ballot.lifecycleStatus !== "SUBMITTED") {
      setNotice({ kind: "SUCCESS", text: "Ballot submitted. It is now locked." });
      return;
    }
    const submissionKey = `${result.ballot.id}:${result.revisionNumber}`;
    const animate = !celebratedSubmissions.current.has(submissionKey);
    celebratedSubmissions.current.add(submissionKey);
    setNotice({
      kind: "SUCCESS",
      text: "Ballot Submitted Successfully. Your Ballot was saved and is now locked.",
      submission: { key: submissionKey, animate },
    });
  }

  async function refreshSelectedBallot() {
    if (!selectedEntry) return;
    const pairingId = selectedEntry.pairing.id;
    if (
      dirty &&
      !window.confirm(
        "Reload the saved Ballot? Your unsaved changes stay on this device, and you can restore them after the reload."
      )
    ) {
      return;
    }
    // Unsaved edits are kept on this device and offered after the reload. A
    // save whose confirmation was lost ends in a conflict, and the Judge's
    // Refresh must not delete the only copy of later edits.
    const hadUnsavedChanges = dirty;
    const generation = ++editorRequestGeneration.current;
    setRequestState("LOADING");
    setNotice(null);
    const result = await loadJudgeBallot(pairingId);
    if (!isCurrentEditorRequest(generation, pairingId)) return;
    setRequestState("IDLE");
    if (result.kind === "AUTHENTICATION_REQUIRED") {
      handleAuthenticationRequired();
      return;
    }
    if (result.kind === "FORBIDDEN") {
      handleJudgeAccessRevoked();
      return;
    }
    if (result.kind !== "OK") {
      setNotice({ kind: "ERROR", text: requestMessage(result.kind) });
      return;
    }
    const updated = {
      ...selectedEntry,
      ballot: result.ballot,
      revisionNumber: result.revisionNumber ?? null,
    };
    setEntries((current) =>
      current.map((entry) =>
        entry.pairing.id === updated.pairing.id ? updated : entry
      )
    );
    applyEditor(updated, selectedTournament, { recover: true, offerOnly: hadUnsavedChanges });
    refreshRoster(pairingId);
  }

  function restoreFocusAfterSubmissionDialog() {
    setConfirmingSubmission(false);
    requestAnimationFrame(() => reviewButtonRef.current?.focus());
  }

  function dismissSubmission() {
    if (requestState === "SUBMITTING") return;
    restoreFocusAfterSubmissionDialog();
  }

  if (pageState === "CHECKING") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white p-6 text-black">
        <p role="status" className="text-sm font-medium">
          Checking your TrialTab session…
        </p>
      </main>
    );
  }

  if (pageState === "SIGNED_OUT") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white p-6 text-black">
        <section className="w-full max-w-md border border-black p-6">
          <TrialTabBrand
            context="Judge Portal"
            onNavigate={guardUnsavedNavigation}
          />
          <h1 className="mt-3 text-3xl font-semibold">Judge Portal</h1>
          <p className="mt-3 text-sm leading-6">
            {notice?.text ||
              "Sign in with your verified email to view assigned Pairings."}
          </p>
          <Link
            href="/login"
            onNavigate={guardUnsavedNavigation}
            className="mt-6 inline-flex min-h-11 items-center border border-black bg-black px-4 py-2 font-semibold text-white"
          >
            Sign in
          </Link>
        </section>
      </main>
    );
  }

  if (pageState === "UNAVAILABLE") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white p-6 text-black">
        <section className="w-full max-w-md border border-black p-6">
          <h1 className="text-2xl font-semibold">Judge Portal unavailable</h1>
          <p className="mt-3 text-sm leading-6">
            TrialTab could not restore your session. Check your connection, then
            reload this page.
          </p>
        </section>
      </main>
    );
  }

  return (
    <TournamentOperationsShell
      navigation={[
        { href: "/", label: "All tournaments" },
        // ADMIN + JUDGE: return to administration without signing out. The dashboard picks a
        // tournament this account administers and authorizes it on the server.
        ...(hasAdminAccess
          ? [{ href: "/admin", label: "Admin dashboard" }]
          : []),
        { action: "SIGN_OUT", label: "Sign out" },
      ]}
      onNavigate={guardUnsavedNavigation}
      onBeforeSignOut={() =>
        requestState === "IDLE" &&
        (!dirty ||
          window.confirm(
            "You have unsaved Ballot changes. Discard them and sign out?"
          ))
      }
      onSignOutSuccess={() => {
        allowUnloadRef.current = true;
        // Signing out removes this device's recovery copies (shared devices).
        const storage = recoveryStorage();
        if (storage) purgeRecoveryDrafts(storage, null, Date.now());
      }}
    >
      <div className="py-8 sm:py-10">
        {selectedEntry ? null : (
        <header className="flex flex-col gap-6 border-b border-neutral-300 pb-7 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-sm font-medium text-neutral-600">Judge workspace</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-tight sm:text-5xl">
              Judge Portal
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
              Open an assigned pairing, complete your Ballot, and submit it when
              your scoring is final.
            </p>
          </div>
          {tournaments.length > 1 ? (
            <label className="block w-full text-sm font-medium lg:max-w-xs">
              Tournament
              <select
                id="judge-tournament"
                className="mt-2 min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                value={selectedTournamentId}
                onChange={(event) => void loadTournament(event.target.value)}
                disabled={requestState !== "IDLE"}
              >
                {tournaments.map((tournament) => (
                  <option key={tournament.id} value={tournament.id}>
                    {tournament.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </header>
        )}

        {tournaments.length === 0 ? (
          <section className="py-16" aria-labelledby="judge-empty-title">
            <p className="text-sm font-medium text-neutral-600">Your access</p>
            <h2 id="judge-empty-title" className="mt-2 text-2xl font-semibold">
              No Judge tournaments available
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-6 text-neutral-600">
              There are no current Judge assignments available for this account.
              Ask a tournament administrator to verify your invitation and
              assignment.
            </p>
          </section>
        ) : selectedTournament && selectedEntry ? (
          <section className="min-w-0" aria-label="Ballot">
            <button
              type="button"
              onClick={returnToPortal}
              disabled={requestState !== "IDLE" || confirmingSubmission}
              data-back-to-portal=""
              className="mb-6 inline-flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm font-semibold text-black hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-wait disabled:opacity-60"
            >
              <span aria-hidden="true">←</span> Back to Judge Portal
            </button>
                  <form onSubmit={saveDraft} className="space-y-6" data-confidential-scoring="">
                    <JudgeBallotMobileNav
                      items={ballotNav.items}
                      scoredCount={ballotNav.scoredCount}
                      totalScores={ballotNav.totalScores}
                      activeId={ballotNav.activeId}
                      prosecutionTotal={preview.prosecutionTotal}
                      defenseTotal={preview.defenseTotal}
                      differential={preview.differential}
                      onSelect={ballotNav.setActiveId}
                    />
                    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_14rem] lg:items-start lg:gap-10">
                      <div className="min-w-0 space-y-8">
                    <BallotHeading
                      entry={selectedEntry}
                      requestState={requestState}
                      onRefresh={() => void refreshSelectedBallot()}
                    >
                      <JudgeFeedbackExportControls
                        prosecutionTeam={selectedEntry.pairing.prosecutionTeam}
                        defenseTeam={selectedEntry.pairing.defenseTeam}
                        recipient={feedbackChoice.recipient}
                        onRecipientChange={(recipient) =>
                          setFeedbackExport({ ...feedbackChoice, recipient })
                        }
                        includeGeneralComments={feedbackChoice.includeGeneralComments}
                        onIncludeGeneralCommentsChange={(includeGeneralComments) =>
                          setFeedbackExport({ ...feedbackChoice, includeGeneralComments })
                        }
                        hasGeneralComments={generalComments.trim() !== ""}
                        onPrint={() => window.print()}
                      />
                    </BallotHeading>
                    <JudgeBallotFeedbackRecord
                      document={feedbackDocument}
                      unsavedChanges={dirty}
                    />

                    {recovery && recovery.pairingId === selectedEntry.pairing.id && editable ? (
                      <RecoveryBanner
                        recovery={recovery}
                        disabled={requestState !== "IDLE"}
                        onRestore={restoreOfferedDraft}
                        onDiscard={discardRecoveredDraft}
                      />
                    ) : null}

                    <TrialSequenceScoreSheet
                      entry={selectedEntry}
                      format={selectedTournament.format}
                      fields={scoreFields}
                      totals={{
                        P: preview.prosecutionTotal,
                        D: preview.defenseTotal,
                      }}
                      disabled={!editable || requestState !== "IDLE"}
                      onChange={updateScore}
                      participantsEditable={editable}
                      rosterSaves={rosterSaves}
                      onSelectParticipant={selectParticipant}
                    />

                    <AwardSection
                      pairing={selectedEntry.pairing}
                      fields={awardFields}
                      disabled={!editable || requestState !== "IDLE"}
                      onChange={updateAward}
                    />

                    <section
                      id="judge-section-general-comments"
                      className="scroll-mt-20 border-t-4 border-neutral-300 pt-4 lg:scroll-mt-6"
                      data-trial-section="general-comments"
                      aria-labelledby="judge-comments-heading"
                    >
                      <h2 id="judge-comments-heading" className="text-lg font-semibold leading-snug">
                        <label htmlFor="judge-comments">General Comments</label>
                      </h2>
                      <AutoSizeTextarea
                        id="judge-comments"
                        value={generalComments}
                        disabled={!editable || requestState !== "IDLE"}
                        onChange={(event) => setGeneralComments(event.target.value)}
                        minRows={4}
                        className="mt-3 w-full rounded-lg border border-neutral-300 bg-white p-3 leading-6 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
                        placeholder="Optional notes for the tournament record"
                      />
                    </section>

                    <section
                      id="judge-section-submit"
                      className="scroll-mt-20 border-t border-black bg-white py-4 lg:scroll-mt-6"
                    >
                      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                        <div>
                          <p className="font-semibold">{resultLabel(preview)}</p>
                          <p className="mt-1 text-sm text-neutral-600">
                            P {preview.prosecutionTotal} · D {preview.defenseTotal} ·
                            Differential {preview.differential}
                          </p>
                          {dirty && (
                            <p className="mt-1 text-xs font-semibold">Unsaved changes</p>
                          )}
                          <div
                            aria-live="polite"
                            aria-atomic="true"
                            className="mt-2 min-h-5"
                          >
                            {notice?.submission ? (
                              <BallotSubmittedConfirmation
                                key={notice.submission.key}
                                animate={notice.submission.animate}
                                focusRef={submissionNoticeRef}
                              />
                            ) : notice ? (
                              <p
                                ref={noticeRef}
                                tabIndex={-1}
                                data-notice-kind={notice.kind}
                                className={`text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
                                  notice.kind === "ERROR"
                                    ? "text-red-700"
                                    : "text-[#0727bd]"
                                }`}
                              >
                                {notice.text}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        {editable && (
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <button
                              type="submit"
                              disabled={requestState !== "IDLE"}
                              className="min-h-11 rounded-lg border border-black bg-white px-5 py-2 font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
                            >
                              {requestState === "SAVING" ? "Saving…" : "Save Draft"}
                            </button>
                            <button
                              ref={reviewButtonRef}
                              type="button"
                              onClick={reviewSubmission}
                              disabled={requestState !== "IDLE"}
                              className="min-h-11 rounded-lg border border-black bg-black px-5 py-2 font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
                            >
                              Review &amp; Submit
                            </button>
                          </div>
                        )}
                      </div>
                    </section>
                      </div>
                      <JudgeBallotSidebarNav
                        items={ballotNav.items}
                        scoredCount={ballotNav.scoredCount}
                        totalScores={ballotNav.totalScores}
                        activeId={ballotNav.activeId}
                        prosecutionTotal={preview.prosecutionTotal}
                        defenseTotal={preview.defenseTotal}
                        differential={preview.differential}
                        dirty={dirty}
                        editable={editable}
                        saving={requestState === "SAVING"}
                        disabled={requestState !== "IDLE"}
                        onSelect={ballotNav.setActiveId}
                      />
                    </div>
                  </form>
          </section>
        ) : selectedTournament ? (
          <>
            <section className="flex flex-wrap gap-x-8 gap-y-3 border-b border-neutral-300 py-4 text-sm">
              <div>
                <span className="block text-xs text-neutral-500">Tournament</span>
                <strong className="mt-1 block">{selectedTournament.name}</strong>
              </div>
              <div>
                <span className="block text-xs text-neutral-500">Format</span>
                <strong className="mt-1 block">{selectedTournament.format}</strong>
              </div>
              <div>
                <span className="block text-xs text-neutral-500">Rounds</span>
                <strong className="mt-1 block">{selectedTournament.rounds}</strong>
              </div>
            </section>

            <JudgeAvailabilityConflicts
              key={selectedTournament.id}
              tournamentId={selectedTournament.id}
              onSessionLost={() => setPageState("SIGNED_OUT")}
            />

            <JudgeRoundOverview
              tournament={selectedTournament}
              entries={entries}
              assignmentState={assignmentState}
              assignmentError={assignmentError}
              disabled={requestState !== "IDLE" || confirmingSubmission}
              onOpen={openBallot}
              onRetry={() => void loadTournament(selectedTournament.id, { skipWarning: true })}
            />
          </>
        ) : null}
      </div>

      {confirmingSubmission && selectedEntry && (
        <SubmissionConfirmation
          preview={preview}
          submitting={requestState === "SUBMITTING"}
          onCancel={dismissSubmission}
          onConfirm={() => void confirmSubmission()}
        />
      )}
    </TournamentOperationsShell>
  );
}

// Judge Portal landing: every round of the tournament, the pairings assigned
// to this Judge in each round, and each Ballot's status. Opening a pairing
// shows its Ballot full width; "Back to Judge Portal" returns here.
function JudgeRoundOverview(props: Readonly<{
  tournament: TournamentOption;
  entries: readonly PairingEntry[];
  assignmentState: AssignmentState;
  assignmentError: AssignmentError | null;
  disabled: boolean;
  onOpen: (entry: PairingEntry) => void;
  onRetry: () => void;
}>) {
  const preliminary = (round: number) =>
    props.entries.filter(
      (entry) => !entry.pairing.isChampionship && entry.pairing.roundNumber === round
    );
  const knownRounds = Array.from({ length: props.tournament.rounds }, (_, index) => index + 1);
  const extraRounds = [
    ...new Set(
      props.entries
        .filter(
          (entry) =>
            !entry.pairing.isChampionship &&
            !knownRounds.includes(entry.pairing.roundNumber)
        )
        .map((entry) => entry.pairing.roundNumber)
    ),
  ].sort((a, b) => a - b);
  const groups = [
    ...[...knownRounds, ...extraRounds].map((round) => ({
      key: `round-${round}`,
      label: `Round ${round}`,
      entries: preliminary(round),
    })),
    ...(props.entries.some((entry) => entry.pairing.isChampionship)
      ? [
          {
            key: "championship",
            label: "Championship",
            entries: props.entries.filter((entry) => entry.pairing.isChampionship),
          },
        ]
      : []),
  ];

  return (
    <section className="mt-8" aria-labelledby="judge-rounds-title">
      <div className="flex items-end justify-between gap-4 border-b border-black pb-3">
        <div>
          <h2 id="judge-rounds-title" className="text-lg font-semibold">
            Rounds
          </h2>
          <p className="mt-1 text-sm text-neutral-600">
            Select the round you are scoring to open its Ballot.
          </p>
        </div>
        {props.assignmentState === "READY" ? (
          <span className="whitespace-nowrap text-xs text-neutral-500">
            {props.entries.length} assigned
          </span>
        ) : null}
      </div>

      {props.assignmentState === "LOADING" ? (
        <p role="status" className="border-b border-neutral-200 py-5 text-sm text-neutral-600">
          Loading your pairings…
        </p>
      ) : props.assignmentState === "ERROR" ? (
        <div className="border-b border-neutral-200 py-5">
          <p className="text-sm font-medium">
            {props.assignmentError === "FORBIDDEN"
              ? "Judge access is not available for this tournament."
              : "Your assigned pairings could not be loaded."}
          </p>
          <button
            type="button"
            onClick={props.onRetry}
            className="mt-4 min-h-10 rounded-lg border border-black px-3 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
          >
            Try again
          </button>
        </div>
      ) : props.assignmentState === "EMPTY" ? (
        <p className="border-b border-neutral-200 py-5 text-sm leading-6 text-neutral-600">
          No current pairings are assigned to you in this tournament.
        </p>
      ) : props.assignmentState === "READY" ? (
        <ol className="divide-y divide-neutral-200">
          {groups.map((group) => (
            <li
              key={group.key}
              data-round-group={group.key}
              className="grid gap-3 py-4 sm:grid-cols-[8rem_minmax(0,1fr)] sm:items-start"
            >
              <h3 className="pt-3 text-base font-semibold">{group.label}</h3>
              {group.entries.length === 0 ? (
                <p className="py-3 text-sm text-neutral-500">No assignment</p>
              ) : (
                <div className="space-y-2">
                  {group.entries.map((entry) => (
                    <button
                      key={entry.pairing.id}
                      type="button"
                      disabled={props.disabled}
                      onClick={() => props.onOpen(entry)}
                      aria-label={`${group.label} · ${entry.pairing.room || "Room not assigned"} · ${entry.pairing.prosecutionTeam.teamNumber} v. ${entry.pairing.defenseTeam.teamNumber} · ${lifecycleLabel(entry.ballot)}`}
                      className="group flex w-full flex-col gap-2 rounded-lg border border-neutral-300 px-4 py-3 text-left hover:border-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-wait disabled:opacity-70 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <span className="min-w-0">
                        <span className="block font-semibold">
                          {entry.pairing.room || "Room not assigned"}
                        </span>
                        <span className="mt-0.5 block text-sm text-neutral-600">
                          <CaseSideMark side="P" /> · {teamLabel(entry.pairing.prosecutionTeam)} v.{" "}
                          <CaseSideMark side="D" /> · {teamLabel(entry.pairing.defenseTeam)}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-3">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${lifecycleClass(
                            entry.ballot
                          )}`}
                        >
                          {lifecycleLabel(entry.ballot)}
                        </span>
                        <span className="text-sm font-semibold text-[#0727bd]" aria-hidden="true">
                          {entry.ballot?.lifecycleStatus === "SUBMITTED" ? "View Ballot" : "Open Ballot"} →
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function BallotHeading(props: Readonly<{
  entry: PairingEntry;
  requestState: RequestState;
  onRefresh: () => void;
  children?: ReactNode;
}>) {
  return (
    <section className="border-b border-neutral-300 pb-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-semibold tracking-tight">
              {props.entry.pairing.isChampionship
                ? "Championship Ballot"
                : `Round ${props.entry.pairing.roundNumber} Ballot`}
            </h1>
            <span className="rounded-full border border-black px-2.5 py-0.5 text-xs font-semibold">
              {lifecycleLabel(props.entry.ballot)}
            </span>
          </div>
          <p className="mt-2 text-sm">
            {props.entry.pairing.room || "Room not assigned"}
            {props.entry.ballot?.judgeName
              ? ` · Judge ${props.entry.ballot.judgeName}`
              : ""}
          </p>
          {props.entry.ballot?.lifecycleStatus === "REOPENED" && (
            <p className="mt-3 border-l-4 border-black pl-3 text-sm font-medium">
              This Ballot was reopened by an administrator. Review, save, and
              formally resubmit it.
            </p>
          )}
          {props.entry.ballot?.lifecycleStatus === "SUBMITTED" && (
            <p className="mt-3 text-sm font-medium">
              Submitted Ballots are locked. Contact a tournament administrator
              if a correction is required.
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={props.onRefresh}
            disabled={props.requestState !== "IDLE"}
            className="min-h-11 rounded-lg border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
          >
            Refresh
          </button>
        </div>
      </div>
      {props.children ? <div className="mt-4">{props.children}</div> : null}
    </section>
  );
}

// The Ballot in trial order, one full-width section per part of the trial:
// π Opening, Δ Opening, π Case-in-Chief, Δ Case-in-Chief, π Closing,
// Δ Closing. Layout only: each field keeps its own key, so the team that
// receives a score is exactly what it was in the side-by-side Ballot (for
// example, a Crossing Attorney inside the π Case-in-Chief is a Δ score).
function TrialSequenceScoreSheet(props: Readonly<{
  entry: PairingEntry;
  format: "4v4" | "6v6";
  fields: readonly ScoreField[];
  totals: Readonly<Record<"P" | "D", number>>;
  disabled: boolean;
  onChange: (key: string, field: "value" | "comment", value: string) => void;
  participantsEditable: boolean;
  rosterSaves: Readonly<Record<string, RosterSaveState>>;
  onSelectParticipant: ParticipantSelection;
}>) {
  const { pairing } = props.entry;
  const fieldByKey = new Map(props.fields.map((field) => [field.key, field]));
  const participantFor = (field: ScoreField): ParticipantContext | undefined => {
    const role = rosterRoleForCategory(field.category);
    if (!role) return undefined;
    return {
      role,
      team: field.side === "P" ? pairing.prosecutionTeam : pairing.defenseTeam,
      assignment: findRoleAssignment(pairing.roleAssignments, field.side, role, field.slot),
      members: pairing.teamMembers.filter(
        (member) => member.side === field.side && member.id
      ),
      // Selection needs member IDs from the server and an open Ballot.
      selectable:
        props.participantsEditable &&
        pairing.teamMembers.some((member) => member.id),
      save: props.rosterSaves[rosterSaveKey(pairing.id, field.side, role, field.slot)],
    };
  };
  const scoreInput = (key: string, witnessSide?: "P" | "D", layout?: "row") => {
    const field = fieldByKey.get(key);
    return field ? (
      <ScoreInput
        key={field.key}
        field={field}
        witnessSide={witnessSide}
        layout={layout}
        disabled={props.disabled}
        onChange={props.onChange}
        participant={participantFor(field)}
        onSelectParticipant={props.onSelectParticipant}
      />
    ) : null;
  };
  const sections = trialSequenceSections(props.format);
  const openingSections = sections.filter((section) => section.phase === "opening");
  const caseSections = sections.filter((section) => section.phase === "case_in_chief");
  const closingSections = sections.filter((section) => section.phase === "closing");

  const renderSpeechSection = (section: (typeof sections)[number]) => {
    const side = caseSideLabel(section.side);
    const team = section.side === "P" ? pairing.prosecutionTeam : pairing.defenseTeam;
    const headingId = `judge-section-${section.id.replace(":", "-")}`;
    return (
      <section
        key={section.id}
        aria-labelledby={headingId}
        data-trial-section={section.id}
        className={`min-w-0 border-t-4 pt-4 ${
          section.side === "P" ? "border-black" : "border-[#0727bd]"
        }`}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id={headingId} className="text-lg font-semibold leading-snug">
            <span className={section.side === "P" ? "text-black" : "text-[#0727bd]"}>
              {side.full}
            </span>
            {" "}
            <span className="text-neutral-400">—</span>
            {" "}
            {section.title}
          </h2>
          <p className="text-sm text-neutral-700">{teamLabel(team)}</p>
        </div>
        <div className="mt-4">{section.keys.map((key) => scoreInput(key))}</div>
        {section.phase === "closing" ? (
          <p
            className="mt-4 flex items-baseline justify-end gap-3 border-t border-neutral-200 pt-3"
            data-side-total={section.side}
          >
            <span className="text-sm font-medium text-neutral-600">
              {side.full} total
            </span>
            <strong className="text-2xl tabular-nums">{props.totals[section.side]}</strong>
          </p>
        ) : null}
      </section>
    );
  };

  return (
    <div className="space-y-8" data-trial-sequence="">
      <div
        id="judge-section-openings"
        className="grid scroll-mt-20 gap-6 md:grid-cols-2 lg:scroll-mt-6"
      >
        {openingSections.map(renderSpeechSection)}
      </div>

      {caseSections.map((section) => {
        const side = caseSideLabel(section.side);
        const team = section.side === "P" ? pairing.prosecutionTeam : pairing.defenseTeam;
        const headingId = `judge-section-${section.id.replace(":", "-")}`;
        return (
          <section
            key={section.id}
            aria-labelledby={headingId}
            data-trial-section={section.id}
            className={`min-w-0 border-t-4 pt-4 ${
              section.side === "P" ? "border-black" : "border-[#0727bd]"
            }`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
              <h2 id={headingId} className="text-lg font-semibold leading-snug">
                <span className={section.side === "P" ? "text-black" : "text-[#0727bd]"}>
                  {side.full}
                </span>
                {" "}
                <span className="text-neutral-400">—</span>
                {" "}
                {section.title}
              </h2>
              <p className="text-sm text-neutral-700">{teamLabel(team)}</p>
            </div>
            <div className="mt-4 space-y-6">
              {section.witnesses.map((witness) => (
                <fieldset
                  key={witness.slot}
                  id={`judge-witness-${section.side}-${witness.slot}`}
                  data-witness-block={`${section.side}:${witness.slot}`}
                  className="min-w-0 scroll-mt-20 border-t border-neutral-200 pt-4 lg:scroll-mt-6"
                >
                  <legend className="float-left mb-3 w-full text-base font-semibold text-black">
                    <span className="sr-only">{side.name} </span>
                    Witness {witness.slot}
                  </legend>
                  {/* Row 1 is the direct examination, row 2 the cross. */}
                  <div className="clear-both grid gap-x-6 gap-y-5 md:grid-cols-2">
                    {witness.keys.map((key) => scoreInput(key, section.side))}
                  </div>
                </fieldset>
              ))}
            </div>
          </section>
        );
      })}

      <div
        id="judge-section-closings"
        className="grid scroll-mt-20 gap-6 md:grid-cols-2 lg:scroll-mt-6"
      >
        {closingSections.map(renderSpeechSection)}
      </div>
    </div>
  );
}

type ParticipantContext = Readonly<{
  role: RosterRole;
  team: JudgePairing["prosecutionTeam"];
  assignment: JudgeRoleAssignment | undefined;
  members: readonly JudgeTeamMember[];
  selectable: boolean;
  save: RosterSaveState | undefined;
}>;

function ScoreInput(props: Readonly<{
  field: ScoreField;
  witnessSide?: "P" | "D";
  // "row" (Opening and Closing): participant and score share one row, about
  // 2:1, with Comments full width underneath. "stacked": witness groups.
  layout?: "stacked" | "row";
  disabled: boolean;
  onChange: (key: string, field: "value" | "comment", value: string) => void;
  participant?: ParticipantContext;
  onSelectParticipant: ParticipantSelection;
}>) {
  // Accessible names spell the side out ("Plaintiff"); visible labels use π/Δ.
  const side = caseSideName(props.field.side);
  const witnessContext = props.witnessSide
    ? ` for ${caseSideName(props.witnessSide)} Witness ${props.field.slot}`
    : "";
  const crossSideLabel =
    props.witnessSide && props.field.side !== props.witnessSide
      ? `${caseSideLabel(props.field.side).full} score`
      : null;
  const inputId = `judge-score-${props.field.key.replaceAll(":", "-")}`;
  const commentId = `${inputId}-comment`;
  const participantName = props.participant
    ? (props.participant.assignment?.participantName ?? null)
    : props.field.participantName;
  const row = props.layout === "row";
  const participantControl = props.participant?.selectable ? (
    <ParticipantSelect
      field={props.field}
      participant={props.participant}
      label={`${side} ${props.field.label} participant${witnessContext}`}
      showTeam={Boolean(crossSideLabel)}
      tall={row}
      onSelect={props.onSelectParticipant}
    />
  ) : (
    <span
      className={`mt-1 block ${
        row ? "flex min-h-12 items-center text-sm" : "text-xs"
      } ${
        participantName
          ? "font-medium text-black"
          : "font-normal text-amber-800"
      }`}
      data-participant-state={participantName ? "assigned" : "unassigned"}
      data-participant-for={props.field.key}
    >
      {participantName ?? "Unassigned participant"}
    </span>
  );
  const scoreControl = (
    <input
      id={inputId}
      aria-label={`${side} ${props.field.label} score${witnessContext}`}
      {...SCORE_INPUT_ATTRIBUTES}
      value={props.field.value}
      disabled={props.disabled}
      data-score-key={props.field.key}
      onChange={(event) => {
        const value = acceptedScoreInput(event.target.value);
        if (value !== null) props.onChange(props.field.key, "value", value);
      }}
      className={`${row ? "mt-1" : "mt-2"} min-h-12 w-full rounded-lg border border-neutral-300 bg-white px-3 text-lg font-semibold tabular-nums text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50 disabled:text-black`}
      placeholder="0–10"
    />
  );
  const commentControl = (
    <>
      <label
        htmlFor={commentId}
        className={`block text-xs font-medium text-neutral-600 ${row ? "mt-3" : "mt-2 @2xl:mt-0"}`}
      >
        Comments
      </label>
      <AutoSizeTextarea
        id={commentId}
        aria-label={`${side} ${props.field.label} comments${witnessContext}`}
        minRows={2}
        value={props.field.comment}
        disabled={props.disabled}
        data-score-comment-key={props.field.key}
        onChange={(event) =>
          props.onChange(props.field.key, "comment", event.target.value)
        }
        placeholder="Optional"
        className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm leading-5 text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
      />
    </>
  );
  if (row) {
    // The section heading already names the part of the trial, so the three
    // controls carry matching small labels: Participant, Score, Comments.
    return (
      <div className="min-w-0 text-sm" data-score-field={props.field.key} data-score-layout="row">
        <div className="grid gap-x-4 gap-y-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0" data-score-part="participant">
            <span className="block text-xs font-medium text-neutral-600">Participant</span>
            {participantControl}
          </div>
          <div className="min-w-0" data-score-part="score">
            <label htmlFor={inputId} className="block text-xs font-medium text-neutral-600">
              Score
            </label>
            {scoreControl}
          </div>
        </div>
        {commentControl}
      </div>
    );
  }
  return (
    // Stacked in narrow spaces (phones, witness groups); in a wide space the
    // Comments box sits beside the participant and score.
    <div className="@container min-w-0 text-sm" data-score-field={props.field.key}>
      <div className="grid gap-x-6 @2xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          <label htmlFor={inputId} className="block font-semibold text-black">
            {props.field.label}
            {crossSideLabel ? (
              <>
                <span aria-hidden="true" className="mx-1.5 text-xs font-normal text-neutral-400">·</span>
                <span className="text-xs font-normal text-neutral-600">{crossSideLabel}</span>
              </>
            ) : null}
          </label>
          {participantControl}
          {scoreControl}
        </div>
        <div className="min-w-0">{commentControl}</div>
      </div>
    </div>
  );
}

// Participant picker beside one score category. Options are the imported
// members of the team performing this side (for a Crossing Attorney, the
// crossing team, not the witness's team). The same member may hold several
// roles. The select shows the pending choice while saving; the recorded roster
// changes only after the server confirms it.
function ParticipantSelect(props: Readonly<{
  field: ScoreField;
  participant: ParticipantContext;
  label: string;
  showTeam: boolean;
  // Full-height control (Opening and Closing rows, beside the score input).
  tall?: boolean;
  onSelect: ParticipantSelection;
}>) {
  const { field, participant } = props;
  const saving = participant.save?.state === "SAVING";
  const recordedId = participant.assignment?.memberId ?? "";
  const value = saving ? (participant.save?.pendingMemberId ?? "") : recordedId;
  const listed = participant.members.some((member) => member.id === recordedId);
  // Visible caption uses π/Δ; the accessible name spells the side out.
  const teamName = `Team ${participant.team.teamNumber} · ${caseSideLabel(field.side).full}`;
  const teamAccessibleName = `Team ${participant.team.teamNumber} · ${caseSideName(field.side)}`;
  const statusId = `judge-participant-${field.key.replaceAll(":", "-")}-status`;
  const status = participant.save;
  const statusClass =
    status?.state === "SAVED"
      ? "text-green-800"
      : status?.state === "SAVING"
        ? "text-neutral-600"
        : "text-red-700";
  return (
    <div className="mt-1">
      <select
        aria-label={`${props.label} (${teamAccessibleName})`}
        aria-describedby={status ? statusId : undefined}
        value={value}
        disabled={saving}
        data-participant-for={field.key}
        data-participant-state={participant.assignment ? "assigned" : "unassigned"}
        onChange={(event) =>
          props.onSelect(
            field.side,
            participant.role,
            field.slot,
            event.target.value || null
          )
        }
        className={`${
          props.tall ? "min-h-12 rounded-lg px-3 text-sm" : "min-h-9 rounded-md px-2 text-xs"
        } w-full min-w-0 border bg-white focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:cursor-wait disabled:bg-neutral-50 ${
          participant.assignment
            ? "border-neutral-300 font-medium text-black"
            : "border-amber-300 text-amber-900"
        }`}
      >
        <option value="">Unassigned participant</option>
        {participant.assignment && recordedId && !listed ? (
          <option value={recordedId}>{participant.assignment.participantName}</option>
        ) : null}
        {participant.members.map((member) => (
          <option key={member.id} value={member.id}>
            {member.name}
          </option>
        ))}
      </select>
      {props.showTeam || status ? (
        <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
          {props.showTeam ? (
            <span className="text-neutral-600">{teamName}</span>
          ) : (
            <span />
          )}
          {status ? (
            <span
              id={statusId}
              role="status"
              data-participant-save={status.state}
              className={statusClass}
            >
              {status.message}
              {status.state === "ERROR" && status.retryMemberId !== undefined ? (
                <button
                  type="button"
                  onClick={() =>
                    props.onSelect(field.side, participant.role, field.slot, status.retryMemberId ?? null)
                  }
                  className="ml-2 font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                >
                  Retry
                </button>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

type AwardChange = (
  key: string,
  patch: Partial<Pick<AwardField, "side" | "studentName">>
) => void;

function AwardSection(props: Readonly<{
  pairing: JudgePairing;
  fields: readonly AwardField[];
  disabled: boolean;
  onChange: AwardChange;
}>) {
  // With imported members, each rank is one student picker and the side
  // follows the chosen student's team. Only a pairing with no imported
  // members falls back to a typed name, which still needs its side.
  const pickFromMembers = props.pairing.teamMembers.length > 0;
  return (
    <section
      id="judge-section-awards"
      className="scroll-mt-20 border-t-4 border-neutral-300 pt-4 lg:scroll-mt-6"
      data-trial-section="awards"
    >
      <h2 className="text-lg font-semibold leading-snug">Individual Awards</h2>
      <p className="mt-1 text-sm text-neutral-700">
        Optional. Enter up to four ranked attorneys and four ranked witnesses.
        Rank 1 is highest.
      </p>
      <div className="mt-4 grid gap-5 xl:grid-cols-2">
        {(["attorney", "witness"] as const).map((category) => (
          <fieldset key={category} className="min-w-0">
            <legend className="mb-3 font-semibold">
              {category === "attorney"
                ? "Outstanding Attorneys"
                : "Outstanding Witnesses"}
            </legend>
            <div className="space-y-3">
              {props.fields
                .filter((award) => award.category === category)
                .map((award) => (
                  <div
                    key={award.key}
                    className={`grid gap-2 sm:items-center ${
                      pickFromMembers
                        ? "sm:grid-cols-[4rem_1fr]"
                        : "sm:grid-cols-[4rem_6rem_1fr]"
                    }`}
                  >
                    <span className="text-sm font-semibold">Rank {award.rank}</span>
                    {pickFromMembers ? (
                      <AwardStudentSelect
                        award={award}
                        awards={props.fields}
                        pairing={props.pairing}
                        disabled={props.disabled}
                        onChange={props.onChange}
                      />
                    ) : (
                      <>
                        <select
                          aria-label={`${category} rank ${award.rank} side`}
                          value={award.side}
                          disabled={props.disabled}
                          onChange={(event) =>
                            props.onChange(award.key, {
                              side: event.target.value as AwardField["side"],
                            })
                          }
                          className="min-h-11 rounded-lg border border-neutral-300 bg-white px-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
                        >
                          <option value="">Side</option>
                          <option value="P">P</option>
                          <option value="D">D</option>
                        </select>
                        <input
                          aria-label={`${category} rank ${award.rank} student name`}
                          value={award.studentName}
                          disabled={props.disabled}
                          onChange={(event) =>
                            props.onChange(award.key, { studentName: event.target.value })
                          }
                          className="min-h-11 rounded-lg border border-neutral-300 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
                          placeholder="Student name"
                        />
                      </>
                    )}
                  </div>
                ))}
            </div>
          </fieldset>
        ))}
      </div>
    </section>
  );
}

// Award picker for Judges: candidates are the complete imported TeamMember
// lists of this pairing's two teams, in both categories, labelled with the
// team and side. Choosing a student sets the nomination's side (and so its
// team) from that student's team; the stored nomination is the same plain
// name and side as before, so existing Ballots and award tallies are
// unchanged. A saved name that is no longer in the list stays selectable so
// reopening a Ballot never silently drops a nomination.
function AwardStudentSelect(props: Readonly<{
  award: AwardField;
  awards: readonly AwardField[];
  pairing: JudgePairing;
  disabled: boolean;
  onChange: AwardChange;
}>) {
  const { award } = props;
  const candidates = awardCandidates(award, props.awards, props.pairing);
  const value = award.studentName ? `${award.side}:${award.studentName}` : "";
  const listed = candidates.some((member) => `${member.side}:${member.name}` === value);
  const team = (side: "P" | "D") =>
    `Team ${(side === "P" ? props.pairing.prosecutionTeam : props.pairing.defenseTeam).teamNumber} · ${
      caseSideLabel(side).full
    }`;
  return (
    <select
      aria-label={`${award.category} rank ${award.rank} student name`}
      value={value}
      disabled={props.disabled}
      data-award-student={award.key}
      onChange={(event) => {
        const next = event.target.value;
        if (!next) {
          props.onChange(award.key, { side: "", studentName: "" });
          return;
        }
        const separator = next.indexOf(":");
        props.onChange(award.key, {
          side: next.slice(0, separator) as "P" | "D",
          studentName: next.slice(separator + 1),
        });
      }}
      className="min-h-11 w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
    >
      <option value="">Select student</option>
      {award.studentName && !listed ? (
        <option value={value}>
          {award.side ? `${award.studentName} — ${team(award.side)}` : award.studentName}
        </option>
      ) : null}
      {candidates.map((member) => (
        <option key={`${member.side}:${member.name}`} value={`${member.side}:${member.name}`}>
          {member.name} — {team(member.side)}
        </option>
      ))}
    </select>
  );
}

function SubmissionConfirmation(props: Readonly<{
  preview: ReturnType<typeof calculateBallotPreview>;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    cancelButtonRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="submit-ballot-title"
      onCancel={(event) => {
        if (props.submitting) {
          event.preventDefault();
          return;
        }
        props.onCancel();
      }}
      className="m-auto w-full max-w-lg bg-transparent p-0 text-black backdrop:bg-black/45"
    >
      <section
        className="w-full border border-black bg-white p-5 sm:max-w-lg"
      >
        <h2 id="submit-ballot-title" className="text-2xl font-semibold">
          Submit this Ballot?
        </h2>
        <p className="mt-2 text-sm leading-6">
          Submission locks Judge editing unless an administrator reopens this
          exact Ballot.
        </p>
        <dl className="mt-5 grid grid-cols-2 gap-3 border-y border-black py-4 text-sm">
          <div>
            <dt>{caseSideLabel("P").full} total</dt>
            <dd className="text-2xl font-semibold">
              {props.preview.prosecutionTotal}
            </dd>
          </div>
          <div>
            <dt>{caseSideLabel("D").full} total</dt>
            <dd className="text-2xl font-semibold">
              {props.preview.defenseTotal}
            </dd>
          </div>
          <div className="col-span-2">
            <dt>Result</dt>
            <dd className="mt-1 font-semibold">
              {resultLabel(props.preview)} · Differential {props.preview.differential}
            </dd>
          </div>
        </dl>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={props.onCancel}
            disabled={props.submitting}
            className="min-h-11 border border-black px-4 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
          >
            Continue editing
          </button>
          <button
            type="button"
            onClick={props.onConfirm}
            disabled={props.submitting}
            className="min-h-11 border border-black bg-black px-4 py-2 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
          >
            {props.submitting ? "Submitting…" : "Submit Ballot"}
          </button>
        </div>
      </section>
    </dialog>
  );
}

function RecoveryBanner(props: Readonly<{
  recovery: RecoveryState;
  disabled: boolean;
  onRestore: () => void;
  onDiscard: () => void;
}>) {
  const when = new Date(props.recovery.draft.savedAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  const offer = props.recovery.mode === "OFFER";
  return (
    <div
      role="status"
      data-ballot-recovery={props.recovery.mode}
      className="flex flex-col gap-3 border-l-4 border-amber-600 bg-amber-50 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="font-medium text-black">
        {offer
          ? `This device has unsaved changes for this Ballot from ${when} that are not in the saved Ballot shown. Restoring replaces what is on screen with those changes.`
          : `Unsaved changes from this device (${when}) were restored. Save Draft to keep them.`}
      </p>
      <div className="flex shrink-0 gap-2">
        {offer ? (
          <button
            type="button"
            onClick={props.onRestore}
            disabled={props.disabled}
            className="min-h-11 rounded-lg border border-black bg-black px-4 py-2 font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
          >
            Restore unsaved changes
          </button>
        ) : null}
        <button
          type="button"
          onClick={props.onDiscard}
          disabled={props.disabled}
          className="min-h-11 rounded-lg border border-black bg-white px-4 py-2 font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
        >
          {offer ? "Discard them" : "Discard restored changes"}
        </button>
      </div>
    </div>
  );
}
