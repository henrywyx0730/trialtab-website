"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import JudgeBallotFeedbackRecord, {
  AdministrativePrintNotice,
} from "@/components/judge-ballot-print-record";
import JudgeFeedbackExportControls from "@/components/judge-feedback-export-controls";
import OfficialOperationsHeader from "@/components/official-operations-header";
import RoundFeedbackExport from "@/components/round-feedback-export";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import { authenticatedMutationFetch } from "@/lib/identity/authenticated-fetch";
import {
  ballotReviewCanDelete,
  ballotReviewErrorMessage,
  ballotReviewLifecycleLabel,
  ballotReviewSourceLabel,
} from "@/lib/ballots/ballot-review-errors";
import {
  buildJudgeFeedbackDocument,
  feedbackSourceErrorMessage,
  loadBallotFeedbackSource,
  type FeedbackSide,
  type JudgeFeedbackSource,
} from "@/lib/ballots/judge-ballot-feedback";

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
  roles: readonly ("ADMIN" | "JUDGE" | "PARTICIPANT")[];
};

type Team = {
  id: string;
  teamNumber: string;
  name: string | null;
};

type Pairing = {
  id: string;
  tournamentId: string;
  roundNumber: number;
  prosecutionId: string;
  defenseId: string;
  room: string | null;
  prosecutionAllLossPenalty: boolean;
  defenseAllLossPenalty: boolean;
  prosecutionTeam: Team | null;
  defenseTeam: Team | null;
};

type Ballot = {
  id: string;
  pairingId: string;
  judgeName: string;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
  winnerTeamId: string | null;
  margin: number | null;
  provenance: "HISTORICAL_UNATTRIBUTED" | "ADMIN_PAPER" | "JUDGE_ONLINE";
  lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED";
  submitted: boolean;
  revisionNumber: number;
};

type BallotNotice = Readonly<{
  kind: "SUCCESS" | "ERROR";
  text: string;
}>;

// Participant-facing feedback export for one submitted Ballot. The source is
// comments-only (no scores, totals, results, or award nominations).
type FeedbackPanel = Readonly<{
  ballotId: string;
  state: "LOADING" | "READY" | "ERROR";
  source: JudgeFeedbackSource | null;
  error: string | null;
  recipient: FeedbackSide | "";
  includeGeneralComments: boolean;
}>;

async function readError(response: Response) {
  try {
    const body = (await response.json()) as unknown;
    if (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof body.error === "string"
    ) {
      return body.error;
    }
  } catch {
    // The bounded status fallback below remains authoritative.
  }
  return null;
}

