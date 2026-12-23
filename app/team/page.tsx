"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { authenticatedMutationFetch } from "@/lib/identity/authenticated-fetch";
import {
  loadHomepage,
  type HomepageTournament,
} from "@/lib/identity/homepage-client";

type TeamSummary = Readonly<{
  id: string;
  teamNumber: string;
  name: string | null;
}>;

type TeamMember = Readonly<{
  id: string;
  name: string;
  preferredRole: string | null;
}>;

type ParticipantPairing = Readonly<{
  id: string;
  roundNumber: number;
  room: string | null;
  ownSide: "P" | "D";
  prosecutionTeam: TeamSummary | null;
  defenseTeam: TeamSummary | null;
}>;

type RosterAssignment = Readonly<{
  memberId: string;
  role: string;
  witnessSlot: number | null;
}>;

type PageState =
  | Readonly<{ kind: "LOADING" | "ANONYMOUS" | "FORBIDDEN" | "UNAVAILABLE" }>
  | Readonly<{
      kind: "AUTHORIZED";
      tournaments: readonly HomepageTournament[];
      hasAdminAccess: boolean;
      hasJudgeAccess: boolean;
    }>;

function roleKey(role: string, witnessSlot: number | null) {
  return `${role}:${witnessSlot ?? "none"}`;
}

