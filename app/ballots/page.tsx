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

type TeamMember = {
  id: string;
  teamId: string;
  name: string;
  preferredRole: string | null;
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
  presidingJudgeName: string | null;
  scoringJudgeNames: string | null;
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

type ScoreBoxProps = {
  score: ScoreInput;
  onChange: (key: string, value: string) => void;
  onEnter: (key: string) => void;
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

type AwardInput = {
  key: string;
  category: "attorney" | "witness";
  rank: number;
  side: "" | "P" | "D";
  studentName: string;
};

type SavedScore = {
  side: "P" | "D";
  category: string;
  slot: number | null;
  value: number;
};

type SavedAwardNomination = {
  category: "attorney" | "witness";
  side: "P" | "D";
  rank: number;
  studentName: string;
};

type EditableBallot = {
  id: string;
  pairingId: string;
  judgeName: string;
  provenance: "HISTORICAL_UNATTRIBUTED" | "ADMIN_PAPER" | "JUDGE_ONLINE";
  lifecycleStatus: "DRAFT" | "SUBMITTED" | "REOPENED";
  submitted: boolean;
  revisionNumber: number;
  pairing: {
    tournamentId: string;
  };
  scores: SavedScore[];
  awardNominations: SavedAwardNomination[];
};

type JudgeOption = {
  role: "Presiding" | "Scoring";
  name: string;
  label: string;
};

const manualJudgeSelection = "__manual__";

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

function buildScoreNavigationOrder(format?: string) {
  const witnessCount = getWitnessCount(format);
  const order = ["P-opening"];

  for (let slot = 1; slot <= witnessCount; slot += 1) {
    order.push(
      `P-direct-exam-${slot}`,
      `P-witness-direct-${slot}`,
      `P-witness-cross-${slot}`,
      `D-cross-exam-P-${slot}`
    );
  }

  order.push("P-closing", "D-opening");

  for (let slot = 1; slot <= witnessCount; slot += 1) {
    order.push(
      `D-direct-exam-${slot}`,
      `D-witness-direct-${slot}`,
      `D-witness-cross-${slot}`,
      `P-cross-exam-D-${slot}`
    );
  }

  order.push("D-closing");

  return order;
}

function clampScore(value: string) {
  if (value === "") return "";

  const numberValue = Number(value);

  if (Number.isNaN(numberValue)) return "";

  return String(Math.max(0, Math.min(10, numberValue)));
}

function focusScoreInput(scoreKey: string) {
  const inputs = Array.from(
    document.querySelectorAll<HTMLInputElement>("input[data-score-key]")
  );
  const nextInput = inputs.find((input) => input.dataset.scoreKey === scoreKey);

  nextInput?.focus();
  nextInput?.select();
}

function ScoreBox({ score, onChange, onEnter }: ScoreBoxProps) {
  return (
    <div className="rounded-xl border border-neutral-300 bg-white p-4">
      <div className="border-b border-neutral-300 pb-3 text-center text-sm font-semibold text-black">
        {score.label}
      </div>

      <div className="mt-4">
        <label className="text-sm text-black">Score:</label>
        <input
          className="mt-2 w-full rounded-lg border border-neutral-400 bg-white px-3 py-2 text-black"
          type="number"
          min="0"
          max="10"
          value={score.value}
          data-score-key={score.key}
          onChange={(e) => onChange(score.key, e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") {
              return;
            }

            e.preventDefault();
            onEnter(score.key);
          }}
          placeholder="--"
          required
        />
      </div>
    </div>
  );
}

function displayStudentName(name: string) {
  return name
    .replace(/^\d{3}-/, "")
    .replace(/\s+(Attorney|Witness)$/i, "");
}

function buildAwardInputs(): AwardInput[] {
  const awards: AwardInput[] = [];

  for (const category of ["attorney", "witness"] as const) {
    for (let rank = 1; rank <= 4; rank += 1) {
      awards.push({
        key: `${category}-${rank}`,
        category,
        rank,
        side: "",
        studentName: "",
      });
    }
  }

  return awards;
}

function splitJudgeNames(value: string | null | undefined) {
  return (value || "")
    .split(/[,，;\r\n/]+/)
    .map((name) => name.trim())
    .filter(Boolean);
}

function buildJudgeOptions(pairing: Pairing | undefined) {
  if (!pairing) {
    return [];
  }

  const seenNames = new Set<string>();
  const options: JudgeOption[] = [];

  function addOption(role: "Presiding" | "Scoring", name: string) {
    const dedupeKey = name.toLocaleLowerCase();

    if (seenNames.has(dedupeKey)) {
      return;
    }

    seenNames.add(dedupeKey);
    options.push({
      role,
      name,
      label: `${role}: ${name}`,
    });
  }

  splitJudgeNames(pairing.presidingJudgeName).forEach((name) =>
    addOption("Presiding", name)
  );
  splitJudgeNames(pairing.scoringJudgeNames).forEach((name) =>
    addOption("Scoring", name)
  );

  return options;
}

function scoreMatchesSavedScore(score: ScoreInput, savedScore: SavedScore) {
  return (
    score.side === savedScore.side &&
    score.category === savedScore.category &&
    score.slot === savedScore.slot
  );
}

function buildScoresForEdit(format: string | undefined, ballot: EditableBallot) {
  return buildScoreInputs(format).map((score) => {
    const savedScore = ballot.scores.find((item) =>
      scoreMatchesSavedScore(score, item)
    );

    if (!savedScore) {
      return score;
    }

    return {
      ...score,
      value: String(savedScore.value),
    };
  });
}

function buildAwardsForEdit(ballot: EditableBallot) {
  return buildAwardInputs().map((award) => {
    const savedAward = ballot.awardNominations.find(
      (item) =>
        item.category === award.category &&
        item.rank === award.rank
    );

    if (!savedAward) {
      return award;
    }

    return {
      ...award,
      side: savedAward.side,
      studentName: savedAward.studentName,
    };
  });
}

export default function BallotsPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [activeTournamentId, setActiveTournamentId] = useState("");
  const [activeTournamentName, setActiveTournamentName] = useState("");
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [judgeName, setJudgeName] = useState("");
  const [judgeSelection, setJudgeSelection] = useState("");
  const [scores, setScores] = useState<ScoreInput[]>([]);
  const [awards, setAwards] = useState<AwardInput[]>(buildAwardInputs());
  const [prosecutionMembers, setProsecutionMembers] = useState<TeamMember[]>([]);
  const [defenseMembers, setDefenseMembers] = useState<TeamMember[]>([]);
  const [editBallotId, setEditBallotId] = useState("");
  const [editBallot, setEditBallot] = useState<EditableBallot | null>(null);
  const [editApplied, setEditApplied] = useState(false);
  const [correctionReason, setCorrectionReason] = useState("");
  const [message, setMessage] = useState("");

  const selectedTournament = useMemo(
    () => tournaments.find((tournament) => tournament.id === selectedTournamentId),
    [tournaments, selectedTournamentId]
  );

  const selectedPairing = useMemo(
    () => pairings.find((pairing) => pairing.id === selectedPairingId),
    [pairings, selectedPairingId]
  );

  const judgeOptions = useMemo(
    () => buildJudgeOptions(selectedPairing),
    [selectedPairing]
  );

  const witnessBlocks = useMemo(
    () => buildWitnessBlocks(selectedTournament?.format),
    [selectedTournament?.format]
  );

  const scoreNavigationOrder = useMemo(
    () => buildScoreNavigationOrder(selectedTournament?.format),
    [selectedTournament?.format]
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ballotId = params.get("editBallotId") || "";

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEditBallotId(ballotId);
  }, []);

  useEffect(() => {
    if (!editBallotId) {
      return;
    }

    async function loadEditBallot() {
      setMessage("");

      const res = await fetch(`/api/ballots?id=${editBallotId}`);
      const data = await res.json();

      if (res.ok) {
        setEditBallot(data);
        setSelectedTournamentId(data.pairing.tournamentId);
      } else {
        setMessage(data.error || "Failed to load ballot for editing.");
      }
    }

    loadEditBallot();
  }, [editBallotId]);

  useEffect(() => {
    if (!selectedPairing) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setJudgeSelection("");
      setJudgeName("");
      return;
    }

    if (editBallot && editBallot.pairingId === selectedPairing.id) {
      const matchesAssignedJudge = judgeOptions.some(
        (option) => option.name === editBallot.judgeName
      );

      setJudgeSelection(
        matchesAssignedJudge ? editBallot.judgeName : manualJudgeSelection
      );
      setJudgeName(editBallot.judgeName);
      return;
    }

    if (judgeOptions.length > 0) {
      setJudgeSelection(judgeOptions[0].name);
      setJudgeName(judgeOptions[0].name);
      return;
    }

    setJudgeSelection(manualJudgeSelection);
    setJudgeName("");
  }, [selectedPairing, judgeOptions, editBallot]);

  useEffect(() => {
    async function loadPairingMembers() {
      if (!selectedPairing) {
        setProsecutionMembers([]);
        setDefenseMembers([]);
        return;
      }

      const [prosecutionRes, defenseRes] = await Promise.all([
        fetch(`/api/team-members?teamId=${selectedPairing.prosecutionId}`),
        fetch(`/api/team-members?teamId=${selectedPairing.defenseId}`),
      ]);

      const [prosecutionData, defenseData] = await Promise.all([
        prosecutionRes.json(),
        defenseRes.json(),
      ]);

      setProsecutionMembers(prosecutionData);
      setDefenseMembers(defenseData);
    }

    loadPairingMembers();
  }, [selectedPairing]);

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
      setSelectedPairingId("");
      return;
    }

    async function loadPairings() {
      const res = await fetch(`/api/pairings?tournamentId=${selectedTournamentId}`);
      const data = await res.json();

      setPairings(data);
      setSelectedPairingId((current) =>
        editBallot && editBallot.pairing.tournamentId === selectedTournamentId
          ? editBallot.pairingId
          : current && !editBallot
            ? current
            : ""
      );
    }

    loadPairings();
  }, [selectedTournamentId, editBallot]);

  useEffect(() => {
    if (editBallot && selectedPairingId === editBallot.pairingId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setScores(buildScoresForEdit(selectedTournament?.format, editBallot));
      setAwards(buildAwardsForEdit(editBallot));
      setEditApplied(true);
      return;
    }

    if (!editBallotId) {
      setScores(buildScoreInputs(selectedTournament?.format));
    }
  }, [selectedTournament?.format, editBallot, editBallotId, selectedPairingId]);

  function updateScoreValue(key: string, value: string) {
    const cleanValue = clampScore(value);

    setScores((current) =>
      current.map((score) =>
        score.key === key ? { ...score, value: cleanValue } : score
      )
    );
  }

  function moveToNextScore(currentKey: string) {
    const currentIndex = scoreNavigationOrder.indexOf(currentKey);

    if (currentIndex === -1) {
      return;
    }

    const nextKey = scoreNavigationOrder
      .slice(currentIndex + 1)
      .find((scoreKey) => scoreMap.has(scoreKey));

    if (nextKey) {
      focusScoreInput(nextKey);
    } else {
      focusScoreInput(currentKey);
    }
  }

  function renderScoreBox(scoreKey: string) {
    const score = scoreMap.get(scoreKey);

    if (!score) return null;

    return (
      <ScoreBox
        key={score.key}
        score={score}
        onChange={updateScoreValue}
        onEnter={moveToNextScore}
      />
    );
  }

  function allAwardMembers() {
    return [
      ...prosecutionMembers.map((member) => ({
        ...member,
        side: "P" as const,
        sideLabel: "P",
      })),
      ...defenseMembers.map((member) => ({
        ...member,
        side: "D" as const,
        sideLabel: "D",
      })),
    ];
  }

  function selectedAwardNamesForCategory(
    category: "attorney" | "witness",
    currentKey: string
  ) {
    return new Set(
      awards
        .filter(
          (award) =>
            award.category === category &&
            award.key !== currentKey &&
            award.studentName
        )
        .map((award) => award.studentName)
    );
  }

  function awardMemberOptions(
    side: "" | "P" | "D",
    category: "attorney" | "witness",
    currentKey: string
  ) {
    const role = category === "attorney" ? "Attorney" : "Witness";

    const members =
      side === "P"
        ? prosecutionMembers.map((member) => ({
            ...member,
            side: "P" as const,
            sideLabel: "P",
          }))
        : side === "D"
          ? defenseMembers.map((member) => ({
              ...member,
              side: "D" as const,
              sideLabel: "D",
            }))
          : allAwardMembers();

    const selectedNames = selectedAwardNamesForCategory(category, currentKey);

    return members.filter((member) => {
      return (
        !selectedNames.has(member.name) &&
        (member.preferredRole === role ||
          member.preferredRole === "Both" ||
          !member.preferredRole)
      );
    });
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
            side: value as "" | "P" | "D",
            studentName: "",
          };
        }

        const selectedMember = allAwardMembers().find(
          (member) => member.name === value
        );

        return {
          ...award,
          studentName: value,
          side: selectedMember ? selectedMember.side : award.side,
        };
      })
    );
  }

  async function updateAllLossPenalty(checked: boolean) {
    if (!selectedPairing) return;

    setMessage("");

    const res = await authenticatedMutationFetch("/api/pairings", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: selectedPairing.id,
        allLossPenalty: checked,
      }),
    });

    const data = await res.json();

    if (res.ok) {
      setPairings((current) =>
        current.map((pairing) =>
          pairing.id === selectedPairing.id ? { ...pairing, ...data } : pairing
        )
      );
      setMessage("Updated Courtroom All Loss.");
    } else {
      setMessage(data.error || "Failed to update Courtroom All Loss.");
    }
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

    if (editBallotId && !correctionReason.trim()) {
      setMessage("Enter a reason for this audited ballot correction.");
      return;
    }

    const res = await authenticatedMutationFetch("/api/ballots", {
      method: editBallotId ? "PATCH" : "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ballotId: editBallotId || undefined,
        expectedRevisionNumber: editBallot?.revisionNumber,
        reason: editBallotId ? correctionReason : undefined,
        pairingId: selectedPairingId,
        judgeName,
        scores: scores.map((score) => ({
          side: score.side,
          category: score.category,
          slot: score.slot,
          value: Number(score.value),
        })),
        awardNominations: awards
          .filter((award) => award.studentName.trim() && award.side)
          .map((award) => ({
            category: award.category,
            rank: award.rank,
            side: award.side,
            studentName: displayStudentName(award.studentName.trim()),
          })),
      }),
    });

    const data = await res.json();

    if (res.ok) {
      if (editBallotId) {
        setMessage(
          `Ballot updated. π ${data.prosecutionTotal} - Δ ${data.defenseTotal}. Margin: ${data.margin}.`
        );
        setEditBallot((current) =>
          current
            ? {
                ...current,
                judgeName: data.judgeName,
                scores: data.scores,
                awardNominations: data.awardNominations,
                revisionNumber: data.revisionNumber,
              }
            : current
        );
        setCorrectionReason("");
      } else {
        setMessage(
          `Ballot submitted. π ${data.prosecutionTotal} - Δ ${data.defenseTotal}. Margin: ${data.margin}.`
        );
        if (judgeOptions.length > 0) {
          setJudgeSelection(judgeOptions[0].name);
          setJudgeName(judgeOptions[0].name);
        } else {
          setJudgeSelection(manualJudgeSelection);
          setJudgeName("");
        }
        setScores(buildScoreInputs(selectedTournament?.format));
        setAwards(buildAwardInputs());
      }
    } else {
      setMessage(
        data.error === "CONCURRENT_MODIFICATION"
          ? "This ballot changed after you opened it. Reload before correcting it."
          : data.error || "Something went wrong"
      );
    }
  }

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-7xl space-y-8">
        <div>
          <Link href="/" className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">Ballot Entry</h1>
          <p className="mt-2 text-black">
            {editBallotId
              ? "Edit the selected paper ballot and update the existing record."
              : "Enter one paper ballot at a time. The form switches between 6v6 and 4v4 based on the tournament format."}
          </p>
          {activeTournamentId === selectedTournamentId &&
            activeTournamentName && (
              <p className="mt-2 text-sm text-black">
                Active Tournament: {activeTournamentName}
              </p>
            )}
        </div>

        {editBallotId && (
          <section className="rounded-2xl border border-neutral-300 bg-white p-4 text-sm text-black">
            Editing an existing ballot.
            {!editApplied && " Loading saved scores and awards..."}
          </section>
        )}

        {editBallotId && (
          <section className="rounded-2xl border border-neutral-300 bg-white p-4">
            <label className="block text-sm font-medium text-black">
              Correction reason
            </label>
            <textarea
              className="mt-2 min-h-24 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={correctionReason}
              onChange={(event) => setCorrectionReason(event.target.value)}
              placeholder="Required for the permanent revision history"
            />
            {editBallot?.lifecycleStatus === "REOPENED" && (
              <p className="mt-2 text-sm text-black">
                This ballot is reopened for its assigned Judge and cannot be
                corrected through the ADMIN paper-entry form.
              </p>
            )}
          </section>
        )}

        <section className="grid gap-5 rounded-2xl border border-neutral-300 bg-white p-6 md:grid-cols-3">
          <div>
            <label className="block text-sm font-medium text-black">
              Tournament
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedTournamentId}
              onChange={(e) => {
                setEditBallotId("");
                setEditBallot(null);
                setEditApplied(false);
                setSelectedTournamentId(e.target.value);
                setSelectedPairingId("");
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

          <div>
            <label className="block text-sm font-medium text-black">
              Pairing
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedPairingId}
              onChange={(e) => setSelectedPairingId(e.target.value)}
              disabled={Boolean(editBallotId)}
            >
              <option value="">Please Select</option>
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
            {!selectedPairing && (
              <input
                className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                value=""
                disabled
                placeholder="Select a pairing first"
              />
            )}

            {selectedPairing && judgeOptions.length > 0 && (
              <>
                <select
                  className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                  value={judgeSelection}
                  onChange={(e) => {
                    const value = e.target.value;

                    setJudgeSelection(value);

                    if (value === manualJudgeSelection) {
                      setJudgeName("");
                    } else {
                      setJudgeName(value);
                    }
                  }}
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
                    Other / Manual Entry
                  </option>
                </select>

                {judgeSelection === manualJudgeSelection && (
                  <input
                    className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                    value={judgeName}
                    onChange={(e) => setJudgeName(e.target.value)}
                    placeholder="Judge name on paper ballot"
                  />
                )}
              </>
            )}

            {selectedPairing && judgeOptions.length === 0 && (
              <>
                <input
                  className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                  value={judgeName}
                  onChange={(e) => setJudgeName(e.target.value)}
                  placeholder="Judge name on paper ballot"
                />
                <p className="mt-2 text-sm text-black">
                  No judges assigned for this pairing. Add judges in Courtroom
                  Schedule or enter manually.
                </p>
              </>
            )}
          </div>
        </section>

        {selectedPairing && (
          <section className="rounded-2xl border border-neutral-300 bg-white p-4 text-sm text-black">
            <label className="flex items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="h-4 w-4 accent-black"
                checked={
                  selectedPairing.prosecutionAllLossPenalty ||
                  selectedPairing.defenseAllLossPenalty
                }
                onChange={(e) => updateAllLossPenalty(e.target.checked)}
              />
              <span>Courtroom All Loss</span>
            </label>
            <p className="mt-2 text-black">
              Applies to both teams in this courtroom. Scores and PD still
              count; each team loses 1 tournament ballot win in standings.
            </p>
          </section>
        )}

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
                {renderScoreBox("P-opening")}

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
                        {renderScoreBox(block.directAttorneyKey)}
                        {renderScoreBox(block.directWitnessKey)}
                        {renderScoreBox(block.crossingAttorneyKey)}
                        {renderScoreBox(block.crossWitnessKey)}
                      </div>
                    </div>
                  ))}

                {renderScoreBox("P-closing")}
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
                {renderScoreBox("D-opening")}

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
                        {renderScoreBox(block.directAttorneyKey)}
                        {renderScoreBox(block.directWitnessKey)}
                        {renderScoreBox(block.crossingAttorneyKey)}
                        {renderScoreBox(block.crossWitnessKey)}
                      </div>
                    </div>
                  ))}

                {renderScoreBox("D-closing")}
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
            <div className="mb-5 border-b border-neutral-300 pb-4">
              <h2 className="text-xl font-semibold text-black">
                Individual Awards
              </h2>
              <p className="mt-2 text-sm text-black">
                Enter the OA / OW section from the bottom of the paper ballot.
                Rank 1/2/3/4 gives 4/3/2/1 points; winning side bonus is added
                automatically. Tied ballots receive no winner-side bonus.
              </p>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              {(["attorney", "witness"] as const).map((category) => (
                <div
                  key={category}
                  className="rounded-2xl border border-neutral-300 bg-neutral-50 p-4"
                >
                  <h3 className="text-center text-lg font-semibold text-black">
                    {category === "attorney"
                      ? "Outstanding Attorneys"
                      : "Outstanding Witnesses"}
                  </h3>

                  <div className="mt-4 space-y-3">
                    {awards
                      .filter((award) => award.category === category)
                      .map((award) => {
                        const memberOptions = awardMemberOptions(
                          award.side,
                          award.category,
                          award.key
                        );
                        const hasSelectedMember = memberOptions.some(
                          (member) => member.name === award.studentName
                        );

                        return (
                          <div
                            key={award.key}
                            className="grid gap-3 rounded-xl border border-neutral-300 bg-white p-3 md:grid-cols-[5rem_7rem_1fr]"
                          >
                            <div className="text-sm font-semibold text-black">
                              Rank {award.rank}
                            </div>

                            <select
                              className="rounded-lg border border-neutral-400 bg-white px-3 py-2 text-black"
                              value={award.side}
                              onChange={(e) =>
                                updateAward(award.key, "side", e.target.value)
                              }
                            >
                              <option value="">--</option>
                              <option value="P">P</option>
                              <option value="D">D</option>
                            </select>

                            <select
                              className="rounded-lg border border-neutral-400 bg-white px-3 py-2 text-black"
                              value={award.studentName}
                              onChange={(e) =>
                                updateAward(
                                  award.key,
                                  "studentName",
                                  e.target.value
                                )
                              }
                            >
                              <option value="">Please Select</option>
                              {award.studentName && !hasSelectedMember && (
                                <option value={award.studentName}>
                                  {displayStudentName(award.studentName)}
                                </option>
                              )}
                              {memberOptions.map((member) => (
                                <option
                                  key={`${award.key}-${member.id}`}
                                  value={member.name}
                                >
                                  {displayStudentName(member.name)} · {member.sideLabel}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                  </div>
                </div>
              ))}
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

              <button
                disabled={editBallot?.lifecycleStatus === "REOPENED"}
                className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {editBallotId ? "Update Ballot" : "Save Paper Ballot"}
              </button>
            </div>

            {message && (
              <p className="mt-4 text-sm text-black">
                {message}
                {editBallotId && message.startsWith("Ballot updated.") && (
                  <>
                    {" "}
                    <a href="/ballot-review" className="underline">
                      Back to Ballot Review
                    </a>
                  </>
                )}
              </p>
            )}
          </section>
        </form>
      </div>
    </main>
  );
}
