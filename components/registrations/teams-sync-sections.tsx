"use client";

import Link from "next/link";

import type { AdminRegistrationsData } from "@/lib/registration/registration-client";

export function RegistrationSummaryStrip({
  data,
}: Readonly<{ data: AdminRegistrationsData }>) {
  return (
    <section
      aria-label="Registration summary"
      className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4"
    >
      <div className="rounded-md border border-neutral-300 p-4">
        <div className="text-xs text-neutral-600">Submissions</div>
        <div className="mt-1 text-2xl font-semibold">
          {data.submissions.length}
        </div>
      </div>
      <div className="rounded-md border border-neutral-300 p-4">
        <div className="text-xs text-neutral-600">Full Teams</div>
        <div className="mt-1 text-2xl font-semibold">
          {data.plan.fullTeams.length}
        </div>
      </div>
      <div className="rounded-md border border-neutral-300 p-4">
        <div className="text-xs text-neutral-600">Auto Free-Agent Teams</div>
        <div className="mt-1 text-2xl font-semibold">
          {data.plan.freeAgentTeams.length}
        </div>
      </div>
      <div className="rounded-md border border-neutral-300 p-4">
        <div className="text-xs text-neutral-600">Existing Official Teams</div>
        <div className="mt-1 text-2xl font-semibold">
          {data.existingTeamCount}
        </div>
      </div>
    </section>
  );
}

export function FullTeamsSection({
  fullTeams,
  startNumberPreview,
}: Readonly<{
  fullTeams: AdminRegistrationsData["plan"]["fullTeams"];
  startNumberPreview: number;
}>) {
  return (
    <section className="mt-10" aria-labelledby="full-teams-heading">
      <h2
        id="full-teams-heading"
        className="border-b border-black pb-2 text-2xl font-semibold"
      >
        Full Teams ({fullTeams.length})
      </h2>
      {fullTeams.length === 0 ? (
        <p className="py-6 text-sm text-neutral-600">
          No Full Team registrations yet.
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {fullTeams.map((team, index) => (
            <div
              key={team.groupKey}
              className="rounded-md border border-neutral-300 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-base">
                  Team {startNumberPreview + index}
                </strong>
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
              <ul className="mt-3 grid gap-1.5 text-sm sm:grid-cols-2">
                {team.members.map((member) => {
                  const score =
                    member.englishScoreOverride ??
                    member.englishScoreNormalized;
                  return (
                    <li key={member.id} className="text-neutral-800">
                      {member.englishName} ({member.chineseName})
                      <span className="text-xs text-neutral-600">
                        {score !== null ? ` · Score ${score}` : ""}
                        {member.preferredRole
                          ? ` · ${member.preferredRole}`
                          : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function SyncToTeamsSection({
  tournamentId,
  isLocked,
  plannedTeamTotal,
  submissionCount,
  startNumberPreview,
  startingTeamNumber,
  syncBlockers,
  confirmSyncOpen,
  busy,
  onStartingTeamNumberChange,
  onConfirmSyncOpenChange,
  onSync,
}: Readonly<{
  tournamentId: string;
  isLocked: boolean;
  plannedTeamTotal: number;
  submissionCount: number;
  startNumberPreview: number;
  startingTeamNumber: string;
  syncBlockers: string[];
  confirmSyncOpen: boolean;
  busy: boolean;
  onStartingTeamNumberChange: (value: string) => void;
  onConfirmSyncOpenChange: (open: boolean) => void;
  onSync: () => Promise<void>;
}>) {
  return (
    <section
      aria-labelledby="sync-teams-heading"
      className="mt-10 rounded-md border-2 border-black p-5"
    >
      <h2 id="sync-teams-heading" className="text-xl font-semibold">
        Sync to Official Teams &amp; Lock
      </h2>
      {isLocked ? (
        <div className="mt-3 space-y-3 text-sm text-neutral-700">
          <p>
            Registrations have been synced to Official Teams and this form is now{" "}
            <strong>LOCKED</strong> to protect Pairings and Round Rosters.
          </p>
          <Link
            href={`/teams?tournamentId=${encodeURIComponent(tournamentId)}`}
            className="inline-flex min-h-11 items-center rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800"
          >
            Open Official Teams →
          </Link>
        </div>
      ) : (
        <div className="mt-3 space-y-4">
          <p className="text-sm text-neutral-700">
            Creates{" "}
            <strong>{plannedTeamTotal} Official Teams</strong> (Team{" "}
            {startNumberPreview}
            {plannedTeamTotal > 1
              ? ` – Team ${startNumberPreview + plannedTeamTotal - 1}`
              : ""}
            ) and their <strong>{submissionCount} TeamMembers</strong>, then locks the registration form.
          </p>
          {syncBlockers.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">
              {syncBlockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          ) : null}

          <div className="flex flex-wrap items-end gap-4">
            <label className="block text-sm font-medium">
              Starting Team Number
              <input
                type="number"
                min={1}
                max={99999}
                disabled={busy}
                value={startingTeamNumber}
                onChange={(event) =>
                  onStartingTeamNumberChange(event.target.value)
                }
                className="mt-1.5 min-h-11 w-36 rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm"
              />
            </label>
            {!confirmSyncOpen ? (
              <button
                type="button"
                disabled={busy || syncBlockers.length > 0}
                onClick={() => onConfirmSyncOpenChange(true)}
                className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#061f94] disabled:cursor-not-allowed disabled:bg-neutral-400"
              >
                Sync to Official Teams &amp; Lock
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onSync()}
                  className="min-h-11 rounded-md bg-red-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-900 disabled:opacity-50"
                >
                  {busy
                    ? "Syncing..."
                    : `Confirm: Create ${plannedTeamTotal} Teams & Lock`}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onConfirmSyncOpenChange(false)}
                  className="min-h-11 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
