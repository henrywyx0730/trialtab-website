"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import { championshipErrorMessage } from "@/lib/ballots/championship-errors";
import {
  acceptedScoreInput,
  COUNT_INPUT_ATTRIBUTES,
  SCORE_INPUT_ATTRIBUTES,
} from "@/lib/ballots/score-input";
import { authenticatedMutationFetch } from "@/lib/identity/authenticated-fetch";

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

type Score = {
  id: string;
  side: "P" | "D";
  category: string;
  slot: number | null;
  value: number;
};

type Ballot = {
  id: string;
  judgeName: string;
  prosecutionTotal: number | null;
  defenseTotal: number | null;
  winnerTeamId: string | null;
  margin: number | null;
  revisionNumber: number;
  scores: Score[];
};

type Pairing = {
  id: string;
  tournamentId: string;
  roundNumber: number;
  prosecutionId: string;
  defenseId: string;
  room: string | null;
  isChampionship: boolean;
  ballots: Ballot[];
};

type ScoreInput = {
  key: string;
  side: "P" | "D";
  category: string;
  label: string;
  slot: number | null;
  value: string;
};

type BallotForm = {
  ballotId: string | null;
  judgeName: string;
  revisionNumber: number;
  correctionReason: string;
  scores: ScoreInput[];
};

function getWitnessCount(format?: string) {
  return format === "4v4" ? 2 : 3;
}

function scoreKey(side: "P" | "D", category: string, slot: number | null) {
  return `${side}-${category}-${slot ?? "none"}`;
}

function buildScoreInputs(format?: string): ScoreInput[] {
  const witnessCount = getWitnessCount(format);
  const scores: ScoreInput[] = [
    {
      key: scoreKey("P", "opening", null),
      side: "P",
      category: "opening",
      label: "π Opening Statement",
      slot: null,
      value: "",
    },
    {
      key: scoreKey("D", "opening", null),
      side: "D",
      category: "opening",
      label: "Δ Opening Statement",
      slot: null,
      value: "",
    },
  ];

  for (let slot = 1; slot <= witnessCount; slot += 1) {
    scores.push(
      {
        key: scoreKey("P", "direct_exam", slot),
        side: "P",
        category: "direct_exam",
        label: `π Directing Attorney ${slot}`,
        slot,
        value: "",
      },
      {
        key: scoreKey("P", "witness_direct", slot),
        side: "P",
        category: "witness_direct",
        label: `π Witness Direct ${slot}`,
        slot,
        value: "",
      },
      {
        key: scoreKey("P", "witness_cross", slot),
        side: "P",
        category: "witness_cross",
        label: `π Witness Cross ${slot}`,
        slot,
        value: "",
      },
      {
        key: scoreKey("D", "cross_exam", slot),
        side: "D",
        category: "cross_exam",
        label: `Δ Crossing Attorney ${slot}`,
        slot,
        value: "",
      },
      {
        key: scoreKey("D", "direct_exam", slot),
        side: "D",
        category: "direct_exam",
        label: `Δ Directing Attorney ${slot}`,
        slot,
        value: "",
      },
      {
        key: scoreKey("D", "witness_direct", slot),
        side: "D",
        category: "witness_direct",
        label: `Δ Witness Direct ${slot}`,
        slot,
        value: "",
      },
      {
        key: scoreKey("D", "witness_cross", slot),
        side: "D",
        category: "witness_cross",
        label: `Δ Witness Cross ${slot}`,
        slot,
        value: "",
      },
      {
        key: scoreKey("P", "cross_exam", slot),
        side: "P",
        category: "cross_exam",
        label: `π Crossing Attorney ${slot}`,
        slot,
        value: "",
      }
    );
  }

  scores.push(
    {
      key: scoreKey("P", "closing", null),
      side: "P",
      category: "closing",
      label: "π Closing Argument",
      slot: null,
      value: "",
    },
    {
      key: scoreKey("D", "closing", null),
      side: "D",
      category: "closing",
      label: "Δ Closing Argument",
      slot: null,
      value: "",
    }
  );

  return scores;
}

