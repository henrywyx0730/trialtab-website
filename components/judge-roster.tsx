import Link from "next/link";

import OperationNotice, {
  type OperationNoticeValue,
} from "@/components/operation-notice";
import type { AdminJudge } from "@/lib/authorization/admin-judges-client";
import {
  judgeAccessActions,
  judgeAssignmentSummary,
  judgeInvitationLabel,
  judgeStatusLabel,
  judgeStatusTone,
  type JudgeStatusTone,
} from "@/lib/authorization/admin-judges-presentation";
import {
  describeJudgeAvailability,
  UNRESTRICTED_JUDGE_AVAILABILITY,
} from "@/lib/judges/judge-availability";
import { describeJudgeConflictSummary } from "@/lib/judges/judge-conflicts";

const toneClass: Record<JudgeStatusTone, string> = {
  ACTIVE: "border-[#0727bd] bg-blue-50 text-[#0727bd]",
  PENDING: "border-neutral-400 bg-neutral-50 text-neutral-700",
  ATTENTION: "border-red-700 bg-red-50 text-red-900",
  INACTIVE: "border-neutral-500 bg-neutral-100 text-neutral-800",
};

const secondaryAction =
  "min-h-10 rounded-md border px-3 py-1.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400";
const neutralAction = `${secondaryAction} border-neutral-400 text-black hover:bg-neutral-50 focus-visible:outline-[#0727bd]`;
const primaryAction = `${secondaryAction} border-[#0727bd] text-[#0727bd] hover:bg-blue-50 focus-visible:outline-[#0727bd]`;
const dangerAction = `${secondaryAction} border-red-700 text-red-800 hover:bg-red-50 focus-visible:outline-red-800`;

export function judgeRowId(judgeId: string) {
  return `judge-row-${judgeId}`;
}

export type JudgeRosterHandlers = Readonly<{
  onInvite: (judge: AdminJudge, trigger: HTMLButtonElement) => void;
  onSendInvitation: (judge: AdminJudge) => void;
  onResendInvitation: (judge: AdminJudge) => void;
  onRevokeInvitation: (judge: AdminJudge, trigger: HTMLButtonElement) => void;
  onRevokeAccess: (judge: AdminJudge, trigger: HTMLButtonElement) => void;
  onRestoreAccess: (judge: AdminJudge, trigger: HTMLButtonElement) => void;
  onDeleteJudge: (judge: AdminJudge, trigger: HTMLButtonElement) => void;
}>;

function JudgeContact({ judge }: Readonly<{ judge: AdminJudge }>) {
  const rows = [
    judge.verifiedAccountEmail
      ? { label: "Verified account email", value: judge.verifiedAccountEmail }
      : null,
    judge.identityContactEmail
      ? { label: "Invitation email", value: judge.identityContactEmail }
      : null,
    judge.legacyContactEmail
      ? { label: "Contact email · not verified", value: judge.legacyContactEmail }
      : null,
  ].filter((row): row is { label: string; value: string } => row !== null);
  return (
    <dl className="space-y-2 text-sm">
      {rows.length === 0 ? (
        <div>
          <dt className="text-neutral-500">Contact</dt>
          <dd className="mt-0.5">No email available</dd>
        </div>
      ) : (
        rows.map((row) => (
          <div key={row.label}>
            <dt className="text-neutral-500">{row.label}</dt>
            <dd className="mt-0.5 break-all font-medium">{row.value}</dd>
          </div>
        ))
      )}
    </dl>
  );
}

