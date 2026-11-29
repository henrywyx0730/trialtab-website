"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";

import {
  loadJudgePreferences,
  saveJudgePreferences,
  type JudgePreferencesData,
  type JudgePreferencesResult,
} from "@/lib/authorization/judge-preferences-client";
import {
  describeJudgeAvailability,
  JUDGE_AVAILABILITY_POSITIONS,
  type JudgeAvailabilityPosition,
} from "@/lib/judges/judge-availability";
import {
  describeJudgeConflictSummary,
  JUDGE_CONFLICT_NOTE_MAX_LENGTH,
} from "@/lib/judges/judge-conflicts";

type LoadState =
  | Readonly<{ kind: "LOADING" }>
  | Readonly<{ kind: "READY"; data: JudgePreferencesData }>
  | Readonly<{ kind: "ERROR"; message: string }>;

type Notice = Readonly<{ kind: "SUCCESS" | "ERROR"; text: string }>;

function teamDisplay(team: Readonly<{ teamNumber: string; name: string | null }>) {
  return team.name ? `Team ${team.teamNumber} — ${team.name}` : `Team ${team.teamNumber}`;
}

function positionLabel(position: JudgeAvailabilityPosition) {
  return position === "PRESIDING" ? "Presiding Judge" : "Scoring Judge";
}

function failureMessage(result: Exclude<JudgePreferencesResult, { kind: "SUCCESS" }>) {
  if (result.kind === "INVALID") {
    if (result.detail) return result.detail;
    if (result.error === "CONCURRENT_MODIFICATION") {
      return "Your tournament assignments or preferences changed while saving. Reload and try again.";
    }
    return "Check your selected rounds, positions, and conflicts, then try again.";
  }
  if (result.kind === "FORBIDDEN") {
    return "Judge preferences are not available for this tournament.";
  }
  return "TrialTab could not save your availability and conflicts. Try again.";
}

