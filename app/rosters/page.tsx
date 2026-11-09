"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import {
  officialRosterSaveMessage,
  saveOfficialRoster,
} from "@/lib/authorization/admin-roster-client";

const STATE_WITNESSES = ["Morgan Hale", "Taylor Brooks", "Avery Reed, M.D."];
const DEFENSE_WITNESSES = ["Alex Carter", "Riley Stone, M.D.", "Jordan Miller"];

type Tournament = {
  id: string;
  name: string;
  rounds: number;
  format: string;
};

type Team = {
  id: string;
  tournamentId: string;
  teamNumber: string;
  name: string | null;
};

type TeamMember = {
  id: string;
  teamId: string;
  name: string;
  preferredRole: string | null;
  sidePreference: string | null;
  characterName: string | null;
  notes: string | null;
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

type SavedAssignment = {
  id: string;
  pairingId: string;
  teamId: string;
  memberId: string;
  side: string;
  role: string;
  witnessSlot: number | null;
  member: TeamMember;
};

type RosterRole = {
  key: string;
  side: "P" | "D";
  role: string;
  witnessSlot: number | null;
  label: string;
  memberId: string;
};

function makeKey(side: "P" | "D", role: string, witnessSlot: number | null) {
  return `${side}-${role}-${witnessSlot ?? "none"}`;
}

function buildRosterRoles(side: "P" | "D"): RosterRole[] {
  return [
    {
      key: makeKey(side, "opening", null),
      side,
      role: "opening",
      witnessSlot: null,
      label: side === "P" ? "π Opening Attorney" : "Δ Opening Attorney",
      memberId: "",
    },
    {
      key: makeKey(side, "witness", 1),
      side,
      role: "witness",
      witnessSlot: 1,
      label: "Witness 1 Performer",
      memberId: "",
    },
    {
      key: makeKey(side, "direct_attorney", 1),
      side,
      role: "direct_attorney",
      witnessSlot: 1,
      label: "Witness 1 Directing Attorney",
      memberId: "",
    },
    {
      key: makeKey(side, "witness", 2),
      side,
      role: "witness",
      witnessSlot: 2,
      label: "Witness 2 Performer",
      memberId: "",
    },
    {
      key: makeKey(side, "direct_attorney", 2),
      side,
      role: "direct_attorney",
      witnessSlot: 2,
      label: "Witness 2 Directing Attorney",
      memberId: "",
    },
    {
      key: makeKey(side, "closing", null),
      side,
      role: "closing",
      witnessSlot: null,
      label: side === "P" ? "π Closing Attorney" : "Δ Closing Attorney",
      memberId: "",
    },
  ];
}

export default function RostersPage() {
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [pairings, setPairings] = useState<Pairing[]>([]);
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [side, setSide] = useState<"P" | "D">("P");
  // Members are kept with the team they were loaded for, so switching to a
  // pairing of the same team keeps them and another team's never show.
  const [loadedMembers, setLoadedMembers] = useState<{
    teamId: string;
    members: TeamMember[];
  }>({ teamId: "", members: [] });
  const [witness1, setWitness1] = useState(STATE_WITNESSES[0]);
  const [witness2, setWitness2] = useState(STATE_WITNESSES[1]);
  const [roles, setRoles] = useState<RosterRole[]>(buildRosterRoles("P"));
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const selectedPairing = useMemo(
    () => pairings.find((pairing) => pairing.id === selectedPairingId),
    [pairings, selectedPairingId]
  );

  const selectedTeam = useMemo(() => {
    if (!selectedPairing) return null;
    return side === "P"
      ? selectedPairing.prosecutionTeam
      : selectedPairing.defenseTeam;
  }, [selectedPairing, side]);

  const members =
    selectedTeam?.id && loadedMembers.teamId === selectedTeam.id
      ? loadedMembers.members
      : [];

  const witnessPool = side === "P" ? STATE_WITNESSES : DEFENSE_WITNESSES;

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

    let current = true;

    async function loadPairings() {
      const res = await fetch(`/api/pairings?tournamentId=${selectedTournamentId}`);
      const data = await res.json();
      // Ignore a response for a tournament that is no longer selected.
      if (!current) return;

      setPairings(data);

      if (data.length > 0) {
        setSelectedPairingId(data[0].id);
      } else {
        setSelectedPairingId("");
      }
    }

    loadPairings();
    return () => {
      current = false;
    };
  }, [selectedTournamentId]);

  useEffect(() => {
    if (!selectedTeam?.id) return;

    let current = true;
    const teamId = selectedTeam.id;

    async function loadMembers() {
      const res = await fetch(`/api/team-members?teamId=${teamId}`);
      const data = await res.json();
      if (current) setLoadedMembers({ teamId, members: data });
    }

    loadMembers();
    return () => {
      current = false;
    };
  }, [selectedTeam?.id]);

  useEffect(() => {
    if (!selectedPairingId || !selectedTeam?.id) return;

    let current = true;

    async function loadSavedRoster() {
      const res = await fetch(
        `/api/rosters?pairingId=${selectedPairingId}&teamId=${selectedTeam?.id}&side=${side}`
      );
      const data: SavedAssignment[] = await res.json();
      // A late response for a previously selected pairing or side must not
      // replace the form, or saving would write it onto the selected pairing.
      if (!current) return;

      const nextRoles = buildRosterRoles(side).map((role) => {
        const saved = data.find(
          (assignment) =>
            assignment.role === role.role &&
            assignment.witnessSlot === role.witnessSlot
        );

        return saved ? { ...role, memberId: saved.memberId } : role;
      });

      setRoles(nextRoles);
    }

    loadSavedRoster();
    return () => {
      current = false;
    };
  }, [selectedPairingId, selectedTeam?.id, side]);

  function updateRole(key: string, memberId: string) {
    setRoles((current) =>
      current.map((role) =>
        role.key === key ? { ...role, memberId } : role
      )
    );
  }

  function changeSide(nextSide: "P" | "D") {
    const nextPool = nextSide === "P" ? STATE_WITNESSES : DEFENSE_WITNESSES;
    setSide(nextSide);
    setWitness1(nextPool[0]);
    setWitness2(nextPool[1]);
    setRoles(buildRosterRoles(nextSide));
    setMessage("");
  }

  async function saveRoster(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    if (!selectedPairing || !selectedTeam) {
      setMessage("Missing pairing or team.");
      return;
    }

    if (witness1 === witness2) {
      setMessage("Witness 1 and Witness 2 cannot be the same.");
      return;
    }

    setSaving(true);
    try {
      const result = await saveOfficialRoster({
        pairingId: selectedPairing.id,
        teamId: selectedTeam.id,
        side,
        selectedWitnesses: [witness1, witness2],
        assignments: roles.map((role) => ({
          memberId: role.memberId,
          side: role.side,
          role: role.role,
          witnessSlot: role.witnessSlot,
        })),
      });
      setMessage(officialRosterSaveMessage(result));
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-6xl space-y-8">
        <div>
          <Link href="/" className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Official Roster
          </h1>
          <p className="mt-2 text-black">
            2026 Summer format: each side selects 2 witnesses from a pool of 3, then assigns student roles.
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
              onChange={(e) => {
                setSelectedTournamentId(e.target.value);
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
              Pairing / Round
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedPairingId}
              onChange={(e) => {
                setSelectedPairingId(e.target.value);
              }}
            >
              <option value="">Please Select</option>
              {pairings.map((pairing) => (
                <option key={pairing.id} value={pairing.id}>
                  Round {pairing.roundNumber} · Room {pairing.room || "—"} · π Team{" "}
                  {pairing.prosecutionTeam?.teamNumber || "?"} vs Δ Team{" "}
                  {pairing.defenseTeam?.teamNumber || "?"}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-black">
              Side / Team
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={side}
              onChange={(e) => changeSide(e.target.value as "P" | "D")}
            >
              <option value="">--</option>
              <option value="P">
                π Team {selectedPairing?.prosecutionTeam?.teamNumber || "?"}
              </option>
              <option value="D">
                Δ Team {selectedPairing?.defenseTeam?.teamNumber || "?"}
              </option>
            </select>
          </div>
        </section>

        <form
          onSubmit={saveRoster}
          className="space-y-6 rounded-2xl border border-neutral-300 bg-white p-6"
        >
          <div>
            <h2 className="text-xl font-semibold text-black">
              {side === "P" ? "π / State" : "Δ / Defense"}
              {selectedTeam ? ` · Team ${selectedTeam.teamNumber}` : ""}
            </h2>
            <p className="mt-1 text-sm text-black">
              Select 2 witnesses, then assign opening, each witness performer, each directing attorney, and closing. Cross-examination attorneys are not locked on this roster.
            </p>
          </div>

          <section className="grid gap-5 md:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-black">
                Witness 1 Selected
              </label>
              <select
                className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                value={witness1}
                onChange={(e) => setWitness1(e.target.value)}
              >
                {witnessPool.map((witness) => (
                  <option key={witness} value={witness}>
                    {witness}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-black">
                Witness 2 Selected
              </label>
              <select
                className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                value={witness2}
                onChange={(e) => setWitness2(e.target.value)}
              >
                {witnessPool.map((witness) => (
                  <option key={witness} value={witness}>
                    {witness}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section className="space-y-4">
            <div className="rounded-xl border border-neutral-300 bg-white p-4">
              <label className="block text-sm font-medium text-black">
                {side === "P" ? "π Opening Attorney" : "Δ Opening Attorney"}
              </label>
              <select
                className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                value={roles.find((role) => role.role === "opening")?.memberId || ""}
                onChange={(e) =>
                  updateRole(makeKey(side, "opening", null), e.target.value)
                }
              >
                <option value="">--</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </div>

            {[1, 2].map((slot) => {
              const selectedWitness = slot === 1 ? witness1 : witness2;
              const witnessRole = roles.find(
                (role) => role.role === "witness" && role.witnessSlot === slot
              );
              const directAttorneyRole = roles.find(
                (role) =>
                  role.role === "direct_attorney" && role.witnessSlot === slot
              );

              return (
                <div
                  key={slot}
                  className="rounded-xl border border-neutral-300 bg-white p-4"
                >
                  <div className="mb-4 border-b border-neutral-300 pb-3">
                    <p className="font-semibold text-black">
                      Witness {slot}: {selectedWitness}
                    </p>
                    <p className="mt-1 text-sm text-black">
                      Assign the student playing this witness and the directing attorney.
                    </p>
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <div>
                      <label className="block text-sm font-medium text-black">
                        Witness Performer
                      </label>
                      <select
                        className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                        value={witnessRole?.memberId || ""}
                        onChange={(e) =>
                          updateRole(
                            makeKey(side, "witness", slot),
                            e.target.value
                          )
                        }
                      >
                        <option value="">--</option>
                        {members.map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-black">
                        Directing Attorney
                      </label>
                      <select
                        className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                        value={directAttorneyRole?.memberId || ""}
                        onChange={(e) =>
                          updateRole(
                            makeKey(side, "direct_attorney", slot),
                            e.target.value
                          )
                        }
                      >
                        <option value="">--</option>
                        {members.map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              );
            })}

            <div className="rounded-xl border border-neutral-300 bg-white p-4">
              <label className="block text-sm font-medium text-black">
                {side === "P" ? "π Closing Attorney" : "Δ Closing Attorney"}
              </label>
              <select
                className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                value={roles.find((role) => role.role === "closing")?.memberId || ""}
                onChange={(e) =>
                  updateRole(makeKey(side, "closing", null), e.target.value)
                }
              >
                <option value="">--</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <button
            type="submit"
            disabled={saving}
            className="rounded-xl border border-black bg-white px-5 py-3 font-medium text-black hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? "Saving..." : "Save Official Roster"}
          </button>

          {message && (
            <p role="status" className="text-sm text-black">
              {message}
            </p>
          )}
        </form>

        <section className="rounded-2xl border border-neutral-300 bg-white p-6">
          <h2 className="text-xl font-semibold text-black">Witness Pools</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-neutral-300 bg-white p-4">
              <p className="font-semibold">π / State</p>
              <p className="mt-2 text-sm">{STATE_WITNESSES.join(", ")}</p>
            </div>
            <div className="rounded-xl border border-neutral-300 bg-white p-4">
              <p className="font-semibold">Δ / Defense</p>
              <p className="mt-2 text-sm">{DEFENSE_WITNESSES.join(", ")}</p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
