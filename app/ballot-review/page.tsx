"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { authenticatedMutationFetch } from "@/lib/identity/authenticated-fetch";

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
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

export default function BallotReviewPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [ballots, setBallots] = useState<Ballot[]>([]);
  const [message, setMessage] = useState("");

  const pairingMap = useMemo(() => {
    return new Map(pairings.map((pairing) => [pairing.id, pairing]));
  }, [pairings]);

  const filteredBallots = useMemo(() => {
    const pairingIds = new Set(pairings.map((pairing) => pairing.id));

    return ballots.filter((ballot) => pairingIds.has(ballot.pairingId));
  }, [ballots, pairings]);

  useEffect(() => {
    async function loadTournaments() {
      const res = await fetch("/api/tournaments");
      const data = await res.json();

      setTournaments(data);

      const storedId = window.localStorage.getItem("activeTournamentId") || "";
      const storedName =
        window.localStorage.getItem("activeTournamentName") || "";
      const activeTournament = data.find(
        (tournament: Tournament) => tournament.id === storedId
      );

      if (activeTournament) {
        setActiveTournamentId(storedId);
        setActiveTournamentName(storedName || activeTournament.name);
        setSelectedTournamentId(storedId);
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

    async function loadData() {
      const pairingsRes = await fetch(`/api/pairings?tournamentId=${selectedTournamentId}`);
      const pairingsData = await pairingsRes.json();

      const ballotsRes = await fetch(
        `/api/ballots?tournamentId=${selectedTournamentId}`
      );
      const ballotsData = await ballotsRes.json();

      setPairings(pairingsData);
      setBallots(ballotsData);
    }

    loadData();
  }, [selectedTournamentId]);

  async function deleteBallot(ballotId: string) {
    const confirmed = window.confirm(
      "Delete this ballot? This removes the ballot and all score items."
    );

    if (!confirmed) return;

    setMessage("");

    const res = await authenticatedMutationFetch(`/api/ballots?id=${ballotId}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });

    const data = await res.json();

    if (res.ok) {
      setBallots((current) => current.filter((ballot) => ballot.id !== ballotId));
      setMessage("Ballot deleted.");
    } else {
      setMessage(data.error || "Failed to delete ballot.");
    }
  }

  async function reopenBallot(ballot: Ballot) {
    const reason = window.prompt(
      "Reason for reopening this Judge ballot (saved in revision history):"
    );
    if (reason === null) return;
    if (!reason.trim()) {
      setMessage("A reopening reason is required.");
      return;
    }

    setMessage("");
    const res = await authenticatedMutationFetch("/api/ballots", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ballotId: ballot.id,
        expectedRevisionNumber: ballot.revisionNumber,
        reason,
      }),
    });
    const data = await res.json();
    if (res.ok) {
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
      setMessage("Ballot reopened for its assigned Judge.");
    } else {
      setMessage(
        data.error === "CONCURRENT_MODIFICATION"
          ? "This ballot changed after the list loaded. Reload before reopening it."
          : data.error || "Failed to reopen ballot."
      );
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
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-6xl space-y-8">
        <div>
          <Link href="/" className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Ballot Review
          </h1>
          <p className="mt-2 text-black">
            Review submitted paper ballot entries and delete mistaken entries.
          </p>
          {activeTournamentId === selectedTournamentId &&
            activeTournamentName && (
              <p className="mt-2 text-sm text-black">
                Active Tournament: {activeTournamentName}
              </p>
            )}
        </div>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <label className="block text-sm font-medium text-black">
            Tournament
          </label>
          <select
            className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
            value={selectedTournamentId}
            onChange={(e) => setSelectedTournamentId(e.target.value)}
          >
            <option value="">Please Select</option>
            {tournaments.map((tournament) => (
              <option key={tournament.id} value={tournament.id}>
                {tournament.name} · {tournament.format}
              </option>
            ))}
          </select>

          {message && <p className="mt-4 text-sm text-black">{message}</p>}
        </section>

        <section className="space-y-4">
          {filteredBallots.length === 0 && (
            <div className="rounded-2xl border border-neutral-300 bg-white p-6 text-black">
              No ballots found for this tournament.
            </div>
          )}

          {filteredBallots.map((ballot) => {
            const pairing = pairingMap.get(ballot.pairingId);

            return (
              <div
                key={ballot.id}
                className="rounded-2xl border border-neutral-300 bg-white p-6"
              >
                <div className="grid gap-4 md:grid-cols-[1.2fr_1fr_auto] md:items-center">
                  <div>
                    <p className="text-sm font-medium text-black">
                      Round {pairing?.roundNumber || "?"} · Room{" "}
                      {pairing?.room || "—"} · Judge {ballot.judgeName}
                    </p>
                    <h2 className="mt-2 text-xl font-semibold text-black">
                      π Team {pairing?.prosecutionTeam?.teamNumber || "?"} vs Δ
                      Team {pairing?.defenseTeam?.teamNumber || "?"}
                    </h2>
                    <p className="mt-2 text-sm text-black">
                      Winner: {getWinnerLabel(ballot, pairing)} · Margin{" "}
                      {ballot.margin ?? 0}
                    </p>
                    <p className="mt-2 text-sm text-black">
                      Status: {ballot.lifecycleStatus}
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
                          onClick={() => reopenBallot(ballot)}
                          className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
                        >
                          Reopen for Judge
                        </button>
                      )}
                    <button
                      onClick={() => deleteBallot(ballot.id)}
                      className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      </div>
    </main>
  );
}
