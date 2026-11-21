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
import JudgeBallotFeedbackRecord from "@/components/judge-ballot-print-record";
import JudgeFeedbackExportControls from "@/components/judge-feedback-export-controls";
import TrialTabBrand from "@/components/trialtab-brand";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useTrialTabInterface } from "@/components/trialtab-interface-context";
import {
  awardCandidates,
  buildAwardFields,
  buildScoreFields,
  calculateBallotPreview,
  createJudgeBallotContent,
  loadAssignedJudgePairings,
  loadJudgeBallot,
  loadJudgeTournaments,
  saveJudgeBallot,
  selectAuthorizedJudgeTournament,
  submitJudgeBallot,
  type AwardField,
  type JudgeBallot,
  type JudgePairing,
  type ScoreField,
  type TournamentOption,
} from "@/lib/ballots/judge-ballot-portal";
import {
  buildJudgeFeedbackDocument,
  feedbackCommentsFromScoreFields,
  type FeedbackSide,
} from "@/lib/ballots/judge-ballot-feedback";
import { restoreAuthenticationContext } from "@/lib/identity/authentication-entry-client";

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
  return preview.winner === "P" ? "Prosecution wins" : "Defense wins";
}

function requestMessage(kind: string) {
  if (kind === "CONFLICT") {
    return "This Ballot changed after you opened it. Refresh before making another change.";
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
    () => JSON.stringify({ scoreFields, awardFields, generalComments }),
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
  // Participant-facing feedback export choices belong to one open Ballot; any
  // other Ballot starts with no recipient and General Comments excluded.
  const [feedbackExport, setFeedbackExport] = useState<Readonly<{
    pairingId: string;
    recipient: FeedbackSide | "";
    includeGeneralComments: boolean;
  }>>({ pairingId: "", recipient: "", includeGeneralComments: false });
  const feedbackChoice =
    feedbackExport.pairingId === selectedPairingId
      ? feedbackExport
      : { pairingId: selectedPairingId, recipient: "" as const, includeGeneralComments: false };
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
    (entry: PairingEntry | null, tournament: TournamentOption | undefined) => {
      editorRequestGeneration.current += 1;
      selectedPairingIdRef.current = entry?.pairing.id ?? "";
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
      setSelectedPairingId(entry.pairing.id);
      setScoreFields(scores);
      setAwardFields(awards);
      setGeneralComments(comments);
      setPersistedFingerprint(
        JSON.stringify({
          scoreFields: scores,
          awardFields: awards,
          generalComments: comments,
        })
      );
      setConfirmingSubmission(false);
      setNotice(null);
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
      text: "Your session expired before TrialTab could complete the request. Unsaved changes were not saved. Sign in again and reopen your assignment.",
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
        applyEditor(reopen, options.reopen.tournament);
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
      if (
        dirty &&
        !window.confirm(
          "You have unsaved Ballot changes. Discard them and leave the Judge Portal?"
        )
      ) {
        navigationEvent.preventDefault();
      }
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
      if (
        dirty &&
        !window.confirm(
          "You have unsaved Ballot changes. Discard them and leave the Judge Portal?"
        )
      ) {
        event.preventDefault();
      }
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
    applyEditor(entry, selectedTournament);
    window.scrollTo(0, 0);
  }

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
        applyEditor(null, undefined);
        return;
      }
      if (pairingId && pairingId !== openId) {
        const entry = entriesRef.current.find((candidate) => candidate.pairing.id === pairingId);
        if (entry && !dirtyRef.current) applyEditor(entry, selectedTournamentRef.current);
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
    field: "side" | "studentName",
    value: string
  ) {
    setAwardFields((current) =>
      current.map((award) =>
        award.key === key ? { ...award, [field]: value } : award
      ) as AwardField[]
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
      JSON.stringify({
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
      !window.confirm("Discard unsaved changes and reload the current Ballot?")
    ) {
      return;
    }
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
    applyEditor(updated, selectedTournament);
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
        // ADMIN + JUDGE: return to administration without signing out. The dashboard picks a
        // tournament this account administers and authorizes it on the server.
        hasAdminAccess
          ? { href: "/admin", label: "Admin dashboard" }
          : { href: "/", label: "Home" },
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
                  <form onSubmit={saveDraft} className="space-y-8" data-confidential-scoring="">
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

                    <section className="grid gap-8 xl:grid-cols-2">
                      {(["P", "D"] as const).map((side) => (
                        <TeamScoreSheet
                          key={side}
                          side={side}
                          entry={selectedEntry}
                          format={selectedTournament.format}
                          fields={scoreFields}
                          total={
                            side === "P"
                              ? preview.prosecutionTotal
                              : preview.defenseTotal
                          }
                          disabled={!editable || requestState !== "IDLE"}
                          onChange={updateScore}
                        />
                      ))}
                    </section>

                    <AwardSection
                      pairing={selectedEntry.pairing}
                      fields={awardFields}
                      disabled={!editable || requestState !== "IDLE"}
                      onChange={updateAward}
                    />

                    <section className="border-t border-neutral-300 pt-6">
                      <label htmlFor="judge-comments" className="font-semibold">
                        General comments
                      </label>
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

                    <section className="border-t border-black bg-white py-4">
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
                          Prosecution {teamLabel(entry.pairing.prosecutionTeam)} v. Defense{" "}
                          {teamLabel(entry.pairing.defenseTeam)}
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

function TeamScoreSheet(props: Readonly<{
  side: "P" | "D";
  entry: PairingEntry;
  format: "4v4" | "6v6";
  fields: readonly ScoreField[];
  total: number;
  disabled: boolean;
  onChange: (key: string, field: "value" | "comment", value: string) => void;
}>) {
  const team =
    props.side === "P"
      ? props.entry.pairing.prosecutionTeam
      : props.entry.pairing.defenseTeam;
  const opening = props.fields.find(
    (field) => field.side === props.side && field.category === "opening"
  );
  const closing = props.fields.find(
    (field) => field.side === props.side && field.category === "closing"
  );
  const witnessCount = props.format === "4v4" ? 2 : 3;
  return (
    <div className="min-w-0" data-score-sheet={props.side}>
      <div
        className={`border-t-4 pt-4 ${
          props.side === "P" ? "border-black" : "border-[#0727bd]"
        }`}
      >
        <p
          className={`text-xs font-semibold uppercase tracking-wide ${
            props.side === "P" ? "text-black" : "text-[#0727bd]"
          }`}
        >
          {props.side === "P" ? "Prosecution" : "Defense"}
        </p>
        <h3 className="mt-1 text-lg font-semibold leading-snug">{teamLabel(team)}</h3>
      </div>
      <div className="mt-5 space-y-6">
        {opening && (
          <ScoreInput
            field={opening}
            disabled={props.disabled}
            onChange={props.onChange}
          />
        )}
        {Array.from({ length: witnessCount }, (_, index) => index + 1).map(
          (slot) => {
            const opposite = props.side === "P" ? "D" : "P";
            const keys = [
              `${props.side}:direct_exam:${slot}`,
              `${props.side}:witness_direct:${slot}`,
              `${opposite}:cross_exam:${slot}`,
              `${props.side}:witness_cross:${slot}`,
            ];
            return (
              <fieldset
                key={slot}
                data-witness-block={`${props.side}:${slot}`}
                className="min-w-0 border-t border-neutral-200 pt-4"
              >
                <legend className="float-left mb-3 w-full text-sm font-semibold text-black">
                  {props.side === "P" ? "Prosecution" : "Defense"} Witness {slot}
                </legend>
                <div className="clear-both grid gap-x-4 gap-y-5 sm:grid-cols-2">
                  {keys.map((key) => {
                    const field = props.fields.find(
                      (candidate) => candidate.key === key
                    );
                    return field ? (
                      <ScoreInput
                        key={field.key}
                        field={field}
                        witnessSide={props.side}
                        disabled={props.disabled}
                        onChange={props.onChange}
                      />
                    ) : null;
                  })}
                </div>
              </fieldset>
            );
          }
        )}
        {closing && (
          <ScoreInput
            field={closing}
            disabled={props.disabled}
            onChange={props.onChange}
          />
        )}
      </div>
      <div className="mt-6 flex items-baseline justify-end gap-3 border-t border-neutral-200 pt-3">
        <span className="text-sm font-medium text-neutral-600">Total</span>
        <strong className="text-3xl tabular-nums">{props.total}</strong>
      </div>
    </div>
  );
}

function ScoreInput(props: Readonly<{
  field: ScoreField;
  witnessSide?: "P" | "D";
  disabled: boolean;
  onChange: (key: string, field: "value" | "comment", value: string) => void;
}>) {
  const side = props.field.side === "P" ? "Prosecution" : "Defense";
  const witnessContext = props.witnessSide
    ? ` for ${props.witnessSide === "P" ? "Prosecution" : "Defense"} Witness ${props.field.slot}`
    : "";
  const crossSideLabel =
    props.witnessSide && props.field.side !== props.witnessSide
      ? `${side} score`
      : null;
  const inputId = `judge-score-${props.field.key.replaceAll(":", "-")}`;
  const commentId = `${inputId}-comment`;
  return (
    <div className="min-w-0 text-sm" data-score-field={props.field.key}>
      <label htmlFor={inputId} className="block">
        <span className="block font-semibold text-black">
          {props.field.label}
          {crossSideLabel ? (
            <>
              <span aria-hidden="true" className="mx-1.5 text-xs font-normal text-neutral-400">·</span>
              <span className="text-xs font-normal text-neutral-600">{crossSideLabel}</span>
            </>
          ) : null}
        </span>
        <span
          className={`mt-1 block text-xs ${
            props.field.participantName
              ? "font-medium text-black"
              : "font-normal text-amber-800"
          }`}
          data-participant-state={
            props.field.participantName ? "assigned" : "unassigned"
          }
          data-participant-for={props.field.key}
        >
          {props.field.participantName ?? "Unassigned participant"}
        </span>
      </label>
      <input
        id={inputId}
        aria-label={`${side} ${props.field.label} score${witnessContext}`}
        type="number"
        inputMode="numeric"
        min={0}
        max={10}
        step={1}
        value={props.field.value}
        disabled={props.disabled}
        data-score-key={props.field.key}
        onChange={(event) =>
          props.onChange(props.field.key, "value", event.target.value)
        }
        className="mt-2 min-h-12 w-full rounded-lg border border-neutral-300 bg-white px-3 text-lg font-semibold tabular-nums text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50 disabled:text-black"
        placeholder="0–10"
      />
      <label
        htmlFor={commentId}
        className="mt-2 block text-xs font-medium text-neutral-600"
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
    </div>
  );
}

function AwardSection(props: Readonly<{
  pairing: JudgePairing;
  fields: readonly AwardField[];
  disabled: boolean;
  onChange: (
    key: string,
    field: "side" | "studentName",
    value: string
  ) => void;
}>) {
  return (
    <section className="border-t border-neutral-300 pt-6">
      <h3 className="text-lg font-semibold">Individual Awards</h3>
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
                    className="grid gap-2 sm:grid-cols-[4rem_6rem_1fr] sm:items-center"
                  >
                    <span className="text-sm font-semibold">Rank {award.rank}</span>
                    <select
                      aria-label={`${category} rank ${award.rank} side`}
                      value={award.side}
                      // With member lists the side follows the chosen student;
                      // it stays editable only for a saved name not on the list.
                      disabled={
                        props.disabled ||
                        (props.pairing.teamMembers.length > 0 &&
                          !(
                            award.studentName &&
                            !props.pairing.teamMembers.some(
                              (member) =>
                                member.side === award.side &&
                                member.name === award.studentName
                            )
                          ))
                      }
                      onChange={(event) =>
                        props.onChange(award.key, "side", event.target.value)
                      }
                      className="min-h-11 rounded-lg border border-neutral-300 bg-white px-2 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
                    >
                      <option value="">Side</option>
                      <option value="P">P</option>
                      <option value="D">D</option>
                    </select>
                    {props.pairing.teamMembers.length > 0 ? (
                      <AwardStudentSelect
                        award={award}
                        awards={props.fields}
                        pairing={props.pairing}
                        disabled={props.disabled}
                        onChange={props.onChange}
                      />
                    ) : (
                      <input
                        aria-label={`${category} rank ${award.rank} student name`}
                        value={award.studentName}
                        disabled={props.disabled}
                        onChange={(event) =>
                          props.onChange(award.key, "studentName", event.target.value)
                        }
                        className="min-h-11 rounded-lg border border-neutral-300 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
                        placeholder="Student name"
                      />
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
// lists of this pairing's two teams, in both categories. The stored value is
// the plain student name, exactly as before, so existing Ballots and award
// tallies are unchanged. A saved name that is no longer in the list stays
// selectable so reopening a Ballot never silently drops a nomination.
function AwardStudentSelect(props: Readonly<{
  award: AwardField;
  awards: readonly AwardField[];
  pairing: JudgePairing;
  disabled: boolean;
  onChange: (key: string, field: "side" | "studentName", value: string) => void;
}>) {
  const { award } = props;
  const candidates = awardCandidates(award, props.awards, props.pairing);
  const value = award.studentName ? `${award.side}:${award.studentName}` : "";
  const listed = candidates.some((member) => `${member.side}:${member.name}` === value);
  const team = (side: "P" | "D") =>
    `Team ${(side === "P" ? props.pairing.prosecutionTeam : props.pairing.defenseTeam).teamNumber} · ${
      side === "P" ? "Prosecution" : "Defense"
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
          props.onChange(award.key, "studentName", "");
          props.onChange(award.key, "side", "");
          return;
        }
        const side = next.slice(0, next.indexOf(":"));
        const name = next.slice(next.indexOf(":") + 1);
        // The side always follows the chosen student's team.
        props.onChange(award.key, "side", side);
        props.onChange(award.key, "studentName", name);
      }}
      className="min-h-11 w-full min-w-0 rounded-lg border border-neutral-300 bg-white px-3 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-50"
    >
      <option value="">Select student</option>
      {award.studentName && !listed ? (
        <option value={value}>{award.studentName}</option>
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
            <dt>Prosecution total</dt>
            <dd className="text-2xl font-semibold">
              {props.preview.prosecutionTotal}
            </dd>
          </div>
          <div>
            <dt>Defense total</dt>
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