export default function BallotReviewPage() {
  const { backHref } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [ballots, setBallots] = useState<Ballot[]>([]);
  const [roundFilter, setRoundFilter] = useState("ALL");
  const [pairingFilter, setPairingFilter] = useState("ALL");
  const [listNotice, setListNotice] = useState<BallotNotice | null>(null);
  const [ballotNotices, setBallotNotices] = useState<
    Record<string, BallotNotice>
  >({});
  const ballotListHeading = useRef<HTMLHeadingElement>(null);
  const ballotCards = useRef(new Map<string, HTMLDivElement>());
  const [feedbackPanel, setFeedbackPanel] = useState<FeedbackPanel | null>(null);
  const feedbackRequest = useRef("");

  const feedbackDocument = useMemo(() => {
    if (!feedbackPanel?.source || !feedbackPanel.recipient) return null;
    return buildJudgeFeedbackDocument(feedbackPanel.source, {
      recipient: feedbackPanel.recipient,
      includeGeneralComments: feedbackPanel.includeGeneralComments,
    });
  }, [feedbackPanel]);

  function closeFeedback() {
    feedbackRequest.current = "";
    setFeedbackPanel(null);
  }

  async function toggleFeedback(ballot: Ballot) {
    if (feedbackPanel?.ballotId === ballot.id) {
      closeFeedback();
      return;
    }
    feedbackRequest.current = ballot.id;
    setFeedbackPanel({
      ballotId: ballot.id,
      state: "LOADING",
      source: null,
      error: null,
      recipient: "",
      includeGeneralComments: true,
    });
    const result = await loadBallotFeedbackSource(ballot.id);
    // A later toggle, tournament change, or close supersedes this response.
    if (feedbackRequest.current !== ballot.id) return;
    setFeedbackPanel((current) =>
      current?.ballotId !== ballot.id
        ? current
        : result.kind === "OK"
          ? { ...current, state: "READY", source: result.source }
          : { ...current, state: "ERROR", error: feedbackSourceErrorMessage(result.kind) }
    );
  }

  const pairingMap = useMemo(() => {
    return new Map(pairings.map((pairing) => [pairing.id, pairing]));
  }, [pairings]);

  const roundNumbers = useMemo(
    () =>
      [...new Set(pairings.map((pairing) => pairing.roundNumber))].sort(
        (a, b) => a - b
      ),
    [pairings]
  );

  const filteredPairings = useMemo(() => {
    return pairings.filter(
      (pairing) =>
        (roundFilter === "ALL" ||
          pairing.roundNumber === Number(roundFilter)) &&
        (pairingFilter === "ALL" || pairing.id === pairingFilter)
    );
  }, [pairingFilter, pairings, roundFilter]);

  const pairingOptions = useMemo(() => {
    return pairings.filter(
      (pairing) =>
        roundFilter === "ALL" || pairing.roundNumber === Number(roundFilter)
    );
  }, [pairings, roundFilter]);

  const filteredBallots = useMemo(() => {
    const pairingIds = new Set(filteredPairings.map((pairing) => pairing.id));

    return ballots.filter((ballot) => pairingIds.has(ballot.pairingId));
  }, [ballots, filteredPairings]);

  useEffect(() => {
    async function loadTournaments() {
      const res = await fetch("/api/tournaments");
      const data = await res.json();

      const adminTournaments = Array.isArray(data)
        ? data.filter((tournament: Tournament) => tournament.roles.includes("ADMIN"))
        : [];
      setTournaments(adminTournaments);

      const requestedId = new URLSearchParams(window.location.search).get(
        "tournamentId"
      );
      const storedId = window.localStorage.getItem("activeTournamentId") || "";
      const storedName =
        window.localStorage.getItem("activeTournamentName") || "";
      const requestedTournament = adminTournaments.find(
        (tournament: Tournament) => tournament.id === requestedId
      );
      if (requestedId && !requestedTournament) {
        setListNotice({
          kind: "ERROR",
          text: "This tournament is unavailable or your ADMIN access has changed.",
        });
        return;
      }
      const storedTournament = adminTournaments.find(
        (tournament: Tournament) => tournament.id === storedId
      );
      const activeTournament =
        requestedTournament ?? storedTournament ?? adminTournaments[0];

      if (activeTournament) {
        setActiveTournamentId(activeTournament.id);
        setActiveTournamentName(
          requestedTournament ? activeTournament.name : storedName || activeTournament.name
        );
        setSelectedTournamentId(activeTournament.id);
        window.localStorage.setItem("activeTournamentId", activeTournament.id);
        window.localStorage.setItem("activeTournamentName", activeTournament.name);
      }
    }

    loadTournaments();
  }, []);

  useEffect(() => {
    if (!selectedTournamentId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPairings([]);
      setBallots([]);
      return;
    }

    // Responses for a tournament that is no longer selected are ignored, so a
    // late load can never show another tournament's Ballots under this one.
    let current = true;

    async function loadData() {
      const pairingsRes = await fetch(`/api/pairings?tournamentId=${selectedTournamentId}`);
      const pairingsData = await pairingsRes.json();

      const ballotsRes = await fetch(
        `/api/ballots?tournamentId=${selectedTournamentId}`
      );
      const ballotsData = await ballotsRes.json();
      if (!current) return;

      setPairings(pairingsData);
      setBallots(ballotsData);
      setRoundFilter("ALL");
      setPairingFilter("ALL");
      setListNotice(null);
      setBallotNotices({});
      feedbackRequest.current = "";
      setFeedbackPanel(null);
    }

    loadData();
    return () => {
      current = false;
    };
  }, [selectedTournamentId]);

  function setBallotNotice(ballotId: string, notice: BallotNotice) {
    setBallotNotices((current) => ({ ...current, [ballotId]: notice }));
  }

  async function deleteBallot(
    ballot: Ballot,
    trigger: HTMLButtonElement
  ) {
    if (!ballotReviewCanDelete(ballot)) {
      setBallotNotice(ballot.id, {
        kind: "ERROR",
        text: ballotReviewErrorMessage("COMMITTED_HISTORY", "DELETE"),
      });
      trigger.focus();
      return;
    }
    const confirmed = window.confirm(
      "Delete this ballot? This removes the ballot and all score items."
    );

    if (!confirmed) return;

    setListNotice(null);
    setBallotNotices((current) => {
      const next = { ...current };
      delete next[ballot.id];
      return next;
    });
    const currentIndex = filteredBallots.findIndex(
      (item) => item.id === ballot.id
    );
    const nextBallotId =
      filteredBallots[currentIndex + 1]?.id ??
      filteredBallots[currentIndex - 1]?.id;

    const res = await authenticatedMutationFetch(`/api/ballots?id=${ballot.id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    if (res.ok) {
      setBallots((current) =>
        current.filter((item) => item.id !== ballot.id)
      );
      setListNotice({ kind: "SUCCESS", text: "Draft Ballot deleted." });
      requestAnimationFrame(() => {
        if (nextBallotId) ballotCards.current.get(nextBallotId)?.focus();
        else ballotListHeading.current?.focus();
      });
    } else {
      const error = await readError(res);
      setBallotNotice(ballot.id, {
        kind: "ERROR",
        text: ballotReviewErrorMessage(error, "DELETE", res.status),
      });
      requestAnimationFrame(() => trigger.focus());
    }
  }

  async function reopenBallot(ballot: Ballot, trigger: HTMLButtonElement) {
    const reason = window.prompt(
      "Reason for reopening this Judge ballot (saved in revision history):"
    );
    if (reason === null) return;
    if (!reason.trim()) {
      setBallotNotice(ballot.id, {
        kind: "ERROR",
        text: "A reopening reason is required.",
      });
      trigger.focus();
      return;
    }

    setListNotice(null);
    setBallotNotices((current) => {
      const next = { ...current };
      delete next[ballot.id];
      return next;
    });
    const res = await authenticatedMutationFetch("/api/ballots", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ballotId: ballot.id,
        expectedRevisionNumber: ballot.revisionNumber,
        reason,
      }),
    });
    if (res.ok) {
      if (feedbackRequest.current === ballot.id) closeFeedback();
      const data = (await res.json()) as { revisionNumber: number };
      setBallots((current) =>
        current.map((item) =>
          item.id === ballot.id
            ? {
                ...item,
                lifecycleStatus: "REOPENED",
                submitted: false,
                revisionNumber: data.revisionNumber,
              }
            : item
        )
      );
      setBallotNotice(ballot.id, {
        kind: "SUCCESS",
        text: "Ballot reopened for its assigned Judge. It is not counted until resubmitted.",
      });
      requestAnimationFrame(() => ballotCards.current.get(ballot.id)?.focus());
    } else {
      const error = await readError(res);
      setBallotNotice(ballot.id, {
        kind: "ERROR",
        text: ballotReviewErrorMessage(error, "REOPEN", res.status),
      });
      requestAnimationFrame(() => trigger.focus());
    }
  }

  function getWinnerLabel(ballot: Ballot, pairing?: Pairing) {
    if (!pairing || !ballot.winnerTeamId) return "Tie";

    if (ballot.winnerTeamId === pairing.prosecutionId) {
      return `π Team ${pairing.prosecutionTeam?.teamNumber || "?"}`;
    }

    if (ballot.winnerTeamId === pairing.defenseId) {
      return `Δ Team ${pairing.defenseTeam?.teamNumber || "?"}`;
    }

    return "Unknown";
  }

  return (
    <>
    <OfficialOperationsHeader />
    <main className="min-h-screen bg-white p-5 text-black sm:p-10" data-confidential-scoring="">
      <div className="mx-auto max-w-6xl space-y-8">
        <div>
          <Link href={backHref} className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Ballot Review
          </h1>
          <p className="mt-2 text-black">
            Review authorized online, paper, and historical Ballots with their
            current scoring lifecycle.
          </p>
          {activeTournamentId === selectedTournamentId &&
            activeTournamentName && (
              <p className="mt-2 text-sm text-black">
                Active Tournament: {activeTournamentName}
              </p>
            )}
        </div>

        <section className="rounded-2xl border border-neutral-300 bg-white p-5 sm:p-6">
          <label
            htmlFor="ballot-review-tournament"
            className="block text-sm font-medium text-black"
          >
            Tournament
          </label>
          <select
            id="ballot-review-tournament"
            className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
            value={selectedTournamentId}
            onChange={(event) => {
              const id = event.target.value;
              setSelectedTournamentId(id);
              const selected = tournaments.find((item) => item.id === id);
              if (selected) {
                window.localStorage.setItem("activeTournamentId", selected.id);
                window.localStorage.setItem("activeTournamentName", selected.name);
              }
            }}
          >
            <option value="">Please Select</option>
            {tournaments.map((tournament) => (
              <option key={tournament.id} value={tournament.id}>
                {tournament.name} · {tournament.format}
              </option>
            ))}
          </select>

          {selectedTournamentId ? (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium text-black">
                Round
                <select
                  aria-label="Filter Ballots by round"
                  value={roundFilter}
                  onChange={(event) => {
                    setRoundFilter(event.target.value);
                    setPairingFilter("ALL");
                  }}
                  className="mt-2 min-h-11 w-full rounded-xl border border-neutral-400 bg-white px-4 text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                >
                  <option value="ALL">All rounds</option>
                  {roundNumbers.map((roundNumber) => (
                    <option key={roundNumber} value={roundNumber}>
                      Round {roundNumber}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-medium text-black">
                Pairing
                <select
                  aria-label="Filter Ballots by pairing"
                  value={pairingFilter}
                  onChange={(event) => setPairingFilter(event.target.value)}
                  className="mt-2 min-h-11 w-full rounded-xl border border-neutral-400 bg-white px-4 text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                >
                  <option value="ALL">All pairings</option>
                  {pairingOptions.map((pairing) => (
                    <option key={pairing.id} value={pairing.id}>
                      Round {pairing.roundNumber} · P Team {pairing.prosecutionTeam?.teamNumber ?? "?"} vs D Team {pairing.defenseTeam?.teamNumber ?? "?"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
        </section>

        {selectedTournamentId && roundNumbers.length > 0 ? (
          <RoundFeedbackExport
            key={selectedTournamentId}
            tournamentId={selectedTournamentId}
            roundNumbers={roundNumbers}
          />
        ) : null}

        <section className="space-y-4" aria-labelledby="ballot-list-heading">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2
                ref={ballotListHeading}
                id="ballot-list-heading"
                tabIndex={-1}
                className="text-2xl font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
              >
                Ballots
              </h2>
              <p className="mt-1 text-sm text-neutral-600">
                {filteredBallots.length} shown
              </p>
            </div>
            {listNotice ? (
              <p
                role={listNotice.kind === "ERROR" ? "alert" : "status"}
                className={`max-w-xl border-l-4 pl-3 text-sm font-medium ${
                  listNotice.kind === "ERROR"
                    ? "border-red-700 text-red-800"
                    : "border-[#0727bd] text-[#0727bd]"
                }`}
              >
                {listNotice.text}
              </p>
            ) : null}
          </div>
          {filteredBallots.length === 0 && (
            <div className="rounded-2xl border border-neutral-300 bg-white p-6 text-black">
              No ballots found for this tournament.
            </div>
          )}

          {filteredBallots.map((ballot) => {
            const pairing = pairingMap.get(ballot.pairingId);
            const sourceLabel = ballotReviewSourceLabel(ballot.provenance);
            const lifecycleLabel = ballotReviewLifecycleLabel(ballot);
            const canDelete = ballotReviewCanDelete(ballot);
            const notice = ballotNotices[ballot.id];
            const lifecycleTone =
              lifecycleLabel === "Submitted · counted"
                ? "border-[#0727bd] bg-blue-50 text-[#0727bd]"
                : lifecycleLabel === "Draft · not counted"
                  ? "border-neutral-400 bg-neutral-100 text-neutral-800"
                  : "border-amber-700 bg-amber-50 text-amber-900";

            return (
              <div
                key={ballot.id}
                ref={(node) => {
                  if (node) ballotCards.current.set(ballot.id, node);
                  else ballotCards.current.delete(ballot.id);
                }}
                data-ballot-id={ballot.id}
                tabIndex={-1}
                className="rounded-2xl border border-neutral-300 bg-white p-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] sm:p-6"
              >
                <div className="grid gap-4 md:grid-cols-[1.2fr_1fr_auto] md:items-center">
                  <div>
                    <p className="text-sm font-medium text-black">
                      Round {pairing?.roundNumber || "?"} · Room{" "}
                      {pairing?.room || "—"}
                    </p>
                    <h2 className="mt-2 text-xl font-semibold text-black">
                      π Team {pairing?.prosecutionTeam?.teamNumber || "?"} vs Δ
                      Team {pairing?.defenseTeam?.teamNumber || "?"}
                    </h2>
                    <p className="mt-2 text-sm text-neutral-700">
                      {sourceLabel === "Online" ? "Judge" : "Judge metadata"}: {ballot.judgeName}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <span className="rounded-full border border-neutral-400 bg-white px-3 py-1 text-xs font-semibold text-neutral-800">
                        {sourceLabel} Ballot
                      </span>
                      <span
                        className={`rounded-full border px-3 py-1 text-xs font-semibold ${lifecycleTone}`}
                      >
                        {lifecycleLabel}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-black">
                      Winner: {getWinnerLabel(ballot, pairing)} · Margin{" "}
                      {ballot.margin ?? 0}
                    </p>
                    {pairing &&
                      (pairing.prosecutionAllLossPenalty ||
                        pairing.defenseAllLossPenalty) && (
                        <p className="mt-2 text-sm text-black">
                          Courtroom All Loss
                        </p>
                      )}
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-center">
                    <div className="rounded-xl border border-neutral-300 bg-white p-4">
                      <p className="text-sm text-black">π Total</p>
                      <p className="text-2xl font-semibold text-black">
                        {ballot.prosecutionTotal ?? 0}
                      </p>
                    </div>

                    <div className="rounded-xl border border-neutral-300 bg-white p-4">
                      <p className="text-sm text-black">Δ Total</p>
                      <p className="text-2xl font-semibold text-black">
                        {ballot.defenseTotal ?? 0}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <Link
                      href={`/ballots?editBallotId=${ballot.id}`}
                      className="rounded-xl border border-black bg-white px-5 py-3 text-center font-medium text-black hover:bg-neutral-100"
                    >
                      Edit
                    </Link>
                    {ballot.provenance === "JUDGE_ONLINE" &&
                      ballot.lifecycleStatus === "SUBMITTED" && (
                        <button
                          onClick={(event) =>
                            void reopenBallot(ballot, event.currentTarget)
                          }
                          className="min-h-11 rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                        >
                          Reopen for Judge
                        </button>
                      )}
                    {ballot.lifecycleStatus === "SUBMITTED" && ballot.submitted && (
                        <button
                          type="button"
                          onClick={() => void toggleFeedback(ballot)}
                          aria-expanded={feedbackPanel?.ballotId === ballot.id}
                          aria-controls={`feedback-panel-${ballot.id}`}
                          className="min-h-11 rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                        >
                          Feedback PDF
                        </button>
                      )}
                    {canDelete ? (
                      <button
                        onClick={(event) =>
                          void deleteBallot(ballot, event.currentTarget)
                        }
                        className="min-h-11 rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                      >
                        Delete Draft
                      </button>
                    ) : (
                      <p className="max-w-48 text-xs leading-5 text-neutral-600">
                        Committed scoring and audit history are preserved.
                        Deletion is unavailable.
                      </p>
                    )}
                  </div>
                </div>
                {feedbackPanel?.ballotId === ballot.id && pairing?.prosecutionTeam && pairing.defenseTeam ? (
                  <div
                    id={`feedback-panel-${ballot.id}`}
                    className="mt-4 border-t border-neutral-200 pt-4"
                    data-feedback-panel={ballot.id}
                  >
                    <h3 className="text-sm font-semibold">Participant feedback PDF</h3>
                    {feedbackPanel.state === "LOADING" ? (
                      <p role="status" className="mt-2 text-sm text-neutral-600">
                        Loading feedback…
                      </p>
                    ) : feedbackPanel.state === "ERROR" || !feedbackPanel.source ? (
                      <p role="alert" className="mt-2 border-l-4 border-red-700 pl-3 text-sm font-medium text-red-800">
                        {feedbackPanel.error}
                      </p>
                    ) : (
                      <div className="mt-2">
                        <JudgeFeedbackExportControls
                          prosecutionTeam={feedbackPanel.source.prosecutionTeam}
                          defenseTeam={feedbackPanel.source.defenseTeam}
                          recipient={feedbackPanel.recipient}
                          onRecipientChange={(recipient) =>
                            setFeedbackPanel((current) => current && { ...current, recipient })
                          }
                          includeGeneralComments={feedbackPanel.includeGeneralComments}
                          onIncludeGeneralCommentsChange={(includeGeneralComments) =>
                            setFeedbackPanel((current) => current && { ...current, includeGeneralComments })
                          }
                          hasGeneralComments={feedbackPanel.source.generalComments.trim() !== ""}
                          generalCommentsPreview={feedbackPanel.source.generalComments}
                          onPrint={() => window.print()}
                        />
                      </div>
                    )}
                  </div>
                ) : null}
                {notice ? (
                  <p
                    role={notice.kind === "ERROR" ? "alert" : "status"}
                    className={`mt-4 border-l-4 pl-3 text-sm font-medium ${
                      notice.kind === "ERROR"
                        ? "border-red-700 text-red-800"
                        : "border-[#0727bd] text-[#0727bd]"
                    }`}
                  >
                    {notice.text}
                  </p>
                ) : null}
              </div>
            );
          })}
        </section>
      </div>
    </main>
    {/* Printing shows only a prepared team-specific Feedback PDF, or otherwise
        a notice that this administrative page is not printable. */}
    {feedbackPanel?.state === "READY" ? (
      <JudgeBallotFeedbackRecord document={feedbackDocument} />
    ) : (
      <AdministrativePrintNotice />
    )}
    </>
  );
}