export default function JudgeAvailabilityConflicts({
  tournamentId,
  onSessionLost,
}: Readonly<{
  tournamentId: string;
  onSessionLost?: () => void;
}>) {
  const headingId = useId();
  const onSessionLostRef = useRef(onSessionLost);
  useEffect(() => {
    onSessionLostRef.current = onSessionLost;
  }, [onSessionLost]);
  const [loadState, setLoadState] = useState<LoadState>({ kind: "LOADING" });
  const [expanded, setExpanded] = useState(false);
  const [allAvailable, setAllAvailable] = useState(true);
  const [selectedRounds, setSelectedRounds] = useState<number[]>([]);
  const [championship, setChampionship] = useState(true);
  const [selectedPositions, setSelectedPositions] = useState<
    JudgeAvailabilityPosition[]
  >([...JUDGE_AVAILABILITY_POSITIONS]);
  const [noConflicts, setNoConflicts] = useState(false);
  const [selectedConflictTeamIds, setSelectedConflictTeamIds] = useState<
    string[]
  >([]);
  const [conflictNotes, setConflictNotes] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  function hydrateForm(data: JudgePreferencesData, autoOpenIfUnsubmitted: boolean) {
    const allRounds = Array.from(
      { length: data.tournament.rounds },
      (_, index) => index + 1
    );
    if (data.availability.kind === "RESTRICTED") {
      setAllAvailable(false);
      setSelectedRounds([...data.availability.rounds]);
      setSelectedPositions([...data.availability.positions]);
      setChampionship(data.availability.championship);
    } else {
      setAllAvailable(true);
      setSelectedRounds(allRounds);
      setSelectedPositions([...JUDGE_AVAILABILITY_POSITIONS]);
      setChampionship(true);
    }

    const declaredNone = data.conflictDeclaration.status === "NO_CONFLICTS";
    setNoConflicts(declaredNone);
    setSelectedConflictTeamIds(data.conflicts.map((item) => item.teamId));
    setConflictNotes(
      Object.fromEntries(
        data.conflicts.map((item) => [item.teamId, item.note ?? ""])
      )
    );
    if (autoOpenIfUnsubmitted) {
      setExpanded(data.conflictDeclaration.status === "NOT_SUBMITTED");
    }
  }

  useEffect(() => {
    let active = true;
    void loadJudgePreferences(tournamentId).then((result) => {
      if (!active) return;
      if (result.kind === "ANONYMOUS") {
        onSessionLostRef.current?.();
        return;
      }
      if (result.kind !== "SUCCESS") {
        setLoadState({ kind: "ERROR", message: failureMessage(result) });
        return;
      }
      setLoadState({ kind: "READY", data: result.data });
      hydrateForm(result.data, true);
    });
    return () => {
      active = false;
    };
  }, [tournamentId]);

  const data = loadState.kind === "READY" ? loadState.data : null;

  const assignedRoundSet = useMemo(
    () => new Set(data?.assignedConstraints.rounds ?? []),
    [data]
  );
  const assignedPositionSet = useMemo(
    () => new Set(data?.assignedConstraints.positions ?? []),
    [data]
  );
  const assignedTeamSet = useMemo(
    () => new Set(data?.assignedConstraints.teamIds ?? []),
    [data]
  );

  const summary = useMemo(() => {
    if (!data) return null;
    const teamNumberById = new Map(
      data.teams.map((team) => [team.id, team.teamNumber])
    );
    const conflictSummary = describeJudgeConflictSummary(
      data.conflictDeclaration,
      data.conflicts.map((item) => ({
        teamNumber: teamNumberById.get(item.teamId) ?? item.teamId,
      }))
    );
    return {
      submitted: data.conflictDeclaration.status !== "NOT_SUBMITTED",
      availability: describeJudgeAvailability(data.availability),
      conflicts: conflictSummary,
    };
  }, [data]);

  function toggleRound(round: number) {
    if (assignedRoundSet.has(round)) return;
    setSelectedRounds((current) =>
      current.includes(round)
        ? current.filter((item) => item !== round)
        : [...current, round].sort((a, b) => a - b)
    );
    setNotice(null);
  }

  function togglePosition(position: JudgeAvailabilityPosition) {
    if (assignedPositionSet.has(position)) return;
    setSelectedPositions((current) =>
      current.includes(position)
        ? current.filter((item) => item !== position)
        : JUDGE_AVAILABILITY_POSITIONS.filter(
            (candidate) => candidate === position || current.includes(candidate)
          )
    );
    setNotice(null);
  }

  function toggleConflictTeam(teamId: string) {
    if (assignedTeamSet.has(teamId)) return;
    setNoConflicts(false);
    setSelectedConflictTeamIds((current) =>
      current.includes(teamId)
        ? current.filter((item) => item !== teamId)
        : [...current, teamId]
    );
    setNotice(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || saving) return;
    setNotice(null);

    if (!allAvailable) {
      if (selectedRounds.length === 0) {
        setNotice({
          kind: "ERROR",
          text: "Select at least one preliminary round.",
        });
        return;
      }
      if (selectedPositions.length === 0) {
        setNotice({
          kind: "ERROR",
          text: "Select at least one judging position.",
        });
        return;
      }
    }
    if (!noConflicts && selectedConflictTeamIds.length === 0) {
      setNotice({
        kind: "ERROR",
        text: 'Select at least one conflicted team, or check "No conflicts".',
      });
      return;
    }

    setSaving(true);
    const result = await saveJudgePreferences({
      tournamentId: data.tournament.id,
      availability: {
        allAvailable,
        rounds: selectedRounds,
        positions: selectedPositions,
        championship,
      },
      noConflicts,
      conflicts: noConflicts
        ? []
        : selectedConflictTeamIds.map((teamId) => ({
            teamId,
            note: conflictNotes[teamId]?.trim() || null,
          })),
    });
    setSaving(false);

    if (result.kind === "ANONYMOUS") {
      onSessionLost?.();
      return;
    }
    if (result.kind !== "SUCCESS") {
      setNotice({ kind: "ERROR", text: failureMessage(result) });
      return;
    }
    setLoadState({ kind: "READY", data: result.data });
    hydrateForm(result.data, false);
    setNotice({
      kind: "SUCCESS",
      text: "Availability and conflicts saved.",
    });
  }

  const allRounds = data
    ? Array.from({ length: data.tournament.rounds }, (_, index) => index + 1)
    : [];

  return (
    <section
      className="mt-6 rounded-lg border border-neutral-300 bg-white"
      aria-labelledby={headingId}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="text-base font-semibold">
              Availability &amp; Conflicts
            </h2>
            {summary ? (
              <span
                className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${
                  summary.submitted
                    ? "border-[#0727bd] bg-blue-50 text-[#0727bd]"
                    : "border-amber-700 bg-amber-50 text-amber-900"
                }`}
              >
                {summary.submitted ? "Submitted" : "Action needed"}
              </span>
            ) : null}
          </div>
          {loadState.kind === "LOADING" ? (
            <p className="mt-1 text-sm text-neutral-600" role="status">
              Loading availability and conflicts…
            </p>
          ) : loadState.kind === "ERROR" ? (
            <p className="mt-1 text-sm text-red-700">{loadState.message}</p>
          ) : summary ? (
            <p className="mt-1 text-sm text-neutral-600">
              {summary.availability} · {summary.conflicts}
            </p>
          ) : null}
        </div>

        {data ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((current) => !current);
              setNotice(null);
            }}
            className="min-h-10 rounded-md border border-neutral-400 px-3.5 py-1.5 text-sm font-semibold text-black hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
          >
            {expanded ? "Hide" : summary?.submitted ? "Edit" : "Fill out"}
          </button>
        ) : null}
      </div>

      {data && expanded ? (
        <form
          onSubmit={handleSubmit}
          className="space-y-6 border-t border-neutral-200 px-4 py-5 sm:px-5"
        >
          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-black">
              1. Round &amp; Position Availability
            </legend>
            <label className="flex items-start gap-2.5 text-sm font-medium">
              <input
                type="checkbox"
                checked={allAvailable}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setAllAvailable(checked);
                  if (checked) {
                    setSelectedRounds(allRounds);
                    setSelectedPositions([...JUDGE_AVAILABILITY_POSITIONS]);
                    setChampionship(true);
                  }
                  setNotice(null);
                }}
                className="mt-0.5 h-4 w-4 accent-[#0727bd]"
              />
              <span>
                Available for all rounds and positions (Rounds 1–{data.tournament.rounds}, Championship, Presiding &amp; Scoring)
              </span>
            </label>

            {!allAvailable ? (
              <div className="space-y-4 rounded-md border border-neutral-200 bg-neutral-50 p-4">
                <div>
                  <p className="text-xs font-semibold text-neutral-700">
                    Available rounds
                  </p>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                    {allRounds.map((round) => {
                      const assigned = assignedRoundSet.has(round);
                      return (
                        <label
                          key={round}
                          className="inline-flex items-center gap-2 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={selectedRounds.includes(round)}
                            disabled={assigned}
                            onChange={() => toggleRound(round)}
                            className="h-4 w-4 accent-[#0727bd]"
                          />
                          <span>
                            Round {round}
                            {assigned ? (
                              <span className="ml-1 text-xs text-neutral-500">
                                (Assigned)
                              </span>
                            ) : null}
                          </span>
                        </label>
                      );
                    })}
                    <label className="inline-flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={championship}
                        disabled={data.assignedConstraints.championship}
                        onChange={(event) => {
                          setChampionship(event.target.checked);
                          setNotice(null);
                        }}
                        className="h-4 w-4 accent-[#0727bd]"
                      />
                      <span>
                        Championship
                        {data.assignedConstraints.championship ? (
                          <span className="ml-1 text-xs text-neutral-500">
                            (Assigned)
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </div>
                </div>

                <div>
                  <p className="text-xs font-semibold text-neutral-700">
                    Judging positions
                  </p>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                    {JUDGE_AVAILABILITY_POSITIONS.map((position) => {
                      const assigned = assignedPositionSet.has(position);
                      return (
                        <label
                          key={position}
                          className="inline-flex items-center gap-2 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={selectedPositions.includes(position)}
                            disabled={assigned}
                            onChange={() => togglePosition(position)}
                            className="h-4 w-4 accent-[#0727bd]"
                          />
                          <span>
                            {positionLabel(position)}
                            {assigned ? (
                              <span className="ml-1 text-xs text-neutral-500">
                                (Assigned)
                              </span>
                            ) : null}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {assignedRoundSet.size > 0 ||
                data.assignedConstraints.championship ||
                assignedPositionSet.size > 0 ? (
                  <p className="text-xs text-neutral-600">
                    Rounds and positions already assigned to you are locked. Contact the Tab Room administrator if your schedule changed.
                  </p>
                ) : null}
              </div>
            ) : null}
          </fieldset>

          <fieldset className="space-y-3 border-t border-neutral-200 pt-5">
            <legend className="text-sm font-semibold text-black">
              2. Team Conflicts
            </legend>
            <p className="text-xs leading-5 text-neutral-600">
              Select any team you have a conflict with (for example, your school, students you coached, or close family/friends). If you have none, check &ldquo;No conflicts&rdquo;.
            </p>
            <label className="flex items-start gap-2.5 text-sm font-medium">
              <input
                type="checkbox"
                checked={noConflicts}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setNoConflicts(checked);
                  if (checked) {
                    setSelectedConflictTeamIds([]);
                  }
                  setNotice(null);
                }}
                className="mt-0.5 h-4 w-4 accent-[#0727bd]"
              />
              <span>No conflicts — I can judge any team in this tournament</span>
            </label>

            {!noConflicts ? (
              data.teams.length === 0 ? (
                <p className="rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2.5 text-sm text-neutral-600">
                  No teams are registered in this tournament yet. Select &ldquo;No conflicts&rdquo; for now, or return once teams are posted.
                </p>
              ) : (
                <ul className="divide-y divide-neutral-200 rounded-md border border-neutral-200">
                  {data.teams.map((team) => {
                    const checked = selectedConflictTeamIds.includes(team.id);
                    const assigned = assignedTeamSet.has(team.id);
                    return (
                      <li key={team.id} className="px-3 py-2.5">
                        <label className="flex items-start gap-2.5 text-sm">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={assigned}
                            onChange={() => toggleConflictTeam(team.id)}
                            className="mt-0.5 h-4 w-4 accent-[#0727bd]"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="font-medium">
                              {teamDisplay(team)}
                            </span>
                            {assigned ? (
                              <span className="ml-2 text-xs text-neutral-500">
                                (Already assigned — contact Tab Room to report a conflict)
                              </span>
                            ) : null}
                          </span>
                        </label>
                        {checked ? (
                          <div className="mt-2 pl-6">
                            <input
                              type="text"
                              value={conflictNotes[team.id] ?? ""}
                              maxLength={JUDGE_CONFLICT_NOTE_MAX_LENGTH}
                              onChange={(event) => {
                                const next = event.target.value;
                                setConflictNotes((current) => ({
                                  ...current,
                                  [team.id]: next,
                                }));
                              }}
                              placeholder="Optional reason (e.g., alma mater, former coach)"
                              aria-label={`Conflict note for ${teamDisplay(team)}`}
                              className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                            />
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )
            ) : null}
          </fieldset>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-4">
            <div aria-live="polite" className="min-h-5 text-sm font-medium">
              {notice ? (
                <p
                  className={
                    notice.kind === "ERROR"
                      ? "text-red-700"
                      : "text-[#0727bd]"
                  }
                >
                  {notice.text}
                </p>
              ) : null}
            </div>
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 rounded-md bg-black px-5 py-2 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saving ? "Saving…" : "Save Availability & Conflicts"}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
