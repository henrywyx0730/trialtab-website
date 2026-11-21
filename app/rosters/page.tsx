"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import OfficialOperationsHeader from "@/components/official-operations-header";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import {
  loadAdminPairings,
  type AdminPairing,
} from "@/lib/authorization/admin-pairings-client";
import {
  officialRosterSaveMessage,
  saveOfficialRoster,
} from "@/lib/authorization/admin-roster-client";
import { caseSideLabel } from "@/lib/case-sides";

const TOURNAMENT_UNAVAILABLE =
  "This tournament is unavailable or your ADMIN access has changed.";

// Tournament context follows the shared ADMIN selection rules: an explicit
// ?tournamentId, then the remembered active tournament, then the first ADMIN
// tournament. An explicit ID that is missing or not ADMIN never falls back.
type AccessState =
  | Readonly<{ kind: "LOADING" | "ANONYMOUS" | "FORBIDDEN" | "EMPTY" | "UNAVAILABLE" }>
  | Readonly<{ kind: "TOURNAMENT_UNAVAILABLE" }>
  | Readonly<{ kind: "AUTHORIZED"; tournaments: readonly AdminTournament[] }>;

// Pairings are kept with the tournament they were loaded for, so another
// tournament's pairings can never be shown or saved under the selected one.
type LoadedPairings = Readonly<{
  tournamentId: string;
  status: "LOADING" | "READY" | "UNAVAILABLE";
  pairings: readonly AdminPairing[];
}>;

const NO_PAIRINGS: readonly AdminPairing[] = [];

function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function rosterKey(pairingId: string, teamId: string, side: "P" | "D") {
  return `${pairingId}|${teamId}|${side}`;
}

function AccessNotice({ state }: Readonly<{ state: AccessState }>) {
  if (state.kind === "AUTHORIZED") return null;
  const content =
    state.kind === "LOADING"
      ? { title: "Loading Official Roster...", body: "" }
      : state.kind === "ANONYMOUS"
        ? { title: "Sign in to continue", body: "Official Roster requires a current TrialTab Session." }
        : state.kind === "TOURNAMENT_UNAVAILABLE"
          ? { title: "Tournament unavailable", body: TOURNAMENT_UNAVAILABLE }
          : state.kind === "UNAVAILABLE"
            ? { title: "Official Roster unavailable", body: "TrialTab could not verify the current Session and tournament access. No cached authority was used." }
            : state.kind === "EMPTY"
              ? { title: "No tournaments", body: "No tournament is available for this account." }
              : { title: "Admin access required", body: "Your account does not currently have ADMIN membership in an available tournament." };
  return (
    <section role="status" className="rounded-2xl border border-neutral-300 bg-white p-6">
      <h2 className="text-xl font-semibold text-black">{content.title}</h2>
      {content.body ? <p className="mt-2 text-black">{content.body}</p> : null}
      {state.kind === "ANONYMOUS" ? (
        <Link href="/login" className="mt-4 inline-flex text-sm font-semibold underline">
          Sign in
        </Link>
      ) : null}
    </section>
  );
}

