"use client";

import { useEffect, useMemo, useState } from "react";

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
  prosecutionTeam: Team | null;
  defenseTeam: Team | null;
};

type ScoreInput = {
  key: string;
  side: "P" | "D";
  category: string;
  label: string;
  slot: number | null;
  value: string;
};

type WitnessBlock = {
  side: "P" | "D";
  slot: number;
  title: string;
  directAttorneyKey: string;
  directWitnessKey: string;
  crossingAttorneyKey: string;
  crossWitnessKey: string;
};

function getWitnessCount(format?: string) {
  return format === "4v4" ? 2 : 3;
}

function buildScoreInputs(format?: string): ScoreInput[] {
  const witnessCount = getWitnessCount(format);
  const scores: ScoreInput[] = [];

  scores.push({
    key: "P-opening",
    side: "P",
    category: "opening",
    label: "π Opening Statement",
    slot: null,
    value: "",
  });

  scores.push({
    key: "D-opening",
    side: "D",
    category: "opening",
    label: "Δ Opening Statement",
    slot: null,
    value: "",
  });

  for (let slot = 1; slot <= witnessCount; slot += 1) {
    scores.push(
      {
        key: `P-direct-exam-${slot}`,
        side: "P",
        category: "direct_exam",
        label: "Directing Attorney",
        slot,
        value: "",
      },
      {
        key: `P-witness-direct-${slot}`,
        side: "P",
        category: "witness_direct",
        label: "Witness (Direct)",
        slot,
        value: "",
      },
      {
        key: `P-witness-cross-${slot}`,
        side: "P",
        category: "witness_cross",
        label: "Witness (Cross)",
        slot,
        value: "",
      },
      {
        key: `D-cross-exam-P-${slot}`,
        side: "D",
        category: "cross_exam",
        label: "Crossing Attorney",
        slot,
        value: "",
      }
    );
  }

  for (let slot = 1; slot <= witnessCount; slot += 1) {
    scores.push(
      {
        key: `D-direct-exam-${slot}`,
        side: "D",
        category: "direct_exam",
        label: "Directing Attorney",
        slot,
        value: "",
      },
      {
        key: `D-witness-direct-${slot}`,
        side: "D",
        category: "witness_direct",
        label: "Witness (Direct)",
        slot,
        value: "",
      },
      {
        key: `D-witness-cross-${slot}`,
        side: "D",
        category: "witness_cross",
        label: "Witness (Cross)",
        slot,
        value: "",
      },
      {
        key: `P-cross-exam-D-${slot}`,
        side: "P",
        category: "cross_exam",
        label: "Crossing Attorney",
        slot,
        value: "",
      }
    );
  }

  scores.push({
    key: "P-closing",
    side: "P",
    category: "closing",
    label: "π Closing Argument",
    slot: null,
    value: "",
  });

  scores.push({
    key: "D-closing",
    side: "D",
    category: "closing",
    label: "Δ Closing Argument",
    slot: null,
    value: "",
  });

  return scores;
}

function buildWitnessBlocks(format?: string): WitnessBlock[] {
  const witnessCount = getWitnessCount(format);
  const blocks: WitnessBlock[] = [];

  for (let slot = 1; slot <= witnessCount; slot += 1) {
    blocks.push({
      side: "P",
      slot,
      title: `π Witness #${slot}`,
      directAttorneyKey: `P-direct-exam-${slot}`,
      directWitnessKey: `P-witness-direct-${slot}`,
      crossingAttorneyKey: `D-cross-exam-P-${slot}`,
      crossWitnessKey: `P-witness-cross-${slot}`,
    });
  }

  for (let slot = 1; slot <= witnessCount; slot += 1) {
    blocks.push({
      side: "D",
      slot,
      title: `Δ Witness #${slot}`,
      directAttorneyKey: `D-direct-exam-${slot}`,
      directWitnessKey: `D-witness-direct-${slot}`,
      crossingAttorneyKey: `P-cross-exam-D-${slot}`,
      crossWitnessKey: `D-witness-cross-${slot}`,
    });
  }

  return blocks;
}

function clampScore(value: string) {
  if (value === "") return "";

  const numberValue = Number(value);

  if (Number.isNaN(numberValue)) return "";

  return String(Math.max(1, Math.min(10, numberValue)));
}

