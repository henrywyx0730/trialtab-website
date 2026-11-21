"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import {
  createTeamMember,
  deleteTeamMember,
  updateTeamMember,
  type MemberInput,
  type RosterFailure,
  type RosterMember,
  type RosterTeam,
} from "@/lib/authorization/admin-team-roster-client";
import {
  readTeamMemberFields,
  TEAM_MEMBER_LIMITS,
  TEAM_MEMBER_ROLES,
  TEAM_MEMBER_SIDES,
  type TeamMemberFieldProblem,
} from "@/lib/teams/team-roster";
import { caseSideLabel } from "@/lib/case-sides";

const inputClass =
  "mt-1 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-2.5 py-1.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100 lg:min-h-9";
const smallButton =
  "min-h-11 rounded-md px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-60 lg:min-h-8";

const SIDE_LABELS: Record<string, string> = {
  P: caseSideLabel("P").full,
  D: caseSideLabel("D").full,
  Either: "Either side",
};

function problemMessage(problem: TeamMemberFieldProblem) {
  switch (problem) {
    case "NAME_REQUIRED":
      return "Enter the participant's name.";
    case "NAME_TOO_LONG":
      return `Use ${TEAM_MEMBER_LIMITS.nameLength} characters or fewer for the name.`;
    case "CHARACTER_NAME_TOO_LONG":
      return `Use ${TEAM_MEMBER_LIMITS.characterNameLength} characters or fewer for the character.`;
    case "NOTES_TOO_LONG":
      return `Use ${TEAM_MEMBER_LIMITS.notesLength} characters or fewer for notes.`;
    default:
      return "Check the participant details and try again.";
  }
}

function failureMessage(result: Exclude<RosterFailure, { kind: "ANONYMOUS" | "FORBIDDEN" }>, action: "save" | "remove") {
  if (result.kind === "INVALID") {
    if (result.error === "MEMBER_DUPLICATE") return "This team already has a participant with that name.";
    if (result.error === "MEMBER_IN_USE") {
      return "This participant is on a Round roster or has claimed a participant account, so they cannot be removed.";
    }
    if (result.error === "CONCURRENT_MODIFICATION") return "The roster changed while saving. Try again.";
    return action === "save" ? "Check the participant details and try again." : "This participant could not be removed.";
  }
  return `TrialTab could not ${action} this participant. Try again.`;
}

type Draft = { name: string; preferredRole: string; sidePreference: string; characterName: string; notes: string };
const emptyDraft: Draft = { name: "", preferredRole: "", sidePreference: "", characterName: "", notes: "" };

function draftFrom(member: RosterMember): Draft {
  return {
    name: member.name,
    preferredRole: member.preferredRole ?? "",
    sidePreference: member.sidePreference ?? "",
    characterName: member.characterName ?? "",
    notes: member.notes ?? "",
  };
}