function clampScore(value: string) {
  if (value === "") return "";

  const numberValue = Number(value);

  if (Number.isNaN(numberValue)) return "";

  return String(Math.max(0, Math.min(10, numberValue)));
}

function teamLabel(team?: Team) {
  if (!team) return "Team ?";

  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

function formFromBallot(ballot: Ballot | undefined, format?: string): BallotForm {
  const scoreMap = new Map(
    ballot?.scores.map((score) => [
      scoreKey(score.side, score.category, score.slot),
      String(score.value),
    ]) || []
  );

  return {
    ballotId: ballot?.id || null,
    judgeName: ballot?.judgeName || "",
    revisionNumber: ballot?.revisionNumber ?? 0,
    correctionReason: "",
    scores: buildScoreInputs(format).map((score) => ({
      ...score,
      value: scoreMap.get(score.key) || "",
    })),
  };
}

export default function ChampionshipPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [teams, setTeams] = useState<Team[]>([]);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [prosecutionId, setProsecutionId] = useState("");
  const [defenseId, setDefenseId] = useState("");
  const [ballotCount, setBallotCount] = useState(1);
  const [ballotForms, setBallotForms] = useState<BallotForm[]>([]);
  const [message, setMessage] = useState("");
  // One championship ballot save at a time: a second click before the first
  // response would otherwise store a second, undeletable ballot.
  const [savingBallotIndex, setSavingBallotIndex] = useState<number | null>(null);
  const savingBallotRef = useRef(false);

  const selectedTournament = useMemo(
    () => tournaments.find((tournament) => tournament.id === selectedTournamentId),
    [tournaments, selectedTournamentId]
  );

  const prosecutionTeam = teams.find((team) => team.id === prosecutionId);
  const defenseTeam = teams.find((team) => team.id === defenseId);

  const result = useMemo(() => {
    const ballots = pairing?.ballots || [];
    const prosecutionBallots = ballots.filter(
      (ballot) => ballot.winnerTeamId === pairing?.prosecutionId
    ).length;
    const defenseBallots = ballots.filter(
      (ballot) => ballot.winnerTeamId === pairing?.defenseId
    ).length;
    const tiedBallots = ballots.filter((ballot) => !ballot.winnerTeamId).length;
    const prosecutionPoints = ballots.reduce(
      (sum, ballot) => sum + (ballot.prosecutionTotal ?? 0),
      0
    );
    const defensePoints = ballots.reduce(
      (sum, ballot) => sum + (ballot.defenseTotal ?? 0),
      0
    );

    return {
      prosecutionBallots,
      defenseBallots,
      tiedBallots,
      prosecutionPoints,
      defensePoints,
      champion:
        prosecutionBallots > defenseBallots
          ? teamLabel(prosecutionTeam)
          : defenseBallots > prosecutionBallots
            ? teamLabel(defenseTeam)
            : "Unresolved / tied final",
    };
  }, [defenseTeam, pairing, prosecutionTeam]);

  useEffect(() => {
    async function loadTournaments() {
      const res = await fetch("/api/tournaments");
      const data = await res.json();

      const adminTournaments = Array.isArray(data)
        ? data.filter((tournament: Tournament) => tournament.roles.includes("ADMIN"))
        : [];
      setTournaments(adminTournaments);
      const requestedId = new URLSearchParams(window.location.search).get("tournamentId");
      const storedId = window.localStorage.getItem("activeTournamentId") || "";
      const requestedTournament = adminTournaments.find(
        (tournament: Tournament) => tournament.id === requestedId
      );
      if (requestedId && !requestedTournament) {
        setMessage("This tournament is unavailable or your ADMIN access has changed.");
        return;
      }
      const activeTournament =
        requestedTournament ??
        adminTournaments.find((tournament: Tournament) => tournament.id === storedId) ??
        adminTournaments[0];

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
      setTeams([]);
      setPairing(null);
      setProsecutionId("");
      setDefenseId("");
      setBallotForms([]);
      return;
    }

    // A late response for a tournament that is no longer selected is ignored,
    // so finalists and Ballots always belong to the selected tournament.
    let current = true;
    loadChampionship(selectedTournamentId, () => current);
    return () => {
      current = false;
    };
    // loadChampionship is scoped to this client component and reads current state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTournamentId]);

  async function loadChampionship(
    tournamentId: string,
    isCurrent: () => boolean = () => true
  ) {
    const res = await fetch(`/api/championship?tournamentId=${tournamentId}`);
    const data = await res.json();
    if (!isCurrent()) return;

    if (!res.ok) {
      setMessage(championshipErrorMessage(data.error, "LOAD", res.status));
      return;
    }

    syncChampionshipState(data);
  }

  function syncChampionshipState(data: { teams: Team[]; pairing: Pairing | null }) {
    const nextPairing = data.pairing;
    const nextCount = Math.max(nextPairing?.ballots.length || ballotCount, 1);

    setTeams(data.teams);
    setPairing(nextPairing);
    setProsecutionId(nextPairing?.prosecutionId || data.teams[0]?.id || "");
    setDefenseId(nextPairing?.defenseId || data.teams[1]?.id || "");
    setBallotCount(nextCount);
    setBallotForms(
      Array.from({ length: nextCount }, (_, index) =>
        formFromBallot(nextPairing?.ballots[index], selectedTournament?.format)
      )
    );
  }

  function updateBallotCount(value: number) {
    const nextCount = Math.max(1, value || 1);

    setBallotCount(nextCount);
    setBallotForms((current) =>
      Array.from({ length: nextCount }, (_, index) => {
        return (
          current[index] ||
          formFromBallot(pairing?.ballots[index], selectedTournament?.format)
        );
      })
    );
  }

  function updateJudgeName(index: number, judgeName: string) {
    setBallotForms((current) =>
      current.map((form, formIndex) =>
        formIndex === index ? { ...form, judgeName } : form
      )
    );
  }

  function updateScoreValue(index: number, key: string, value: string) {
    const cleanValue = clampScore(value);

    setBallotForms((current) =>
      current.map((form, formIndex) =>
        formIndex === index
          ? {
              ...form,
              scores: form.scores.map((score) =>
                score.key === key ? { ...score, value: cleanValue } : score
              ),
            }
          : form
      )
    );
  }

  function updateCorrectionReason(index: number, correctionReason: string) {
    setBallotForms((current) =>
      current.map((form, formIndex) =>
        formIndex === index ? { ...form, correctionReason } : form
      )
    );
  }

  function resetDraft(index: number) {
    setBallotForms((current) =>
      current.map((form, formIndex) =>
        formIndex === index
          ? formFromBallot(pairing?.ballots[index], selectedTournament?.format)
          : form
      )
    );
  }

  async function savePairing(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    if (!selectedTournamentId || !prosecutionId || !defenseId) {
      setMessage("Choose tournament and both finalist teams.");
      return;
    }

    const res = await authenticatedMutationFetch("/api/championship", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tournamentId: selectedTournamentId,
        prosecutionId,
        defenseId,
      }),
    });
    const data = await res.json();

    if (res.ok) {
      syncChampionshipState(data);
      setMessage("Saved championship finalist pairing.");
    } else {
      setMessage(
        championshipErrorMessage(data.error, "SAVE_FINALISTS", res.status)
      );
    }
  }

  async function saveBallot(index: number) {
    if (!pairing) {
      setMessage("Create the championship pairing first.");
      return;
    }

    const form = ballotForms[index];
    const missingScore = form.scores.find((score) => score.value === "");

    if (!form.judgeName.trim()) {
      setMessage(`Enter judge name for championship ballot ${index + 1}.`);
      return;
    }

    if (missingScore) {
      setMessage(`Missing score on ballot ${index + 1}: ${missingScore.label}`);
      return;
    }

    if (form.ballotId && !form.correctionReason.trim()) {
      setMessage(
        `Enter a correction reason for championship ballot ${index + 1}.`
      );
      return;
    }

    if (savingBallotRef.current) return;
    savingBallotRef.current = true;
    setSavingBallotIndex(index);
    setMessage("");

    try {
      const res = await authenticatedMutationFetch("/api/championship", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          pairingId: pairing.id,
          ballotId: form.ballotId,
          expectedRevisionNumber: form.revisionNumber,
          reason: form.ballotId ? form.correctionReason : undefined,
          judgeName: form.judgeName,
          scores: form.scores.map((score) => ({
            side: score.side,
            category: score.category,
            slot: score.slot,
            value: Number(score.value),
          })),
        }),
      });
      const data = await res.json().catch(() => null);

      if (res.ok && data) {
        syncChampionshipState(data);
        setMessage(`Saved championship ballot ${index + 1}.`);
      } else {
        setMessage(championshipErrorMessage(data?.error, "SAVE_BALLOT", res.status));
      }
    } catch {
      // The request may have reached the server; never claim it did not.
      setMessage(championshipErrorMessage(undefined, "SAVE_BALLOT"));
    } finally {
      savingBallotRef.current = false;
      setSavingBallotIndex(null);
    }
  }

  // Saved championship ballots keep their revision history and are changed
  // only through a reasoned correction; only unsaved drafts can be cleared.
  function clearUnsavedBallot(index: number) {
    if (ballotForms[index].ballotId) return;
    resetDraft(index);
    setMessage(`Cleared unsaved championship ballot ${index + 1}.`);
  }

  return (
    <TournamentOperationsShell navigation={navigation}>
      <div className="space-y-8 py-8 sm:py-10">
        <section>
          <Link
            href={homeLink.href}
            className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
          >
            ← {homeLink.backLabel}
          </Link>
          <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
            Championship Round
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
            Enter championship ballots separately from preliminary standings,
            CS, PD, and individual awards.
          </p>
        </section>

        <section className="border-y border-neutral-300 py-5 text-sm">
          <label className="block">
            <span className="block text-neutral-600">Tournament</span>
            <select
              className="mt-1 w-full max-w-md rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm font-semibold focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              value={selectedTournamentId}
              onChange={(e) => {
                const id = e.target.value;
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
                  {tournament.name} · {tournament.format} · {tournament.rounds} rounds
                </option>
              ))}
            </select>
          </label>
        </section>

        <form
          onSubmit={savePairing}
          className="grid gap-5 md:grid-cols-3"
        >
          <div>
            <label className="block text-sm font-semibold text-black">
              Prosecution Finalist
            </label>
            <select
              className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              value={prosecutionId}
              onChange={(e) => setProsecutionId(e.target.value)}
            >
              <option value="">Please Select</option>
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {teamLabel(team)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-semibold text-black">
              Defense Finalist
            </label>
            <select
              className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              value={defenseId}
              onChange={(e) => setDefenseId(e.target.value)}
            >
              <option value="">Please Select</option>
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {teamLabel(team)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-semibold text-black">
              Championship Ballots / Judges
            </label>
            <input
              className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
              {...COUNT_INPUT_ATTRIBUTES}
              aria-label="Championship Ballots / Judges"
              value={ballotCount}
              onChange={(e) => {
                const value = acceptedScoreInput(e.target.value);
                if (value !== null) updateBallotCount(Number(value));
              }}
            />
          </div>

          <div className="md:col-span-3">
            <button className="inline-flex min-h-11 items-center justify-center rounded-md border border-black bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]">
              Save Championship Pairing
            </button>
            {message && (
              <p role="status" className="mt-3 text-sm text-neutral-700">
                {message}
              </p>
            )}
          </div>
        </form>

        <section className="border-t border-neutral-300 pt-6">
          <h2 className="text-2xl font-semibold text-black">
            Championship Result
          </h2>
          <div className="mt-4 grid gap-4 md:grid-cols-3 lg:grid-cols-6">
            <div>
              <p className="text-sm text-neutral-600">π Ballots Won</p>
              <p className="text-2xl font-semibold text-black">
                {result.prosecutionBallots}
              </p>
            </div>
            <div>
              <p className="text-sm text-neutral-600">Δ Ballots Won</p>
              <p className="text-2xl font-semibold text-black">
                {result.defenseBallots}
              </p>
            </div>
            <div>
              <p className="text-sm text-neutral-600">Tied Ballots</p>
              <p className="text-2xl font-semibold text-black">
                {result.tiedBallots}
              </p>
            </div>
            <div>
              <p className="text-sm text-neutral-600">π Total Points</p>
              <p className="text-2xl font-semibold text-black">
                {result.prosecutionPoints}
              </p>
            </div>
            <div>
              <p className="text-sm text-neutral-600">Δ Total Points</p>
              <p className="text-2xl font-semibold text-black">
                {result.defensePoints}
              </p>
            </div>
            <div>
              <p className="text-sm text-neutral-600">Champion</p>
              <p className="font-semibold text-black">{result.champion}</p>
            </div>
          </div>
        </section>

        <section className="space-y-10">
          {ballotForms.map((form, index) => {
            const prosecutionTotal = form.scores
              .filter((score) => score.side === "P")
              .reduce((sum, score) => sum + Number(score.value || 0), 0);
            const defenseTotal = form.scores
              .filter((score) => score.side === "D")
              .reduce((sum, score) => sum + Number(score.value || 0), 0);

            return (
              <div
                key={`${form.ballotId || "new"}-${index}`}
                className="border-t border-neutral-300 pt-6"
              >
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div>
                    <h2 className="text-2xl font-semibold text-black">
                      Championship Ballot {index + 1}
                    </h2>
                    <p className="mt-1 text-sm text-neutral-600">
                      {form.ballotId ? "Saved ballot" : "Unsaved ballot"} · π{" "}
                      {prosecutionTotal} - Δ {defenseTotal}
                    </p>
                    {form.ballotId ? (
                      <p className="mt-1 text-sm text-neutral-700">
                        Saved ballots are kept for audit. To change one, enter a
                        correction reason and save the ballot again.
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => resetDraft(index)}
                      className="inline-flex min-h-10 items-center justify-center rounded-md border border-black bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                    >
                      Reset Draft
                    </button>
                    {form.ballotId ? null : (
                      <button
                        type="button"
                        onClick={() => clearUnsavedBallot(index)}
                        className="inline-flex min-h-10 items-center justify-center rounded-md border border-black bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                      >
                        Clear Unsaved Ballot
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-5">
                  <label className="block text-sm font-semibold text-black">
                    Judge Name
                  </label>
                  <input
                    className="mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                    value={form.judgeName}
                    onChange={(e) => updateJudgeName(index, e.target.value)}
                    placeholder="Judge name on paper ballot"
                  />
                </div>

                {form.ballotId && (
                  <div className="mt-5">
                    <label className="block text-sm font-semibold text-black">
                      Correction reason
                    </label>
                    <textarea
                      className="mt-2 min-h-24 w-full rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                      value={form.correctionReason}
                      onChange={(event) =>
                        updateCorrectionReason(index, event.target.value)
                      }
                      placeholder="Required for the permanent revision history"
                    />
                  </div>
                )}

                <div className="mt-6 grid gap-6 lg:grid-cols-2">
                  {(["P", "D"] as const).map((side) => (
                    <div
                      key={side}
                      className="border-t border-neutral-400 pt-4"
                    >
                      <h3 className="text-lg font-semibold text-black">
                        {side === "P" ? "Plaintiff / Prosecution" : "Defense"}
                      </h3>
                      <div className="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2">
                        {form.scores
                          .filter((score) => score.side === side)
                          .map((score) => (
                            <div
                              key={score.key}
                              className="min-w-0"
                            >
                              <label className="block text-sm text-neutral-700">
                                {score.label}
                              </label>
                              <input
                                className="mt-1 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm text-black tabular-nums focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                                {...SCORE_INPUT_ATTRIBUTES}
                                data-score-key={score.key}
                                value={score.value}
                                onChange={(e) => {
                                  const value = acceptedScoreInput(e.target.value);
                                  if (value !== null) updateScoreValue(index, score.key, value);
                                }}
                                placeholder="--"
                              />
                            </div>
                          ))}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-6 flex justify-end">
                  <button
                    type="button"
                    onClick={() => saveBallot(index)}
                    disabled={savingBallotIndex !== null}
                    className="inline-flex min-h-11 items-center justify-center rounded-md border border-black bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400 disabled:hover:bg-white"
                  >
                    {savingBallotIndex === index ? "Saving…" : "Save Championship Ballot"}
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </TournamentOperationsShell>
  );
}