export default function BallotsPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [judgeName, setJudgeName] = useState("");
  const [scores, setScores] = useState<ScoreInput[]>([]);
  const [message, setMessage] = useState("");

  const selectedTournament = useMemo(
    () => tournaments.find((tournament) => tournament.id === selectedTournamentId),
    [tournaments, selectedTournamentId]
  );

  const selectedPairing = useMemo(
    () => pairings.find((pairing) => pairing.id === selectedPairingId),
    [pairings, selectedPairingId]
  );

  const witnessBlocks = useMemo(
    () => buildWitnessBlocks(selectedTournament?.format),
    [selectedTournament?.format]
  );

  const scoreMap = useMemo(() => {
    return new Map(scores.map((score) => [score.key, score]));
  }, [scores]);

  const prosecutionTotal = scores
    .filter((score) => score.side === "P")
    .reduce((sum, score) => sum + Number(score.value || 0), 0);

  const defenseTotal = scores
    .filter((score) => score.side === "D")
    .reduce((sum, score) => sum + Number(score.value || 0), 0);

  useEffect(() => {
    async function loadTournaments() {
      const res = await fetch("/api/tournaments");
      const data = await res.json();

      setTournaments(data);

      if (data.length > 0) {
        setSelectedTournamentId(data[0].id);
      }
    }

    loadTournaments();
  }, []);

  useEffect(() => {
    if (!selectedTournamentId) return;

    async function loadPairings() {
      const res = await fetch(`/api/pairings?tournamentId=${selectedTournamentId}`);
      const data = await res.json();

      setPairings(data);

      if (data.length > 0) {
        setSelectedPairingId(data[0].id);
      } else {
        setSelectedPairingId("");
      }
    }

    loadPairings();
  }, [selectedTournamentId]);

  useEffect(() => {
    setScores(buildScoreInputs(selectedTournament?.format));
  }, [selectedTournament?.format]);

  function updateScoreValue(key: string, value: string) {
    const cleanValue = clampScore(value);

    setScores((current) =>
      current.map((score) =>
        score.key === key ? { ...score, value: cleanValue } : score
      )
    );
  }


  async function submitBallot(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    if (!selectedPairingId) {
      setMessage("Choose a pairing first.");
      return;
    }

    if (!judgeName.trim()) {
      setMessage("Enter the judge name.");
      return;
    }

    const missingScore = scores.find((score) => score.value === "");

    if (missingScore) {
      setMessage(`Missing score: ${missingScore.label}`);
      return;
    }

    const res = await fetch("/api/ballots", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        pairingId: selectedPairingId,
        judgeName,
        scores: scores.map((score) => ({
          side: score.side,
          category: score.category,
          slot: score.slot,
          value: Number(score.value),
        })),
      }),
    });

    const data = await res.json();

    if (res.ok) {
      setMessage(
        `Ballot submitted. π ${data.prosecutionTotal} - Δ ${data.defenseTotal}. Margin: ${data.margin}.`
      );
      setJudgeName("");
      setScores(buildScoreInputs(selectedTournament?.format));
    } else {
      setMessage(data.error || "Something went wrong");
    }
  }

  function ScoreBox({ scoreKey }: { scoreKey: string }) {
    const score = scoreMap.get(scoreKey);

    if (!score) return null;

    return (
      <div className="rounded-xl border border-neutral-300 bg-white p-4">
        <div className="border-b border-neutral-300 pb-3 text-center text-sm font-semibold text-black">
          {score.label}
        </div>

        <div className="mt-4">
          <label className="text-sm text-black">Score:</label>
          <select
            className="mt-2 w-full rounded-lg border border-neutral-400 bg-white px-3 py-2 text-black"
            value={score.value}
            onChange={(e) => updateScoreValue(score.key, e.target.value)}
            required
          >
            <option value="">—</option>
            {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-7xl space-y-8">
        <div>
          <a href="/" className="text-sm text-black hover:underline">
            ← Back
          </a>
          <h1 className="mt-6 text-3xl font-semibold text-black">Ballot Entry</h1>
          <p className="mt-2 text-black">
            Enter one paper ballot at a time. The form switches between 6v6 and
            4v4 based on the tournament format.
          </p>
        </div>

        <section className="grid gap-5 rounded-2xl border border-neutral-300 bg-white p-6 md:grid-cols-3">
          <div>
            <label className="block text-sm font-medium text-black">
              Tournament
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedTournamentId}
              onChange={(e) => setSelectedTournamentId(e.target.value)}
            >
              {tournaments.map((tournament) => (
                <option key={tournament.id} value={tournament.id}>
                  {tournament.name} · {tournament.format}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-black">
              Pairing
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedPairingId}
              onChange={(e) => setSelectedPairingId(e.target.value)}
            >
              {pairings.map((pairing) => (
                <option key={pairing.id} value={pairing.id}>
                  Round {pairing.roundNumber} · Room {pairing.room || "—"} · π
                  Team {pairing.prosecutionTeam?.teamNumber || "?"} vs Δ Team{" "}
                  {pairing.defenseTeam?.teamNumber || "?"}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-black">
              Judge Name
            </label>
            <input
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={judgeName}
              onChange={(e) => setJudgeName(e.target.value)}
              placeholder="Judge name on paper ballot"
            />
          </div>
        </section>

        <form onSubmit={submitBallot} className="space-y-6">
          <section className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-neutral-300 bg-white p-6">
              <div className="mb-5 border-b border-neutral-300 pb-4 text-center">
                <h2 className="text-xl font-semibold text-black">
                  PLAINTIFF / PROSECUTION
                </h2>
                <p className="mt-2 text-sm text-black">
                  π Team {selectedPairing?.prosecutionTeam?.teamNumber || "?"}
                  {selectedPairing?.prosecutionTeam?.name
                    ? ` · ${selectedPairing.prosecutionTeam.name}`
                    : ""}
                </p>
              </div>

              <div className="space-y-4">
                <ScoreBox scoreKey="P-opening" />

                {witnessBlocks
                  .filter((block) => block.side === "P")
                  .map((block) => (
                    <div
                      key={block.title}
                      className="rounded-2xl border border-neutral-300 bg-neutral-50 p-4"
                    >
                      <h3 className="mb-4 text-center font-semibold text-black">
                        {block.title}
                      </h3>

                      <div className="grid gap-4 md:grid-cols-2">
                        <ScoreBox scoreKey={block.directAttorneyKey} />
                        <ScoreBox scoreKey={block.directWitnessKey} />
                        <ScoreBox scoreKey={block.crossingAttorneyKey} />
                        <ScoreBox scoreKey={block.crossWitnessKey} />
                      </div>
                    </div>
                  ))}

                <ScoreBox scoreKey="P-closing" />
              </div>

              <div className="mt-6 rounded-xl border border-neutral-300 bg-white p-4 text-right">
                <p className="text-sm text-black">π Total</p>
                <p className="text-3xl font-semibold text-black">
                  {prosecutionTotal}
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-neutral-300 bg-white p-6">
              <div className="mb-5 border-b border-neutral-300 pb-4 text-center">
                <h2 className="text-xl font-semibold text-black">DEFENSE</h2>
                <p className="mt-2 text-sm text-black">
                  Δ Team {selectedPairing?.defenseTeam?.teamNumber || "?"}
                  {selectedPairing?.defenseTeam?.name
                    ? ` · ${selectedPairing.defenseTeam.name}`
                    : ""}
                </p>
              </div>

              <div className="space-y-4">
                <ScoreBox scoreKey="D-opening" />

                {witnessBlocks
                  .filter((block) => block.side === "D")
                  .map((block) => (
                    <div
                      key={block.title}
                      className="rounded-2xl border border-neutral-300 bg-neutral-50 p-4"
                    >
                      <h3 className="mb-4 text-center font-semibold text-black">
                        {block.title}
                      </h3>

                      <div className="grid gap-4 md:grid-cols-2">
                        <ScoreBox scoreKey={block.directAttorneyKey} />
                        <ScoreBox scoreKey={block.directWitnessKey} />
                        <ScoreBox scoreKey={block.crossingAttorneyKey} />
                        <ScoreBox scoreKey={block.crossWitnessKey} />
                      </div>
                    </div>
                  ))}

                <ScoreBox scoreKey="D-closing" />
              </div>

              <div className="mt-6 rounded-xl border border-neutral-300 bg-white p-4 text-right">
                <p className="text-sm text-black">Δ Total</p>
                <p className="text-3xl font-semibold text-black">
                  {defenseTotal}
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-neutral-300 bg-white p-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="text-sm text-black">
                Current result:{" "}
                {prosecutionTotal === defenseTotal
                  ? "Tie"
                  : prosecutionTotal > defenseTotal
                    ? "π leads"
                    : "Δ leads"}{" "}
                · Margin {Math.abs(prosecutionTotal - defenseTotal)}
              </div>

              <button className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100">
                Save Paper Ballot
              </button>
            </div>

            {message && <p className="mt-4 text-sm text-black">{message}</p>}
          </section>
        </form>
      </div>
    </main>
  );
}
