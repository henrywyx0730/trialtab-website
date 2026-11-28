"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import JudgeBallotFeedbackRecord, {
  AdministrativePrintNotice,
} from "@/components/judge-ballot-print-record";
import JudgeFeedbackExportControls from "@/components/judge-feedback-export-controls";
import RoundFeedbackExport from "@/components/round-feedback-export";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import { authenticatedMutationFetch } from "@/lib/identity/authenticated-fetch";
import {
  ballotReviewCanDelete,
  ballotReviewErrorMessage,
  ballotReviewLifecycleLabel,
  ballotReviewSourceLabel,
  ballotReviewUnconfirmedMessage,
  loadBallotReviewList,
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
  const { homeLink, navigation } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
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
      const loaded = await loadBallotReviewList(
        "/api/tournaments"
      );
      if (loaded.kind === "ERROR") {
        setListNotice({ kind: "ERROR", text: loaded.message });
        return;
      }

      const adminTournaments = (loaded.items as Tournament[]).filter(
        (tournament) =>
          Array.isArray(tournament?.roles) && tournament.roles.includes("ADMIN")
      );
      setTournaments(adminTournaments);

      const requestedId = new URLSearchParams(window.location.search).get(
        "tournamentId"
      );
      const storedId = window.localStorage.getItem("activeTournamentId") || "";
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
      const [pairingsResult, ballotsResult] = await Promise.all([
        loadBallotReviewList(
          `/api/pairings?tournamentId=${selectedTournamentId}`
        ),
        loadBallotReviewList(
          `/api/ballots?tournamentId=${selectedTournamentId}`
        ),
      ]);
      if (!current) return;

      setRoundFilter("ALL");
      setPairingFilter("ALL");
      setBallotNotices({});
      feedbackRequest.current = "";
      setFeedbackPanel(null);
      // Never show a partial list: without both Pairings and Ballots the
      // review could hide Ballots or mislabel them.
      if (pairingsResult.kind === "ERROR" || ballotsResult.kind === "ERROR") {
        setPairings([]);
        setBallots([]);
        setListNotice({
          kind: "ERROR",
          text:
            pairingsResult.kind === "ERROR"
              ? pairingsResult.message
              : ballotsResult.kind === "ERROR"
                ? ballotsResult.message
                : "",
        });
        return;
      }

      setPairings(pairingsResult.items as Pairing[]);
      setBallots(ballotsResult.items as Ballot[]);
      setListNotice(null);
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

    let res: Response;
    try {
      res = await authenticatedMutationFetch(`/api/ballots?id=${ballot.id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
    } catch {
      setBallotNotice(ballot.id, {
        kind: "ERROR",
        text: ballotReviewUnconfirmedMessage("DELETE"),
      });
      requestAnimationFrame(() => trigger.focus());
      return;
    }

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
    let res: Response;
    let data: { revisionNumber: number } | null = null;
    try {
      res = await authenticatedMutationFetch("/api/ballots", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ballotId: ballot.id,
          expectedRevisionNumber: ballot.revisionNumber,
          reason,
        }),
      });
      if (res.ok) data = (await res.json()) as { revisionNumber: number };
    } catch {
      setBallotNotice(ballot.id, {
        kind: "ERROR",
        text: ballotReviewUnconfirmedMessage("REOPEN"),
      });
      requestAnimationFrame(() => trigger.focus());
      return;
    }
    if (res.ok && data && typeof data.revisionNumber === "number") {
      if (feedbackRequest.current === ballot.id) closeFeedback();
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
    <TournamentOperationsShell navigation={navigation}>
      <div className="space-y-8 py-8 sm:py-10" data-confidential-scoring="">
        <section>
          <Link
            href={homeLink.href}
            className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
          >
            ← {homeLink.backLabel}
          </Link>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
            Ballot Review
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
            Review authorized online, paper, and historical Ballots with their
            current scoring lifecycle.
          </p>
        </section>

        <section className="grid gap-x-6 gap-y-4 border-y border-neutral-300 py-5 text-sm sm:grid-cols-[minmax(0,1fr)_10rem_minmax(0,1fr)] sm:items-end">
          <div>
            <label htmlFor="ballot-review-tournament" className="block text-neutral-600">
              Tournament
            </label>
            <select
              id="ballot-review-tournament"
              className="mt-1 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 text-sm font-semibold text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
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
          </div>

          {selectedTournamentId ? (
            <>
              <label className="block text-neutral-600">
                Round
                <select
                  aria-label="Filter Ballots by round"
                  value={roundFilter}
                  onChange={(event) => {
                    setRoundFilter(event.target.value);
                    setPairingFilter("ALL");
                  }}
                  className="mt-1 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 text-sm font-semibold text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                >
                  <option value="ALL">All rounds</option>
                  {roundNumbers.map((roundNumber) => (
                    <option key={roundNumber} value={roundNumber}>
                      Round {roundNumber}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-neutral-600">
                Pairing
                <select
                  aria-label="Filter Ballots by pairing"
                  value={pairingFilter}
                  onChange={(event) => setPairingFilter(event.target.value)}
                  className="mt-1 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 text-sm font-semibold text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                >
                  <option value="ALL">All pairings</option>
                  {pairingOptions.map((pairing) => (
                    <option key={pairing.id} value={pairing.id}>
                      Round {pairing.roundNumber} · P Team {pairing.prosecutionTeam?.teamNumber ?? "?"} vs D Team {pairing.defenseTeam?.teamNumber ?? "?"}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
        </section>

        {selectedTournamentId && roundNumbers.length > 0 ? (
          <RoundFeedbackExport
            key={selectedTournamentId}
            tournamentId={selectedTournamentId}
            roundNumbers={roundNumbers}
          />
        ) : null}

        <section aria-labelledby="ballot-list-heading">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-neutral-400 pb-3">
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
          {filteredBallots.length === 0 && listNotice?.kind !== "ERROR" && (
            <div className="border-b border-neutral-300 py-14 text-center text-sm text-neutral-600">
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
                className="border-b border-neutral-300 py-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
              >
                <div className="grid gap-4 md:grid-cols-[1.2fr_1fr_auto] md:items-center">
                  <div>
                    <p className="text-sm text-neutral-600">
                      Round {pairing?.roundNumber || "?"} · Room{" "}
                      {pairing?.room || "—"}
                    </p>
                    <h2 className="mt-1 text-lg font-semibold text-black">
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

                  <div className="grid grid-cols-2 gap-6 md:text-right">
                    <div>
                      <p className="text-sm text-neutral-600">π Total</p>
                      <p className="text-2xl font-semibold tabular-nums text-black">
                        {ballot.prosecutionTotal ?? 0}
                      </p>
                    </div>

                    <div>
                      <p className="text-sm text-neutral-600">Δ Total</p>
                      <p className="text-2xl font-semibold tabular-nums text-black">
                        {ballot.defenseTotal ?? 0}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <Link
                      href={`/ballots?editBallotId=${ballot.id}`}
                      className="inline-flex min-h-10 items-center justify-center rounded-md border border-black bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                    >
                      Edit
                    </Link>
                    {ballot.provenance === "JUDGE_ONLINE" &&
                      ballot.lifecycleStatus === "SUBMITTED" && (
                        <button
                          onClick={(event) =>
                            void reopenBallot(ballot, event.currentTarget)
                          }
                          className="inline-flex min-h-10 items-center justify-center rounded-md border border-black bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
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
                          className="inline-flex min-h-10 items-center justify-center rounded-md border border-black bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                        >
                          Feedback PDF
                        </button>
                      )}
                    {canDelete ? (
                      <button
                        onClick={(event) =>
                          void deleteBallot(ballot, event.currentTarget)
                        }
                        className="inline-flex min-h-10 items-center justify-center rounded-md border border-black bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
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
    </TournamentOperationsShell>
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
