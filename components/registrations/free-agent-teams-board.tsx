"use client";

import { useState } from "react";

import type { AdminRegistrationsData } from "@/lib/registration/registration-client";

export default function FreeAgentTeamsBoard({
  plan,
  startNumberPreview,
  isLocked,
  busy,
  onMoveFreeAgent,
  onResetFreeAgentGroups,
}: Readonly<{
  plan: AdminRegistrationsData["plan"];
  startNumberPreview: number;
  isLocked: boolean;
  busy: boolean;
  onMoveFreeAgent: (
    submissionId: string,
    targetGroupNumber: number
  ) => Promise<void>;
  onResetFreeAgentGroups: () => Promise<void>;
}>) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<number | null>(null);
  const [extraEmptyGroups, setExtraEmptyGroups] = useState<number[]>([]);

  const visibleEmptyGroups = extraEmptyGroups.filter(
    (groupNumber) =>
      !plan.freeAgentTeams.some((team) => team.groupNumber === groupNumber)
  );

  function handleAddEmptyTeam() {
    const existingNums = [
      ...plan.freeAgentTeams.map((team) => team.groupNumber),
      ...visibleEmptyGroups,
    ];
    const nextGroup =
      existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;
    setExtraEmptyGroups([...visibleEmptyGroups, nextGroup]);
  }

  async function moveAndClearDrag(submissionId: string, groupNumber: number) {
    setDraggingId(null);
    setDragOverGroup(null);
    await onMoveFreeAgent(submissionId, groupNumber);
  }

  async function resetAndClearEmpty() {
    setExtraEmptyGroups([]);
    await onResetFreeAgentGroups();
  }

  const allTargetGroups = [
    ...plan.freeAgentTeams.map((team, idx) => ({
      groupNumber: team.groupNumber,
      teamLabel: `Team ${startNumberPreview + plan.fullTeams.length + idx}`,
    })),
    ...visibleEmptyGroups.map((groupNumber, idx) => ({
      groupNumber,
      teamLabel: `Team ${startNumberPreview + plan.fullTeams.length + plan.freeAgentTeams.length + idx} (New)`,
    })),
  ];

  return (
    <section className="mt-10" aria-labelledby="free-agent-teams-heading">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-black pb-2">
        <div>
          <h2 id="free-agent-teams-heading" className="text-2xl font-semibold">
            Free-Agent Teams ({plan.freeAgentTeams.length})
          </h2>
          {!isLocked && plan.freeAgentTeams.length > 0 ? (
            <p className="mt-1 text-xs text-neutral-600">
              Drag any Free Agent onto another team card (or use their Move dropdown) to adjust teams before syncing.
            </p>
          ) : null}
        </div>
        {!isLocked && plan.freeAgentTeams.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleAddEmptyTeam}
              className="min-h-9 rounded-md border border-black bg-white px-3 py-1.5 text-xs font-semibold hover:bg-neutral-100 disabled:opacity-50"
            >
              + New Empty Team
            </button>
            {plan.freeAgentTeams.some((team) => team.isManual) ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void resetAndClearEmpty()}
                className="min-h-9 rounded-md border border-neutral-400 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-100 disabled:opacity-50"
              >
                Reset to Auto Grouping
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {plan.unparsedFreeAgents.length > 0 ? (
        <div
          role="alert"
          className="mt-4 rounded-md border-l-4 border-amber-700 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <strong>
            {plan.unparsedFreeAgents.length} Free Agent(s) need an English score override
          </strong>{" "}
          before syncing. Set a 0–100 override in the Submissions table below.
        </div>
      ) : null}

      {plan.freeAgentTeams.length === 0 && visibleEmptyGroups.length === 0 ? (
        <p className="py-6 text-sm text-neutral-600">
          No Free Agent registrations yet.
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {plan.freeAgentTeams.map((team, index) => {
            const isDropTarget = dragOverGroup === team.groupNumber;
            return (
              <div
                key={team.groupNumber}
                onDragOver={(event) => {
                  if (isLocked || busy || !draggingId) return;
                  event.preventDefault();
                  setDragOverGroup(team.groupNumber);
                }}
                onDragLeave={() => {
                  if (dragOverGroup === team.groupNumber) {
                    setDragOverGroup(null);
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const droppedId =
                    event.dataTransfer.getData("text/plain") || draggingId;
                  setDragOverGroup(null);
                  if (!droppedId || isLocked || busy) return;
                  if (team.members.some((m) => m.record.id === droppedId)) {
                    setDraggingId(null);
                    return;
                  }
                  void moveAndClearDrag(droppedId, team.groupNumber);
                }}
                className={`rounded-md border p-4 transition-colors ${
                  isDropTarget
                    ? "border-[#0727bd] bg-blue-50/50 ring-2 ring-[#0727bd]"
                    : "border-neutral-300 bg-white"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="text-base">
                      Team {startNumberPreview + plan.fullTeams.length + index}
                    </strong>
                    {team.isManual ? (
                      <span className="ml-2 rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700">
                        Manual
                      </span>
                    ) : null}
                    <span className="ml-2 text-xs text-neutral-600">
                      English score: {team.minScore}–{team.maxScore} (avg{" "}
                      {team.averageScore}, spread {team.spread})
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      team.status === "READY"
                        ? "bg-emerald-100 text-emerald-900"
                        : "bg-amber-100 text-amber-900"
                    }`}
                  >
                    {team.status} · {team.members.length} members
                  </span>
                </div>
                <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                  {team.members.map(({ record, effectiveScore }) => (
                    <li
                      key={record.id}
                      draggable={!isLocked && !busy}
                      onDragStart={(event) => {
                        setDraggingId(record.id);
                        event.dataTransfer.setData("text/plain", record.id);
                        event.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => {
                        setDraggingId(null);
                        setDragOverGroup(null);
                      }}
                      className={`flex items-center justify-between gap-2 rounded border border-neutral-200 bg-neutral-50/70 px-2.5 py-1.5 text-neutral-800 ${
                        !isLocked && !busy
                          ? "cursor-grab active:cursor-grabbing hover:border-neutral-400"
                          : ""
                      } ${draggingId === record.id ? "opacity-50" : ""}`}
                    >
                      <div className="min-w-0">
                        {!isLocked ? (
                          <span
                            aria-hidden="true"
                            className="mr-1.5 select-none text-neutral-400"
                          >
                            ⋮⋮
                          </span>
                        ) : null}
                        <span className="font-medium">
                          {record.englishName} ({record.chineseName})
                        </span>
                        <span className="text-xs text-neutral-600">
                          {" "}
                          · Score {effectiveScore}
                          {record.preferredRole
                            ? ` · ${record.preferredRole}`
                            : ""}
                        </span>
                      </div>
                      {!isLocked && allTargetGroups.length > 1 ? (
                        <select
                          aria-label={`Move ${record.englishName} to another team`}
                          disabled={busy}
                          value={String(team.groupNumber)}
                          onChange={(event) => {
                            const nextGroup = Number(event.target.value);
                            if (nextGroup !== team.groupNumber) {
                              void moveAndClearDrag(record.id, nextGroup);
                            }
                          }}
                          className="shrink-0 rounded border border-neutral-300 bg-white px-1.5 py-0.5 text-xs text-neutral-800"
                        >
                          {allTargetGroups.map((opt) => (
                            <option
                              key={opt.groupNumber}
                              value={String(opt.groupNumber)}
                            >
                              {opt.teamLabel}
                            </option>
                          ))}
                        </select>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}

          {visibleEmptyGroups.map((groupNumber, idx) => {
            const isDropTarget = dragOverGroup === groupNumber;
            return (
              <div
                key={`empty-${groupNumber}`}
                onDragOver={(event) => {
                  if (isLocked || busy || !draggingId) return;
                  event.preventDefault();
                  setDragOverGroup(groupNumber);
                }}
                onDragLeave={() => {
                  if (dragOverGroup === groupNumber) {
                    setDragOverGroup(null);
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const droppedId =
                    event.dataTransfer.getData("text/plain") || draggingId;
                  setDragOverGroup(null);
                  if (!droppedId || isLocked || busy) return;
                  void moveAndClearDrag(droppedId, groupNumber);
                }}
                className={`rounded-md border-2 border-dashed p-4 transition-colors ${
                  isDropTarget
                    ? "border-[#0727bd] bg-blue-50/50"
                    : "border-neutral-400 bg-neutral-50/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-base">
                    Team {startNumberPreview + plan.fullTeams.length + plan.freeAgentTeams.length + idx} (New Empty Team)
                  </strong>
                  <button
                    type="button"
                    onClick={() =>
                      setExtraEmptyGroups((current) =>
                        current.filter((g) => g !== groupNumber)
                      )
                    }
                    className="text-xs font-semibold text-neutral-600 underline hover:text-black"
                  >
                    Dismiss
                  </button>
                </div>
                <p className="mt-2 text-xs text-neutral-600">
                  Drag a Free Agent here or select this team from their dropdown to create this team.
                </p>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