function teamDisplay(team: TeamSummary | null) {
  if (!team) return "TBD";
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

export default function TeamPortalPage() {
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [team, setTeam] = useState<TeamSummary | null>(null);
  const [members, setMembers] = useState<readonly TeamMember[]>([]);
  const [pairings, setPairings] = useState<readonly ParticipantPairing[]>([]);
  const [selectedPairingId, setSelectedPairingId] = useState("");
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);

  const [rostersByPairing, setRostersByPairing] = useState<
    Record<string, { assignments: Record<string, string>; etag: string | null; loaded: boolean }>
  >({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Readonly<{ kind: "SUCCESS" | "ERROR"; text: string }> | null>(null);

  const loadRosterForPairing = useCallback(
    async (pairing: ParticipantPairing, teamId: string) => {
      try {
        const query = new URLSearchParams({
          pairingId: pairing.id,
          teamId,
          side: pairing.ownSide,
        });
        const response = await fetch(`/api/rosters?${query.toString()}`, {
          cache: "no-store",
          credentials: "same-origin",
        });
        if (!response.ok) return;
        const rows = (await response.json()) as RosterAssignment[];
        const etag = response.headers.get("etag");
        const map: Record<string, string> = {};
        for (const row of rows) {
          map[roleKey(row.role, row.witnessSlot)] = row.memberId;
        }
        setRostersByPairing((current) => ({
          ...current,
          [pairing.id]: { assignments: map, etag, loaded: true },
        }));
      } catch {
        // Leave unloaded so user can retry on save/refresh.
      }
    },
    []
  );

  const loadWorkspace = useCallback(
    async (tournamentId: string) => {
      setLoadingWorkspace(true);
      setNotice(null);
      setTeam(null);
      setMembers([]);
      setPairings([]);
      setSelectedPairingId("");
      setRostersByPairing({});

      try {
        const [teamsRes, pairingsRes] = await Promise.all([
          fetch(`/api/teams?tournamentId=${encodeURIComponent(tournamentId)}`, {
            cache: "no-store",
            credentials: "same-origin",
          }),
          fetch(`/api/pairings?tournamentId=${encodeURIComponent(tournamentId)}`, {
            cache: "no-store",
            credentials: "same-origin",
          }),
        ]);
        if (teamsRes.status === 401 || pairingsRes.status === 401) {
          setPageState({ kind: "ANONYMOUS" });
          return;
        }
        if (teamsRes.status === 403 || pairingsRes.status === 403) {
          setPageState({ kind: "FORBIDDEN" });
          return;
        }
        if (!teamsRes.ok || !pairingsRes.ok) {
          setNotice({ kind: "ERROR", text: "Could not load your team workspace." });
          return;
        }

        const teamRows = (await teamsRes.json()) as TeamSummary[];
        const pairingRows = (await pairingsRes.json()) as ParticipantPairing[];
        const ownTeam = teamRows[0] ?? null;
        setTeam(ownTeam);
        setPairings(pairingRows);

        if (ownTeam) {
          const membersRes = await fetch(
            `/api/team-members?teamId=${encodeURIComponent(ownTeam.id)}`,
            { cache: "no-store", credentials: "same-origin" }
          );
          if (membersRes.ok) {
            setMembers((await membersRes.json()) as TeamMember[]);
          }
          if (pairingRows[0]) {
            setSelectedPairingId(pairingRows[0].id);
          }
          await Promise.all(
            pairingRows.map((pairing) => loadRosterForPairing(pairing, ownTeam.id))
          );
        }
      } catch {
        setNotice({ kind: "ERROR", text: "Could not load your team workspace." });
      } finally {
        setLoadingWorkspace(false);
      }
    },
    [loadRosterForPairing]
  );

  useEffect(() => {
    let active = true;
    void loadHomepage().then((result) => {
      if (!active) return;
      if (result.kind === "ANONYMOUS") {
        setPageState({ kind: "ANONYMOUS" });
        return;
      }
      if (result.kind !== "AUTHENTICATED") {
        setPageState({ kind: result.kind === "FORBIDDEN" ? "FORBIDDEN" : "UNAVAILABLE" });
        return;
      }
      const participantTournaments = result.tournaments.filter((t) =>
        t.roles.includes("PARTICIPANT")
      );
      if (participantTournaments.length === 0) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      const hasAdminAccess = result.tournaments.some((t) => t.roles.includes("ADMIN"));
      const hasJudgeAccess = result.tournaments.some((t) => t.roles.includes("JUDGE"));
      const requestedId = new URLSearchParams(window.location.search).get("tournamentId");
      const activeTournament =
        participantTournaments.find((t) => t.id === requestedId) ??
        participantTournaments[0];

      setPageState({
        kind: "AUTHORIZED",
        tournaments: participantTournaments,
        hasAdminAccess,
        hasJudgeAccess,
      });
      setSelectedTournamentId(activeTournament.id);
      void loadWorkspace(activeTournament.id);
    });
    return () => {
      active = false;
    };
  }, [loadWorkspace]);

  const selectedTournament = useMemo(() => {
    if (pageState.kind !== "AUTHORIZED") return null;
    return (
      pageState.tournaments.find((t) => t.id === selectedTournamentId) ??
      pageState.tournaments[0] ??
      null
    );
  }, [pageState, selectedTournamentId]);

  const selectedPairing = useMemo(
    () => pairings.find((p) => p.id === selectedPairingId) ?? pairings[0] ?? null,
    [pairings, selectedPairingId]
  );

  const witnessSlots = selectedTournament?.format === "6v6" ? [1, 2, 3] : [1, 2];
  const currentRoster = selectedPairing
    ? rostersByPairing[selectedPairing.id] ?? { assignments: {}, etag: null, loaded: false }
    : null;

  function setRoleValue(role: string, witnessSlot: number | null, memberId: string) {
    if (!selectedPairing) return;
    setNotice(null);
    setRostersByPairing((current) => {
      const existing = current[selectedPairing.id] ?? {
        assignments: {},
        etag: null,
        loaded: true,
      };
      return {
        ...current,
        [selectedPairing.id]: {
          ...existing,
          assignments: {
            ...existing.assignments,
            [roleKey(role, witnessSlot)]: memberId,
          },
        },
      };
    });
  }

  async function handleSaveRoster() {
    if (!selectedPairing || !team || !currentRoster || saving) return;
    setSaving(true);
    setNotice(null);

    const assignmentsPayload: Array<{
      memberId: string;
      side: "P" | "D";
      role: string;
      witnessSlot: number | null;
    }> = [];

    for (const role of ["opening", "closing"] as const) {
      const memberId = currentRoster.assignments[roleKey(role, null)] ?? "";
      if (memberId) {
        assignmentsPayload.push({
          memberId,
          side: selectedPairing.ownSide,
          role,
          witnessSlot: null,
        });
      }
    }
    for (const slot of witnessSlots) {
      for (const role of ["witness", "direct_attorney", "cross_attorney"] as const) {
        const memberId = currentRoster.assignments[roleKey(role, slot)] ?? "";
        if (memberId) {
          assignmentsPayload.push({
            memberId,
            side: selectedPairing.ownSide,
            role,
            witnessSlot: slot,
          });
        }
      }
    }

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (currentRoster.etag) {
        headers["If-Match"] = currentRoster.etag;
      }
      const response = await authenticatedMutationFetch("/api/rosters", {
        method: "POST",
        headers,
        body: JSON.stringify({
          pairingId: selectedPairing.id,
          teamId: team.id,
          side: selectedPairing.ownSide,
          assignments: assignmentsPayload,
        }),
      });
      if (response.status === 401) {
        setPageState({ kind: "ANONYMOUS" });
        return;
      }
      if (response.status === 409) {
        await loadRosterForPairing(selectedPairing, team.id);
        setNotice({
          kind: "ERROR",
          text: "This Round Roster was updated by someone else. Reloaded the latest saved version — please review and save again.",
        });
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setNotice({
          kind: "ERROR",
          text: body?.error || "Could not save Round Roster.",
        });
        return;
      }
      const savedRows = (await response.json()) as RosterAssignment[];
      const nextEtag = response.headers.get("etag");
      const nextMap: Record<string, string> = {};
      for (const row of savedRows) {
        nextMap[roleKey(row.role, row.witnessSlot)] = row.memberId;
      }
      setRostersByPairing((current) => ({
        ...current,
        [selectedPairing.id]: { assignments: nextMap, etag: nextEtag, loaded: true },
      }));
      setNotice({
        kind: "SUCCESS",
        text: `Saved Round ${selectedPairing.roundNumber} Roster. Judges in ${selectedPairing.room || "this courtroom"} will see these names automatically.`,
      });
    } catch {
      setNotice({ kind: "ERROR", text: "Could not save Round Roster." });
    } finally {
      setSaving(false);
    }
  }

  const navigation =
    pageState.kind === "AUTHORIZED"
      ? [
          { href: "/", label: "All tournaments" },
          ...(pageState.hasAdminAccess
            ? [{ href: "/admin", label: "Admin dashboard" }]
            : []),
          ...(pageState.hasJudgeAccess
            ? [{ href: "/judge", label: "Judge Portal" }]
            : []),
          { action: "SIGN_OUT" as const, label: "Sign out" },
        ]
      : [{ href: "/", label: "All tournaments" }];

  return (
    <TournamentOperationsShell navigation={navigation}>
      {pageState.kind === "LOADING" ? (
        <section className="flex min-h-[60vh] items-center justify-center" role="status">
          <p className="text-sm font-medium">Loading Team Portal...</p>
        </section>
      ) : pageState.kind !== "AUTHORIZED" ? (
        <section className="flex min-h-[60vh] items-center py-16">
          <div className="max-w-xl border-l-4 border-black pl-6">
            <h1 className="text-3xl font-semibold">
              {pageState.kind === "ANONYMOUS"
                ? "Sign in to continue"
                : pageState.kind === "UNAVAILABLE"
                  ? "Team Portal unavailable"
                  : "Team access required"}
            </h1>
            <p className="mt-4 leading-7 text-neutral-700">
              {pageState.kind === "ANONYMOUS"
                ? "Sign in with the captain or student email added by your tournament administrator."
                : pageState.kind === "UNAVAILABLE"
                  ? "TrialTab could not verify your session right now."
                  : "Your account does not currently have Team Portal access for any tournament."}
            </p>
            <Link
              href={pageState.kind === "ANONYMOUS" ? "/login" : "/"}
              className="mt-6 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current"
            >
              {pageState.kind === "ANONYMOUS" ? "Sign in" : "All tournaments"}
            </Link>
          </div>
        </section>
      ) : (
        <div className="py-8 sm:py-10">
          <header className="flex flex-col gap-5 border-b border-neutral-300 pb-6 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-sm font-medium text-neutral-600">
                Team Portal · {selectedTournament?.name}
              </p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">
                {team ? teamDisplay(team) : "Your Team"}
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-neutral-600">
                Assign your speakers and witnesses before each round. Saved names appear automatically on your Judges&rsquo; Ballots.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-4">
              {pageState.tournaments.length > 1 ? (
                <label className="text-xs font-medium text-neutral-600">
                  Tournament
                  <select
                    value={selectedTournamentId}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      setSelectedTournamentId(nextId);
                      void loadWorkspace(nextId);
                    }}
                    className="mt-1 block min-h-10 rounded-md border border-neutral-400 bg-white px-3 py-1.5 text-sm text-black"
                  >
                    {pageState.tournaments.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {selectedTournament ? (
                <p className="text-sm text-neutral-600">
                  Format:{" "}
                  <strong className="text-black">{selectedTournament.format}</strong>{" "}
                  · {selectedTournament.rounds} Rounds
                </p>
              ) : null}
            </div>
          </header>

          {loadingWorkspace ? (
            <p role="status" className="py-14 text-center text-sm font-medium">
              Loading pairings and roster...
            </p>
          ) : pairings.length === 0 ? (
            <section className="py-14">
              <h2 className="text-xl font-semibold">No pairings released yet</h2>
              <p className="mt-2 text-sm text-neutral-600">
                Once the tournament publishes Pairings for your Team, you can assign your Round Roster here.
              </p>
            </section>
          ) : (
            <>
              <div className="mt-6 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {pairings.map((pairing) => {
                  const isActive = selectedPairing?.id === pairing.id;
                  const isP = pairing.ownSide === "P";
                  const opp = isP ? pairing.defenseTeam : pairing.prosecutionTeam;
                  const savedCount = Object.values(
                    rostersByPairing[pairing.id]?.assignments ?? {}
                  ).filter(Boolean).length;
                  return (
                    <button
                      key={pairing.id}
                      type="button"
                      onClick={() => {
                        setSelectedPairingId(pairing.id);
                        setNotice(null);
                      }}
                      className={`rounded-md border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
                        isActive
                          ? "border-2 border-black bg-neutral-50"
                          : "border-neutral-300 bg-white hover:border-black"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-bold">
                        <span>Round {pairing.roundNumber}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-bold text-white ${
                            isP ? "bg-black" : "bg-[#0727bd]"
                          }`}
                        >
                          {pairing.ownSide}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-neutral-600">
                        {pairing.room || "Room TBD"} · vs{" "}
                        {opp ? `Team ${opp.teamNumber}` : "TBD"}
                      </p>
                      <p
                        className={`mt-1.5 text-[11px] font-semibold ${
                          savedCount > 0 ? "text-emerald-800" : "text-neutral-500"
                        }`}
                      >
                        {savedCount > 0 ? `${savedCount} roles saved ✓` : "Not submitted"}
                      </p>
                    </button>
                  );
                })}
              </div>

              {selectedPairing && currentRoster ? (
                <div className="mt-7 grid items-start gap-9 lg:grid-cols-[minmax(0,1fr)_16rem]">
                  <section
                    className={`border-t-4 pt-4 ${
                      selectedPairing.ownSide === "P"
                        ? "border-black"
                        : "border-[#0727bd]"
                    }`}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h2 className="text-xl font-semibold">
                        <span
                          className={
                            selectedPairing.ownSide === "P"
                              ? "text-black"
                              : "text-[#0727bd]"
                          }
                        >
                          Round {selectedPairing.roundNumber} —{" "}
                          {selectedPairing.ownSide === "P"
                            ? "Plaintiff / Prosecution"
                            : "Defense"}
                        </span>
                      </h2>
                      <p className="text-sm text-neutral-600">
                        {selectedPairing.room || "Room TBD"} · vs{" "}
                        {teamDisplay(
                          selectedPairing.ownSide === "P"
                            ? selectedPairing.defenseTeam
                            : selectedPairing.prosecutionTeam
                        )}
                      </p>
                    </div>

                    <h3 className="mt-6 border-b border-neutral-200 pb-1.5 text-sm font-bold">
                      Speeches
                    </h3>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      {(
                        [
                          { role: "opening", label: "Opening Statement" },
                          { role: "closing", label: "Closing Argument" },
                        ] as const
                      ).map(({ role, label }) => (
                        <label
                          key={role}
                          className="block text-xs font-semibold text-neutral-700"
                        >
                          {label}
                          <select
                            disabled={saving}
                            value={currentRoster.assignments[roleKey(role, null)] ?? ""}
                            onChange={(event) =>
                              setRoleValue(role, null, event.target.value)
                            }
                            className="mt-1.5 min-h-10 w-full rounded-md border border-neutral-400 bg-white px-2.5 text-sm font-normal text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                          >
                            <option value="">— Select member —</option>
                            {members.map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>

                    <h3 className="mt-6 border-b border-neutral-200 pb-1.5 text-sm font-bold">
                      {selectedPairing.ownSide === "P"
                        ? "Plaintiff / Prosecution Case-in-Chief"
                        : "Defense Case-in-Chief"}
                    </h3>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      {witnessSlots.flatMap((slot) => [
                        <label
                          key={`w-${slot}`}
                          className="block text-xs font-semibold text-neutral-700"
                        >
                          Witness #{slot} (Performer)
                          <select
                            disabled={saving}
                            value={currentRoster.assignments[roleKey("witness", slot)] ?? ""}
                            onChange={(event) =>
                              setRoleValue("witness", slot, event.target.value)
                            }
                            className="mt-1.5 min-h-10 w-full rounded-md border border-neutral-400 bg-white px-2.5 text-sm font-normal text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                          >
                            <option value="">— Select member —</option>
                            {members.map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </select>
                        </label>,
                        <label
                          key={`d-${slot}`}
                          className="block text-xs font-semibold text-neutral-700"
                        >
                          Directing Attorney #{slot}
                          <select
                            disabled={saving}
                            value={
                              currentRoster.assignments[
                                roleKey("direct_attorney", slot)
                              ] ?? ""
                            }
                            onChange={(event) =>
                              setRoleValue(
                                "direct_attorney",
                                slot,
                                event.target.value
                              )
                            }
                            className="mt-1.5 min-h-10 w-full rounded-md border border-neutral-400 bg-white px-2.5 text-sm font-normal text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                          >
                            <option value="">— Select member —</option>
                            {members.map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </select>
                        </label>,
                      ])}
                    </div>

                    <h3 className="mt-6 border-b border-neutral-200 pb-1.5 text-sm font-bold">
                      Cross-Examination (of{" "}
                      {selectedPairing.ownSide === "P"
                        ? "Defense"
                        : "Plaintiff / Prosecution"}{" "}
                      Witnesses)
                    </h3>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      {witnessSlots.map((slot) => (
                        <label
                          key={`c-${slot}`}
                          className="block text-xs font-semibold text-neutral-700"
                        >
                          Crossing Attorney #{slot}
                          <select
                            disabled={saving}
                            value={
                              currentRoster.assignments[
                                roleKey("cross_attorney", slot)
                              ] ?? ""
                            }
                            onChange={(event) =>
                              setRoleValue(
                                "cross_attorney",
                                slot,
                                event.target.value
                              )
                            }
                            className="mt-1.5 min-h-10 w-full rounded-md border border-neutral-400 bg-white px-2.5 text-sm font-normal text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                          >
                            <option value="">— Select member —</option>
                            {members.map((member) => (
                              <option key={member.id} value={member.id}>
                                {member.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-black pt-4">
                      <div aria-live="polite" className="text-xs font-semibold">
                        {notice ? (
                          <span
                            className={
                              notice.kind === "SUCCESS"
                                ? "text-emerald-800"
                                : "text-red-700"
                            }
                          >
                            {notice.text}
                          </span>
                        ) : (
                          <span className="font-normal text-neutral-600">
                            Changes apply immediately to this round&rsquo;s Judges.
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={saving || members.length === 0}
                        onClick={() => void handleSaveRoster()}
                        className="min-h-11 rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 disabled:opacity-50"
                      >
                        {saving
                          ? "Saving..."
                          : `Save Round ${selectedPairing.roundNumber} Roster`}
                      </button>
                    </div>
                  </section>

                  <aside className="border-t border-black pt-3">
                    <h3 className="text-sm font-bold">
                      {team ? `Team ${team.teamNumber}` : "Team"} Roster (
                      {members.length})
                    </h3>
                    <p className="mt-1 text-xs leading-5 text-neutral-600">
                      Need to add or edit a team member name? Contact the Tab Room administrator.
                    </p>
                    <ul className="mt-3 divide-y divide-neutral-200 border-t border-neutral-200 text-sm">
                      {members.length === 0 ? (
                        <li className="py-2 text-xs text-neutral-500">
                          No team members listed yet.
                        </li>
                      ) : (
                        members.map((member) => (
                          <li
                            key={member.id}
                            className="flex items-baseline justify-between gap-2 py-2"
                          >
                            <span>{member.name}</span>
                            {member.preferredRole ? (
                              <span className="shrink-0 text-[11px] text-neutral-500">
                                {member.preferredRole}
                              </span>
                            ) : null}
                          </li>
                        ))
                      )}
                    </ul>
                  </aside>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}
    </TournamentOperationsShell>
  );
}