export default function JudgeRoster({
  judges,
  tournamentId,
  busyJudgeId,
  notice,
  handlers,
}: Readonly<{
  judges: readonly AdminJudge[];
  tournamentId: string;
  busyJudgeId: string;
  notice: OperationNoticeValue | null;
  handlers: JudgeRosterHandlers;
}>) {
  const pairingsHref = `/pairings?tournamentId=${encodeURIComponent(tournamentId)}`;
  return (
    <ul className="divide-y divide-neutral-300 border-b border-neutral-300" aria-label="Judge roster">
      {judges.map((judge) => {
        const actions = judgeAccessActions(judge);
        const assignments = judgeAssignmentSummary(judge);
        const busy = busyJudgeId === judge.id;
        const showInvitationStatus =
          judge.identityStatus === "PENDING" &&
          judge.accessStatus !== "PENDING";
        return (
          <li key={judge.id}>
            <article
              id={judgeRowId(judge.id)}
              tabIndex={-1}
              aria-labelledby={`${judgeRowId(judge.id)}-name`}
              className="grid gap-4 py-5 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd] md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-x-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,0.8fr)_10.5rem] lg:items-start"
            >
              <div>
                <h3
                  id={`${judgeRowId(judge.id)}-name`}
                  className="text-lg font-semibold leading-6"
                >
                  {judge.name}
                </h3>
                <p className="mt-2">
                  <span
                    className={`inline-flex rounded-md border px-2.5 py-1 text-xs font-semibold ${toneClass[judgeStatusTone(judge)]}`}
                  >
                    {judgeStatusLabel(judge)}
                  </span>
                </p>
                {showInvitationStatus ? (
                  <p className="mt-2 text-xs text-neutral-600">
                    Invitation: {judgeInvitationLabel(judge.invitationStatus)}
                  </p>
                ) : null}
              </div>

              <JudgeContact judge={judge} />

              <div className="text-sm">
                <p className="text-neutral-500">Round assignments</p>
                {assignments.total === 0 ? (
                  <p className="mt-0.5 font-medium">None</p>
                ) : (
                  <p className="mt-0.5 font-medium">
                    {`${assignments.total} ${assignments.total === 1 ? "assignment" : "assignments"} · `}
                    <Link
                      href={pairingsHref}
                      className="font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                    >
                      View in Pairings
                      <span className="sr-only"> for {judge.name}</span>
                    </Link>
                  </p>
                )}
                {assignments.needsBallotReview ? (
                  <p className="mt-1 font-semibold text-amber-900">
                    Ballot review needed
                  </p>
                ) : null}
                <p className="mt-3 text-neutral-500">Availability &amp; conflicts</p>
                <p className="mt-0.5 font-medium">
                  {describeJudgeAvailability(
                    judge.availability ?? UNRESTRICTED_JUDGE_AVAILABILITY
                  )}
                </p>
                <p
                  className={`mt-0.5 text-xs ${
                    (judge.conflicts?.length ?? 0) > 0
                      ? "font-semibold text-amber-900"
                      : judge.conflictDeclaration?.status === "NO_CONFLICTS"
                        ? "text-[#0727bd]"
                        : "text-neutral-600"
                  }`}
                >
                  {describeJudgeConflictSummary(
                    judge.conflictDeclaration,
                    judge.conflicts
                  )}
                </p>
              </div>

              <div className="flex flex-wrap gap-2 md:col-span-2 lg:col-span-1 lg:flex-col lg:items-end">
                {actions.canInvite ? (
                  <button
                    type="button"
                    onClick={(event) => handlers.onInvite(judge, event.currentTarget)}
                    disabled={busy}
                    className={primaryAction}
                  >
                    Invite
                  </button>
                ) : null}
                {actions.canSendInvitation ? (
                  <button
                    type="button"
                    onClick={() => handlers.onSendInvitation(judge)}
                    disabled={busy}
                    className={primaryAction}
                  >
                    {busy ? "Sending..." : "Send invitation"}
                  </button>
                ) : null}
                {actions.canResendInvitation ? (
                  <button
                    type="button"
                    onClick={() => handlers.onResendInvitation(judge)}
                    disabled={busy}
                    className={neutralAction}
                  >
                    {busy ? "Sending..." : "Resend invitation"}
                  </button>
                ) : null}
                {actions.canRevokeInvitation ? (
                  <button
                    type="button"
                    onClick={(event) =>
                      handlers.onRevokeInvitation(judge, event.currentTarget)
                    }
                    disabled={busy}
                    className={dangerAction}
                  >
                    Revoke invitation
                  </button>
                ) : null}
                {actions.canRevokeAccess ? (
                  <button
                    type="button"
                    onClick={(event) =>
                      handlers.onRevokeAccess(judge, event.currentTarget)
                    }
                    disabled={busy}
                    className={dangerAction}
                  >
                    Revoke access
                  </button>
                ) : null}
                {actions.canRestoreAccess ? (
                  <button
                    type="button"
                    onClick={(event) =>
                      handlers.onRestoreAccess(judge, event.currentTarget)
                    }
                    disabled={busy}
                    className={primaryAction}
                  >
                    Restore access
                  </button>
                ) : null}
                {actions.canDelete ? (
                  <button
                    type="button"
                    onClick={(event) =>
                      handlers.onDeleteJudge(judge, event.currentTarget)
                    }
                    disabled={busy}
                    className={dangerAction}
                  >
                    Delete Judge
                    <span className="sr-only"> {judge.name}</span>
                  </button>
                ) : null}
              </div>

              {notice?.target === `judge:${judge.id}` ? (
                <div className="md:col-span-2 lg:col-span-4">
                  <OperationNotice notice={notice} />
                </div>
              ) : null}
            </article>
          </li>
        );
      })}
    </ul>
  );
}
