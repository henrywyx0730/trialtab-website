"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";

import TrialTabBrand from "@/components/trialtab-brand";
import {
  buildAwardFields,
  buildScoreFields,
  calculateBallotPreview,
  createJudgeBallotContent,
  loadAssignedJudgePairings,
  loadJudgeBallot,
  loadJudgeTournaments,
  saveJudgeBallot,
  submitJudgeBallot,
  type AwardField,
  type JudgeBallot,
  type JudgePairing,
  type ScoreField,
  type TournamentOption,
} from "@/lib/ballots/judge-ballot-portal";
import { restoreAuthenticationContext } from "@/lib/identity/authentication-entry-client";

type PageState = "CHECKING" | "SIGNED_OUT" | "READY" | "UNAVAILABLE";
type RequestState = "IDLE" | "LOADING" | "SAVING" | "SUBMITTING";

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

export default function JudgePortal() {
  const [pageState, setPageState] = useState<PageState>("CHECKING");
  const [requestState, setRequestState] = useState<RequestState>("IDLE");
  const [tournaments, setTournaments] = useState<readonly TournamentOption[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [entries, setEntries] = useState<readonly PairingEntry[]>([]);
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [scoreFields, setScoreFields] = useState<readonly ScoreField[]>([]);
  const [awardFields, setAwardFields] = useState<readonly AwardField[]>([]);
  const [generalComments, setGeneralComments] = useState("");
  const [persistedFingerprint, setPersistedFingerprint] = useState("");
  const [message, setMessage] = useState("");
  const [confirmingSubmission, setConfirmingSubmission] = useState(false);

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

  const applyEditor = useCallback(
    (entry: PairingEntry | null, tournament: TournamentOption | undefined) => {
      if (!entry || !tournament) {
        setSelectedPairingId("");
        setScoreFields([]);
        setAwardFields([]);
        setGeneralComments("");
        setPersistedFingerprint("");
        setConfirmingSubmission(false);
        return;
      }
      const scores = buildScoreFields(tournament.format, entry.ballot?.scores);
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
      setMessage("");
    },
    []
  );

  const handleAuthenticationRequired = useCallback(() => {
    setPageState("SIGNED_OUT");
    setTournaments([]);
    setEntries([]);
    applyEditor(null, undefined);
    setMessage("Your session has expired. Sign in again to continue.");
  }, [applyEditor]);

  const loadTournament = useCallback(
    async (tournamentId: string, options?: { skipWarning?: boolean }) => {
      if (dirty && !options?.skipWarning) {
        const leave = window.confirm(
          "You have unsaved Ballot changes. Discard them and change tournaments?"
        );
        if (!leave) return;
      }

      setSelectedTournamentId(tournamentId);
      setEntries([]);
      applyEditor(null, undefined);
      if (!tournamentId) return;

      setRequestState("LOADING");
      setMessage("");
      const pairingResult = await loadAssignedJudgePairings(tournamentId);
      if (pairingResult.kind === "AUTHENTICATION_REQUIRED") {
        setRequestState("IDLE");
        handleAuthenticationRequired();
        return;
      }
      if (pairingResult.kind !== "OK") {
        setRequestState("IDLE");
        setMessage(
          pairingResult.kind === "FORBIDDEN"
            ? "No active Judge identity is available for this tournament."
            : requestMessage(pairingResult.kind)
        );
        return;
      }

      const ballotResults = await Promise.all(
        pairingResult.pairings.map(async (pairing) => ({
          pairing,
          result: await loadJudgeBallot(pairing.id),
        }))
      );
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
        setMessage(
          "TrialTab could not load every assigned Ballot. Refresh before scoring."
        );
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
      if (nextEntries.length === 0) {
        setMessage("No current Pairings are assigned to you in this tournament.");
      }
    },
    [applyEditor, dirty, handleAuthenticationRequired]
  );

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
      setPageState("READY");
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [dirty]);

  function selectPairing(entry: PairingEntry) {
    if (entry.pairing.id === selectedPairingId) return;
    if (
      dirty &&
      !window.confirm(
        "You have unsaved Ballot changes. Discard them and open another Pairing?"
      )
    ) {
      return;
    }
    applyEditor(entry, selectedTournament);
  }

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
    const content = createJudgeBallotContent({
      scoreFields,
      awardFields,
      generalComments,
      requireComplete: false,
    });
    if (content.kind !== "READY") {
      setMessage(
        "Use whole-number scores from 0 to 10 and complete or clear each award nomination."
      );
      return null;
    }
    setRequestState("SAVING");
    setMessage("");
    const result = await saveJudgeBallot({
      pairingId: selectedEntry.pairing.id,
      ballotId: selectedEntry.ballot?.id ?? null,
      expectedRevisionNumber: selectedEntry.revisionNumber,
      content: content.content,
    });
    setRequestState("IDLE");
    if (result.kind === "AUTHENTICATION_REQUIRED") {
      handleAuthenticationRequired();
      return null;
    }
    if (result.kind !== "OK") {
      setMessage(requestMessage(result.kind));
      return null;
    }
    replaceEntry(result.ballot, result.revisionNumber);
    setPersistedFingerprint(currentFingerprint);
    setMessage("Draft saved.");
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
      setMessage(
        "Complete every score with a whole number from 0 to 10, and complete or clear each award nomination."
      );
      return;
    }
    setMessage("");
    setConfirmingSubmission(true);
  }

  async function confirmSubmission() {
    if (!selectedEntry) return;
    const content = createJudgeBallotContent({
      scoreFields,
      awardFields,
      generalComments,
      requireComplete: true,
    });
    if (content.kind !== "READY") {
      setConfirmingSubmission(false);
      setMessage("The Ballot is no longer complete. Review every score.");
      return;
    }

    setRequestState("SUBMITTING");
    setMessage("");
    let ballotId = selectedEntry.ballot?.id ?? null;
    let expectedRevisionNumber = selectedEntry.revisionNumber;
    if (!ballotId || dirty) {
      const saved = await saveJudgeBallot({
        pairingId: selectedEntry.pairing.id,
        ballotId,
        expectedRevisionNumber,
        content: content.content,
      });
      if (saved.kind !== "OK") {
        setRequestState("IDLE");
        setConfirmingSubmission(false);
        if (saved.kind === "AUTHENTICATION_REQUIRED") {
          handleAuthenticationRequired();
        } else {
          setMessage(requestMessage(saved.kind));
        }
        return;
      }
      ballotId = saved.ballot.id;
      expectedRevisionNumber = saved.revisionNumber;
      replaceEntry(saved.ballot, saved.revisionNumber);
    }
    if (expectedRevisionNumber === null) {
      setRequestState("IDLE");
      setConfirmingSubmission(false);
      setMessage("Refresh this Ballot before submitting it.");
      return;
    }
    const result = await submitJudgeBallot({
      ballotId,
      expectedRevisionNumber,
      content: content.content,
    });
    setRequestState("IDLE");
    setConfirmingSubmission(false);
    if (result.kind === "AUTHENTICATION_REQUIRED") {
      handleAuthenticationRequired();
      return;
    }
    if (result.kind !== "OK") {
      setMessage(requestMessage(result.kind));
      return;
    }
    replaceEntry(result.ballot, result.revisionNumber);
    const scores = buildScoreFields(
      selectedTournament!.format,
      result.ballot.scores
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
    setMessage("Ballot submitted. It is now locked.");
  }

  async function refreshSelectedBallot() {
    if (!selectedEntry) return;
    if (
      dirty &&
      !window.confirm("Discard unsaved changes and reload the current Ballot?")
    ) {
      return;
    }
    setRequestState("LOADING");
    const result = await loadJudgeBallot(selectedEntry.pairing.id);
    setRequestState("IDLE");
    if (result.kind === "AUTHENTICATION_REQUIRED") {
      handleAuthenticationRequired();
      return;
    }
    if (result.kind !== "OK") {
      setMessage(requestMessage(result.kind));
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
          <TrialTabBrand context="Judge Portal" />
          <h1 className="mt-3 text-3xl font-semibold">Judge Portal</h1>
          <p className="mt-3 text-sm leading-6">
            {message ||
              "Sign in with your verified email to view assigned Pairings."}
          </p>
          <Link
            href="/login"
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
    <main className="min-h-screen bg-white text-black">
      <header className="border-b border-black px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <TrialTabBrand context="Judge Portal" />
          <nav
            className="flex items-center gap-4 text-sm font-medium"
            aria-label="Judge navigation"
          >
            <Link href="/" className="underline-offset-4 hover:underline">
              Home
            </Link>
            <Link href="/login" className="underline-offset-4 hover:underline">
              Account
            </Link>
          </nav>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6">
        <section className="border border-black p-4">
          <label htmlFor="judge-tournament" className="text-sm font-semibold">
            Tournament
          </label>
          <select
            id="judge-tournament"
            className="mt-2 min-h-11 w-full border border-neutral-500 bg-white px-3 py-2 sm:max-w-xl"
            value={selectedTournamentId}
            onChange={(event) => void loadTournament(event.target.value)}
            disabled={requestState !== "IDLE"}
          >
            <option value="">Select a tournament</option>
            {tournaments.map((tournament) => (
              <option key={tournament.id} value={tournament.id}>
                {tournament.name}
              </option>
            ))}
          </select>
          {tournaments.length === 0 && (
            <p className="mt-3 text-sm">
              No tournament memberships are available for this account.
            </p>
          )}
        </section>

        <div className="mt-5 grid gap-5 lg:grid-cols-[19rem_minmax(0,1fr)]">
          <aside className="self-start border border-black lg:sticky lg:top-4">
            <div className="border-b border-black px-4 py-3">
              <h2 className="font-semibold">Assigned Pairings</h2>
              <p className="mt-1 text-xs text-neutral-700">
                Only current relational assignments appear.
              </p>
            </div>
            {requestState === "LOADING" && entries.length === 0 ? (
              <p role="status" className="p-4 text-sm">
                Loading assignments…
              </p>
            ) : entries.length === 0 ? (
              <p className="p-4 text-sm">
                Select a tournament to view your Pairings.
              </p>
            ) : (
              <div className="divide-y divide-neutral-300">
                {entries.map((entry) => {
                  const selected = entry.pairing.id === selectedPairingId;
                  return (
                    <button
                      key={entry.pairing.id}
                      type="button"
                      onClick={() => selectPairing(entry)}
                      className={`w-full px-4 py-4 text-left ${
                        selected
                          ? "bg-black text-white"
                          : "bg-white hover:bg-neutral-100"
                      }`}
                    >
                      <span className="flex items-center justify-between gap-3">
                        <span className="font-semibold">
                          {entry.pairing.isChampionship
                            ? "Championship"
                            : `Round ${entry.pairing.roundNumber}`}
                        </span>
                        <span
                          className={`border px-2 py-0.5 text-xs ${
                            selected ? "border-white" : "border-neutral-500"
                          }`}
                        >
                          {lifecycleLabel(entry.ballot)}
                        </span>
                      </span>
                      <span className="mt-2 block text-sm">
                        {entry.pairing.room || "Room not assigned"}
                      </span>
                      <span className="mt-1 block text-xs opacity-80">
                        {entry.pairing.prosecutionTeam.teamNumber} v. {entry.pairing.defenseTeam.teamNumber}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <section className="min-w-0">
            {!selectedEntry ? (
              <div className="border border-neutral-400 p-8 text-center">
                <h2 className="text-xl font-semibold">
                  Choose an assigned Pairing
                </h2>
                <p className="mt-2 text-sm text-neutral-700">
                  Your Ballot will open here. No other Judge&apos;s Ballot is shown.
                </p>
              </div>
            ) : (
              <form onSubmit={saveDraft} className="space-y-5">
                <BallotHeading
                  entry={selectedEntry}
                  requestState={requestState}
                  onRefresh={() => void refreshSelectedBallot()}
                />

                <section className="grid gap-4 xl:grid-cols-2">
                  {(["P", "D"] as const).map((side) => (
                    <TeamScoreSheet
                      key={side}
                      side={side}
                      entry={selectedEntry}
                      format={selectedTournament?.format ?? "6v6"}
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
                  fields={awardFields}
                  disabled={!editable || requestState !== "IDLE"}
                  onChange={updateAward}
                />

                <section className="border border-black p-4 sm:p-5">
                  <label htmlFor="judge-comments" className="font-semibold">
                    General comments
                  </label>
                  <textarea
                    id="judge-comments"
                    value={generalComments}
                    disabled={!editable || requestState !== "IDLE"}
                    onChange={(event) => setGeneralComments(event.target.value)}
                    rows={5}
                    className="mt-2 w-full border border-neutral-500 p-3 disabled:bg-neutral-100"
                    placeholder="Optional notes for the tournament record"
                  />
                </section>

                <section className="sticky bottom-0 z-10 border border-black bg-white p-4 shadow-[0_-3px_0_rgba(0,0,0,0.08)]">
                  <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                    <div>
                      <p className="font-semibold">{resultLabel(preview)}</p>
                      <p className="mt-1 text-sm">
                        P {preview.prosecutionTotal} · D {preview.defenseTotal} ·
                        Differential {preview.differential}
                      </p>
                      {dirty && (
                        <p className="mt-1 text-xs font-semibold">
                          Unsaved changes
                        </p>
                      )}
                      {message && (
                        <p role="status" className="mt-2 text-sm">
                          {message}
                        </p>
                      )}
                    </div>
                    {editable && (
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="submit"
                          disabled={requestState !== "IDLE"}
                          className="min-h-11 border border-black bg-white px-5 py-2 font-semibold disabled:opacity-50"
                        >
                          {requestState === "SAVING" ? "Saving…" : "Save Draft"}
                        </button>
                        <button
                          type="button"
                          onClick={reviewSubmission}
                          disabled={requestState !== "IDLE"}
                          className="min-h-11 border border-black bg-black px-5 py-2 font-semibold text-white disabled:opacity-50"
                        >
                          Review &amp; Submit
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              </form>
            )}
          </section>
        </div>
      </div>

      {confirmingSubmission && selectedEntry && (
        <SubmissionConfirmation
          preview={preview}
          submitting={requestState === "SUBMITTING"}
          onCancel={() => setConfirmingSubmission(false)}
          onConfirm={() => void confirmSubmission()}
        />
      )}
    </main>
  );
}

function BallotHeading(props: Readonly<{
  entry: PairingEntry;
  requestState: RequestState;
  onRefresh: () => void;
}>) {
  return (
    <section className="border border-black p-4 sm:p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-semibold">
              {props.entry.pairing.isChampionship
                ? "Championship Ballot"
                : `Round ${props.entry.pairing.roundNumber} Ballot`}
            </h2>
            <span className="border border-black px-2 py-1 text-xs font-semibold">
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
        <button
          type="button"
          onClick={props.onRefresh}
          disabled={props.requestState !== "IDLE"}
          className="min-h-11 border border-black px-4 py-2 text-sm font-semibold disabled:opacity-50"
        >
          Refresh
        </button>
      </div>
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
    <div className="border border-black p-4 sm:p-5">
      <div className="border-b border-black pb-3">
        <p className="text-sm font-semibold">
          {props.side === "P" ? "Prosecution" : "Defense"}
        </p>
        <h3 className="mt-1 text-lg font-semibold">{teamLabel(team)}</h3>
      </div>
      <div className="mt-4 space-y-4">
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
              <fieldset key={slot} className="border border-neutral-400 p-3">
                <legend className="px-2 text-sm font-semibold">
                  {props.side === "P" ? "Prosecution" : "Defense"} Witness {slot}
                </legend>
                <div className="grid gap-3 sm:grid-cols-2">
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
      <div className="mt-4 border-t border-black pt-3 text-right">
        <span className="text-sm font-medium">Total</span>
        <strong className="ml-3 text-3xl tabular-nums">{props.total}</strong>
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
  const inputId = `judge-score-${props.field.key.replaceAll(":", "-")}`;
  const commentId = `${inputId}-comment`;
  return (
    <div className="text-sm font-medium">
      <label htmlFor={inputId}>{props.field.label}</label>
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
        className="mt-1 min-h-12 w-full border border-neutral-500 bg-white px-3 text-lg font-semibold tabular-nums disabled:bg-neutral-100"
        placeholder="0–10"
      />
      <label
        htmlFor={commentId}
        className="mt-2 block text-xs font-medium text-neutral-700"
      >
        Comments
      </label>
      <textarea
        id={commentId}
        aria-label={`${side} ${props.field.label} comments${witnessContext}`}
        rows={2}
        value={props.field.comment}
        disabled={props.disabled}
        data-score-comment-key={props.field.key}
        onChange={(event) =>
          props.onChange(props.field.key, "comment", event.target.value)
        }
        placeholder="Optional"
        className="mt-1 min-h-16 w-full resize-y border border-neutral-500 bg-white px-3 py-2 text-sm font-normal leading-5 disabled:bg-neutral-100"
      />
    </div>
  );
}

function AwardSection(props: Readonly<{
  fields: readonly AwardField[];
  disabled: boolean;
  onChange: (
    key: string,
    field: "side" | "studentName",
    value: string
  ) => void;
}>) {
  return (
    <section className="border border-black p-4 sm:p-5">
      <h3 className="text-lg font-semibold">Individual Awards</h3>
      <p className="mt-1 text-sm text-neutral-700">
        Optional. Enter up to four ranked attorneys and four ranked witnesses.
        Rank 1 is highest.
      </p>
      <div className="mt-4 grid gap-5 xl:grid-cols-2">
        {(["attorney", "witness"] as const).map((category) => (
          <fieldset key={category} className="border border-neutral-400 p-3">
            <legend className="px-2 font-semibold">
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
                      disabled={props.disabled}
                      onChange={(event) =>
                        props.onChange(award.key, "side", event.target.value)
                      }
                      className="min-h-11 border border-neutral-500 bg-white px-2"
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
                        props.onChange(
                          award.key,
                          "studentName",
                          event.target.value
                        )
                      }
                      className="min-h-11 border border-neutral-500 px-3"
                      placeholder="Student name"
                    />
                  </div>
                ))}
            </div>
          </fieldset>
        ))}
      </div>
    </section>
  );
}

function SubmissionConfirmation(props: Readonly<{
  preview: ReturnType<typeof calculateBallotPreview>;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}>) {
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/45 p-0 sm:items-center sm:justify-center sm:p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="submit-ballot-title"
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
            type="button"
            onClick={props.onCancel}
            disabled={props.submitting}
            className="min-h-11 border border-black px-4 py-2 font-semibold"
          >
            Continue editing
          </button>
          <button
            type="button"
            onClick={props.onConfirm}
            disabled={props.submitting}
            className="min-h-11 border border-black bg-black px-4 py-2 font-semibold text-white disabled:opacity-50"
          >
            {props.submitting ? "Submitting…" : "Submit Ballot"}
          </button>
        </div>
      </section>
    </div>
  );
}