// Add or edit form. Role and side stay "Not specified" unless the ADMIN chooses one.
function MemberForm({
  idPrefix,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: Readonly<{
  idPrefix: string;
  initial: Draft;
  submitLabel: string;
  onSubmit: (input: MemberInput) => Promise<string | null>;
  onCancel: () => void;
}>) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameInput.current?.focus();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const checked = readTeamMemberFields({
      name: draft.name,
      preferredRole: draft.preferredRole || null,
      sidePreference: draft.sidePreference || null,
      characterName: draft.characterName,
      notes: draft.notes,
    });
    if (!checked.ok) {
      setError(problemMessage(checked.problem));
      nameInput.current?.focus();
      return;
    }
    setSaving(true);
    setError("");
    const failure = await onSubmit(checked.fields);
    setSaving(false);
    if (failure) setError(failure);
  }

  const field = (key: keyof Draft) => ({
    value: draft[key],
    disabled: saving,
    onChange: (event: { target: { value: string } }) => setDraft((current) => ({ ...current, [key]: event.target.value })),
  });

  return (
    <form
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      className="grid gap-3 rounded-md border border-neutral-300 bg-neutral-50 p-3 sm:grid-cols-2 lg:grid-cols-[minmax(10rem,1.3fr)_8rem_8rem_minmax(8rem,1fr)]"
    >
      <label className="block text-xs font-medium text-neutral-700" htmlFor={`${idPrefix}-name`}>
        Name
        <input id={`${idPrefix}-name`} ref={nameInput} required maxLength={TEAM_MEMBER_LIMITS.nameLength} autoComplete="off" className={inputClass} {...field("name")} />
      </label>
      <label className="block text-xs font-medium text-neutral-700">
        Preferred role
        <select className={inputClass} {...field("preferredRole")}>
          <option value="">Not specified</option>
          {TEAM_MEMBER_ROLES.map((role) => (
            <option key={role} value={role}>
              {role}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-xs font-medium text-neutral-700">
        Side preference
        <select className={inputClass} {...field("sidePreference")}>
          <option value="">Not specified</option>
          {TEAM_MEMBER_SIDES.map((side) => (
            <option key={side} value={side}>
              {SIDE_LABELS[side]}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-xs font-medium text-neutral-700">
        Character
        <input maxLength={TEAM_MEMBER_LIMITS.characterNameLength} autoComplete="off" placeholder="Optional" className={inputClass} {...field("characterName")} />
      </label>
      <label className="block text-xs font-medium text-neutral-700 sm:col-span-2 lg:col-span-3">
        Notes
        <input maxLength={TEAM_MEMBER_LIMITS.notesLength} autoComplete="off" placeholder="Optional" className={inputClass} {...field("notes")} />
      </label>
      <div className="flex items-end gap-2">
        <button type="submit" disabled={saving} className={`${smallButton} bg-[#0727bd] text-white hover:bg-[#061f92]`}>
          {saving ? "Saving..." : submitLabel}
        </button>
        <button type="button" disabled={saving} onClick={onCancel} className={`${smallButton} border border-neutral-400 bg-white hover:bg-neutral-100`}>
          Cancel
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-xs font-medium text-red-700 sm:col-span-2 lg:col-span-4">
          {error}
        </p>
      ) : null}
    </form>
  );
}

// ADMIN roster for one team: its participants, with add, edit and remove. Participants are
// students, never Judges; removing one is refused while a Round roster or a claimed participant
// account depends on them.
export default function TeamRosterPanel({
  team,
  onChanged,
  onAccessLost,
}: Readonly<{
  team: RosterTeam;
  onChanged: (message: string) => Promise<void>;
  onAccessLost: (kind: "ANONYMOUS" | "FORBIDDEN") => void;
}>) {
  const idPrefix = useId();
  const [mode, setMode] = useState<Readonly<{ kind: "IDLE" } | { kind: "ADD" } | { kind: "EDIT"; memberId: string }>>({ kind: "IDLE" });
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);

  async function handle(result: Awaited<ReturnType<typeof createTeamMember>>, action: "save" | "remove", message: string) {
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      onAccessLost(result.kind);
      return "Your tournament access changed.";
    }
    if (result.kind !== "SUCCESS") return failureMessage(result, action);
    setMode({ kind: "IDLE" });
    await onChanged(message);
    return null;
  }

  async function remove(member: RosterMember) {
    if (removingId) return;
    if (!window.confirm(`Remove ${member.name} from Team ${team.teamNumber}? This deletes the participant record.`)) return;
    setRemovingId(member.id);
    setError("");
    const failure = await handle(await deleteTeamMember(member.id), "remove", `${member.name} removed from Team ${team.teamNumber}.`);
    setRemovingId(null);
    if (failure) setError(failure);
    requestAnimationFrame(() => addButton.current?.focus());
  }

  return (
    <section aria-label={`Team ${team.teamNumber} participants`} className="mt-4 border-t border-neutral-200 pt-3">
      {team.members.length === 0 ? (
        <p className="text-sm text-neutral-500">No participants yet.</p>
      ) : (
        <ul className="divide-y divide-neutral-200">
          {team.members.map((member) =>
            mode.kind === "EDIT" && mode.memberId === member.id ? (
              <li key={member.id} className="py-2">
                <MemberForm
                  idPrefix={`${idPrefix}-${member.id}`}
                  initial={draftFrom(member)}
                  submitLabel="Save"
                  onCancel={() => setMode({ kind: "IDLE" })}
                  onSubmit={async (input) =>
                    handle(await updateTeamMember({ id: member.id, ...input }), "save", `${input.name} updated.`)
                  }
                />
              </li>
            ) : (
              <li key={member.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <div className="min-w-0 text-sm">
                  <p className="break-words font-semibold">{member.name}</p>
                  <p className="text-xs text-neutral-600">
                    {[
                      member.preferredRole ? `Role: ${member.preferredRole}` : null,
                      member.sidePreference ? `Side: ${SIDE_LABELS[member.sidePreference] ?? member.sidePreference}` : null,
                      member.characterName ? `Character: ${member.characterName}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Role and side not specified"}
                  </p>
                  {member.notes ? <p className="text-xs text-neutral-500">{member.notes}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setError("");
                      setMode({ kind: "EDIT", memberId: member.id });
                    }}
                    disabled={removingId !== null}
                    aria-label={`Edit ${member.name}`}
                    className={`${smallButton} border border-neutral-400 bg-white hover:bg-neutral-100`}
                  >
                    Edit
                  </button>
                  {member.inUse ? (
                    <span className="text-xs text-neutral-500" title="On a Round roster or linked to a participant account">
                      In use
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void remove(member)}
                      disabled={removingId !== null}
                      aria-label={`Remove ${member.name}`}
                      className={`${smallButton} text-red-700 underline decoration-transparent underline-offset-4 hover:decoration-current`}
                    >
                      {removingId === member.id ? "Removing..." : "Remove"}
                    </button>
                  )}
                </div>
              </li>
            )
          )}
        </ul>
      )}
      {error ? (
        <p role="alert" className="mt-2 text-xs font-medium text-red-700">
          {error}
        </p>
      ) : null}
      <div className="mt-3">
        {mode.kind === "ADD" ? (
          <MemberForm
            idPrefix={`${idPrefix}-new`}
            initial={emptyDraft}
            submitLabel="Add participant"
            onCancel={() => {
              setMode({ kind: "IDLE" });
              requestAnimationFrame(() => addButton.current?.focus());
            }}
            onSubmit={async (input) =>
              handle(await createTeamMember({ teamId: team.id, ...input }), "save", `${input.name} added to Team ${team.teamNumber}.`)
            }
          />
        ) : (
          <button
            ref={addButton}
            type="button"
            onClick={() => {
              setError("");
              setMode({ kind: "ADD" });
            }}
            className={`${smallButton} border border-black bg-white hover:bg-neutral-100`}
          >
            Add participant
          </button>
        )}
      </div>
    </section>
  );
}