type TeamMember = {
  id: string;
  teamId: string;
  name: string;
  preferredRole: string | null;
  sidePreference: string | null;
  characterName: string | null;
  notes: string | null;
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

function buildRosterRoles(
  side: "P" | "D",
  witnessCount: number
): RosterRole[] {
  return [
    {
      key: makeKey(side, "opening", null),
      side,
      role: "opening",
      witnessSlot: null,
      label: side === "P" ? "π Opening Attorney" : "Δ Opening Attorney",
      memberId: "",
    },
    ...Array.from({ length: witnessCount }, (_, index) => index + 1).flatMap(
      (slot) => [
        {
          key: makeKey(side, "witness", slot),
          side,
          role: "witness",
          witnessSlot: slot,
          label: `Witness ${slot} Performer`,
          memberId: "",
        },
        {
          key: makeKey(side, "direct_attorney", slot),
          side,
          role: "direct_attorney",
          witnessSlot: slot,
          label: `Witness ${slot} Directing Attorney`,
          memberId: "",
        },
        {
          key: makeKey(side, "cross_attorney", slot),
          side,
          role: "cross_attorney",
          witnessSlot: slot,
          label: `Opposing Witness ${slot} Crossing Attorney`,
          memberId: "",
        },
      ] satisfies RosterRole[]
    ),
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
  const { backHref } = useOperationsNavigation();
  const [access, setAccess] = useState<AccessState>({ kind: "LOADING" });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [loadedPairings, setLoadedPairings] = useState<LoadedPairings>({
    tournamentId: "",
    status: "LOADING",
    pairings: [],
  });
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [side, setSide] = useState<"P" | "D">("P");
  // Members are kept with the team they were loaded for, so switching to a
  // pairing of the same team keeps them and another team's never show.
  const [loadedMembers, setLoadedMembers] = useState<{
    teamId: string;
    members: TeamMember[];
  }>({ teamId: "", members: [] });
  const [roles, setRoles] = useState<RosterRole[]>(buildRosterRoles("P", 2));
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  // Key of the pairing/team/side whose saved roster is in the form; Save stays
  // disabled until it matches the current selection.
  const [loadedRosterKey, setLoadedRosterKey] = useState("");
  const [loadedRosterVersion, setLoadedRosterVersion] = useState("");

  const tournaments = access.kind === "AUTHORIZED" ? access.tournaments : [];
  const pairingsStatus =
    loadedPairings.tournamentId === selectedTournamentId
      ? loadedPairings.status
      : "LOADING";
  const pairings =
    pairingsStatus === "READY" ? loadedPairings.pairings : NO_PAIRINGS;

  const selectedPairing = useMemo(
    () => pairings.find((pairing) => pairing.id === selectedPairingId),
    [pairings, selectedPairingId]
  );

  const selectedTournament = tournaments.find(
    (tournament) => tournament.id === selectedTournamentId
  );
  const witnessCount = selectedTournament?.format === "6v6" ? 3 : 2;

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

  const currentRosterKey =
    selectedPairing && selectedTeam
      ? rosterKey(selectedPairing.id, selectedTeam.id, side)
      : "";
  const rosterReady =
    currentRosterKey !== "" &&
    loadedRosterKey === currentRosterKey &&
    loadedRosterVersion !== "";

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      if (result.kind !== "AUTHORIZED") {
        setAccess(result);
        return;
      }
      const selected = selectAuthorizedAdminTournament(
        result.tournaments,
        new URLSearchParams(window.location.search).get("tournamentId"),
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setAccess({ kind: "TOURNAMENT_UNAVAILABLE" });
        return;
      }
      rememberTournament(selected);
      setSelectedTournamentId(selected.id);
      setAccess(result);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedTournamentId) return;

    let current = true;
    const tournamentId = selectedTournamentId;

    void loadAdminPairings(tournamentId).then((result) => {
      // Ignore a response for a tournament that is no longer selected.
      if (!current) return;
      if (result.kind !== "SUCCESS") {
        setLoadedPairings({ tournamentId, status: "UNAVAILABLE", pairings: [] });
        setSelectedPairingId("");
        return;
      }
      setLoadedPairings({ tournamentId, status: "READY", pairings: result.pairings });
      setSelectedPairingId(result.pairings[0]?.id ?? "");
    });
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
      const data: unknown = res.ok ? await res.json().catch(() => null) : null;
      if (current) {
        setLoadedMembers({
          teamId,
          members: Array.isArray(data) ? (data as TeamMember[]) : [],
        });
      }
    }

    loadMembers();
    return () => {
      current = false;
    };
  }, [selectedTeam?.id]);

  useEffect(() => {
    if (!selectedPairingId || !selectedTeam?.id) return;

    let current = true;
    const key = rosterKey(selectedPairingId, selectedTeam.id, side);

    async function loadSavedRoster() {
      const res = await fetch(
        `/api/rosters?pairingId=${selectedPairingId}&teamId=${selectedTeam?.id}&side=${side}`
      );
      const body: unknown = res.ok ? await res.json().catch(() => null) : null;
      // A late response for a previously selected pairing or side must not
      // replace the form, or saving would write it onto the selected pairing.
      if (!current) return;
      if (!Array.isArray(body)) {
        setLoadedRosterKey("");
        setMessage("The saved roster could not be loaded. Reload the page before saving.");
        return;
      }
      const data = body as SavedAssignment[];

      const version = res.headers.get("etag");
      if (!version) {
        setLoadedRosterKey("");
        setLoadedRosterVersion("");
        setMessage("The saved roster version could not be verified. Reload the page before saving.");
        return;
      }

      const nextRoles = buildRosterRoles(side, witnessCount).map((role) => {
        const saved = data.find(
          (assignment) =>
            assignment.role === role.role &&
            assignment.witnessSlot === role.witnessSlot
        );

        return saved ? { ...role, memberId: saved.memberId } : role;
      });

      setRoles(nextRoles);
      setLoadedRosterKey(key);
      setLoadedRosterVersion(version);
    }

    loadSavedRoster();
    return () => {
      current = false;
    };
  }, [selectedPairingId, selectedTeam?.id, side, witnessCount]);

  function updateRole(key: string, memberId: string) {
    setRoles((current) =>
      current.map((role) =>
        role.key === key ? { ...role, memberId } : role
      )
    );
  }

  // Re-selecting the current tournament or pairing must not clear the form:
  // nothing would reload it, and saving a cleared form deletes assignments.
  function selectTournament(id: string) {
    if (id === selectedTournamentId) return;
    const tournament = tournaments.find((item) => item.id === id);
    if (!tournament) return;
    rememberTournament(tournament);
    setSelectedTournamentId(tournament.id);
    setLoadedPairings({ tournamentId: tournament.id, status: "LOADING", pairings: [] });
    setSelectedPairingId("");
    setRoles(buildRosterRoles(side, tournament.format === "6v6" ? 3 : 2));
    setLoadedRosterKey("");
    setLoadedRosterVersion("");
    setMessage("");
  }

  function selectPairing(id: string) {
    if (id === selectedPairingId) return;
    setSelectedPairingId(id);
    setRoles(buildRosterRoles(side, witnessCount));
    setLoadedRosterKey("");
    setLoadedRosterVersion("");
    setMessage("");
  }

  function changeSide(nextSide: "P" | "D") {
    setSide(nextSide);
    setRoles(buildRosterRoles(nextSide, witnessCount));
    setLoadedRosterKey("");
    setLoadedRosterVersion("");
    setMessage("");
  }

  async function saveRoster(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");

    if (!selectedPairing || !selectedTeam) {
      setMessage("Missing pairing or team.");
      return;
    }

    if (!rosterReady || loadedPairings.tournamentId !== selectedTournamentId) {
      setMessage("Wait for the selected pairing's roster to load, then save.");
      return;
    }

    setSaving(true);
    try {
      const result = await saveOfficialRoster({
        pairingId: selectedPairing.id,
        teamId: selectedTeam.id,
        side,
        expectedRosterVersion: loadedRosterVersion,
        assignments: roles.map((role) => ({
          memberId: role.memberId,
          side: role.side,
          role: role.role,
          witnessSlot: role.witnessSlot,
        })),
      });
      if (result.kind === "SUCCESS") {
        setLoadedRosterVersion(result.version);
      } else if (result.kind === "CONFLICT") {
        setLoadedRosterKey("");
        setLoadedRosterVersion("");
      }
      setMessage(officialRosterSaveMessage(result));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
    <OfficialOperationsHeader />
    <main className="min-h-screen bg-white p-10 text-black">
      <div className="mx-auto max-w-6xl space-y-8">
        <div>
          <Link href={backHref} className="text-sm text-black hover:underline">
            ← Back
          </Link>
          <h1 className="mt-6 text-3xl font-semibold text-black">
            Official Roster
          </h1>
          <p className="mt-2 text-black">
            Assign the actual participants performing each role for this pairing and round.
          </p>
        </div>

        {access.kind !== "AUTHORIZED" ? (
          <AccessNotice state={access} />
        ) : (
          <>
        <section className="grid gap-5 rounded-2xl border border-neutral-300 bg-white p-6 md:grid-cols-3">
          <div>
            <label className="block text-sm font-medium text-black">
              Tournament
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedTournamentId}
              onChange={(e) => selectTournament(e.target.value)}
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
              Pairing / Round
            </label>
            <select
              className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
              value={selectedPairingId}
              onChange={(e) => selectPairing(e.target.value)}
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
            {pairingsStatus === "LOADING" ? (
              <p className="mt-2 text-sm text-black">Loading pairings...</p>
            ) : pairingsStatus === "UNAVAILABLE" ? (
              <p className="mt-2 text-sm text-black">
                Pairings could not be loaded for this tournament. Reload the page, then try again.
              </p>
            ) : pairings.length === 0 ? (
              <p className="mt-2 text-sm text-black">No pairings in this tournament yet.</p>
            ) : null}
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
              {caseSideLabel(side).full}
              {selectedTeam ? ` · Team ${selectedTeam.teamNumber}` : ""}
            </h2>
            <p className="mt-1 text-sm text-black">
              Assign opening, closing, witness performers, directing attorneys, and crossing attorneys. Leave a role Unassigned when the roster is not yet complete.
            </p>
          </div>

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
                <option value="">Unassigned</option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </div>

            {Array.from({ length: witnessCount }, (_, index) => index + 1).map((slot) => {
              const witnessRole = roles.find(
                (role) => role.role === "witness" && role.witnessSlot === slot
              );
              const directAttorneyRole = roles.find(
                (role) =>
                  role.role === "direct_attorney" && role.witnessSlot === slot
              );
              const crossAttorneyRole = roles.find(
                (role) =>
                  role.role === "cross_attorney" && role.witnessSlot === slot
              );

              return (
                <div
                  key={slot}
                  className="rounded-xl border border-neutral-300 bg-white p-4"
                >
                  <div className="mb-4 border-b border-neutral-300 pb-3">
                    <p className="font-semibold text-black">
                      Witness slot {slot}
                    </p>
                    <p className="mt-1 text-sm text-black">
                      Assign this side&apos;s witness performer and directing attorney, plus the attorney crossing the opposing side&apos;s witness in this slot.
                    </p>
                  </div>

                  <div className="grid gap-4 md:grid-cols-3">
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
                        <option value="">Unassigned</option>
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
                        <option value="">Unassigned</option>
                        {members.map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-black">
                        Crossing Attorney
                      </label>
                      <select
                        className="mt-2 w-full rounded-xl border border-neutral-400 bg-white px-4 py-3 text-black"
                        value={crossAttorneyRole?.memberId || ""}
                        onChange={(e) =>
                          updateRole(
                            makeKey(side, "cross_attorney", slot),
                            e.target.value
                          )
                        }
                      >
                        <option value="">Unassigned</option>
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
                <option value="">Unassigned</option>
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
            disabled={saving || !rosterReady}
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

          </>
        )}
      </div>
    </main>
    </>
  );
}
