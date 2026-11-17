"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import OperationNotice, {
  type OperationNoticeValue,
} from "@/components/operation-notice";
import {
  JUDGE_ASSIGNMENT_POSITIONS,
  judgeAssignmentMutationMessage,
  judgeAssignmentPositionLabel,
  judgeEligibleForPairingPosition,
  pairingJudgeAssignments,
  type JudgeAssignmentOperation,
  type JudgeAssignmentPosition,
  type PairingJudgeAssignment,
} from "@/lib/authorization/admin-judge-assignment-presentation";
import {
  assignAdminJudge,
  describeAdminJudgeAssignment,
  reactivateAdminJudgeAssignment,
  removeAdminJudgeAssignment,
  type AdminJudge,
  type AdminJudgeMutationResult,
} from "@/lib/authorization/admin-judges-client";
import type { AdminPairing } from "@/lib/authorization/admin-pairings-client";

type Confirmation = Readonly<{
  kind: "REMOVE_ASSIGNMENT" | "REACTIVATE_ASSIGNMENT";
  item: PairingJudgeAssignment;
}>;

export function assignmentSlotId(pairingId: string, position: string | null) {
  return `assignment-slot-${pairingId}-${position ?? "unknown"}`;
}

function AssignmentSlot({
  tournamentId,
  pairing,
  position,
  assignments,
  eligibleJudges,
  value,
  busy,
  locked,
  notice,
  onChange,
  onAssign,
  onConfirm,
}: Readonly<{
  tournamentId: string;
  pairing: AdminPairing;
  position: JudgeAssignmentPosition;
  assignments: readonly PairingJudgeAssignment[];
  eligibleJudges: readonly AdminJudge[];
  value: string;
  busy: boolean;
  locked: boolean;
  notice: OperationNoticeValue | null;
  onChange: (judgeId: string) => void;
  onAssign: () => void;
  onConfirm: (confirmation: Confirmation, trigger: HTMLButtonElement) => void;
}>) {
  const label = judgeAssignmentPositionLabel(position);
  // One compact cell per position. On desktop it sits in the Presiding or Scoring column of
  // the Pairings row (the column header names it); on small screens it shows its own label.
  return (
    <div
      id={assignmentSlotId(pairing.id, position)}
      role="group"
      aria-label={`${label} assignment controls for Round ${pairing.roundNumber}`}
      tabIndex={-1}
      className="min-w-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
    >
      <h4 className="mb-1 text-xs font-medium text-neutral-600 lg:sr-only">{label}</h4>
      {assignments.length === 0 ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <select
            aria-label={`${label} for Round ${pairing.roundNumber}, ${pairing.room ?? "room not set"}`}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            disabled={locked || eligibleJudges.length === 0}
            className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-400 bg-white px-2 py-1 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100 disabled:text-neutral-500 lg:min-h-9"
          >
            <option value="">
              {eligibleJudges.length === 0 ? "No eligible Judges" : "Select Judge"}
            </option>
            {eligibleJudges.map((judge) => (
              <option key={judge.id} value={judge.id}>
                {judge.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onAssign}
            disabled={locked || !value}
            className="min-h-11 shrink-0 rounded-md bg-[#0727bd] px-3 text-sm font-semibold text-white hover:bg-[#061f94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:bg-neutral-300 disabled:text-neutral-600 lg:min-h-9"
          >
            {busy ? "Assigning..." : "Assign"}
          </button>
        </div>
      ) : (
        <ul className="space-y-1.5">
          {assignments.map((item) => {
            const presentation = describeAdminJudgeAssignment(
              item.judge,
              item.assignment
            );
            const note = presentation.canRemove || presentation.needsBallotReview || presentation.label === "Submitted · counted"
              ? null
              : presentation.canReactivate
                ? "Ballot preserved for reactivation"
                : item.assignment.ballotStatus
                  ? "Ballot activity prevents removal"
                  : "Assignment preserved";
            return (
              <li key={item.assignment.id}>
                <div className="flex min-w-0 items-start justify-between gap-2">
                  <div className="min-w-0 text-sm leading-5">
                    <p className="break-words font-semibold">{item.judge.name}</p>
                    <p
                      className={`text-xs ${
                        presentation.needsBallotReview
                          ? "font-semibold text-amber-900"
                          : presentation.label === "Submitted · counted"
                            ? "font-semibold text-[#0727bd]"
                            : "text-neutral-600"
                      }`}
                    >
                      {presentation.label}
                      {assignments.length > 1 ? (
                        <span className="ml-1 font-semibold text-red-800">· Position conflict</span>
                      ) : null}
                    </p>
                    {note ? <p className="text-xs text-neutral-600">{note}</p> : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {presentation.canReactivate ? (
                      <button
                        type="button"
                        aria-label="Reactivate assignment"
                        onClick={(event) =>
                          onConfirm(
                            { kind: "REACTIVATE_ASSIGNMENT", item },
                            event.currentTarget
                          )
                        }
                        disabled={locked}
                        className="min-h-11 rounded-md border border-[#0727bd] px-2 text-xs font-semibold text-[#0727bd] hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:text-neutral-400 lg:min-h-8"
                      >
                        Reactivate
                      </button>
                    ) : null}
                    {presentation.canRemove ? (
                      <button
                        type="button"
                        onClick={(event) =>
                          onConfirm(
                            { kind: "REMOVE_ASSIGNMENT", item },
                            event.currentTarget
                          )
                        }
                        disabled={locked}
                        className="min-h-11 rounded-md border border-neutral-400 px-2 text-xs font-semibold hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:text-neutral-400 lg:min-h-8"
                      >
                        Remove
                      </button>
                    ) : presentation.needsBallotReview ? (
                      <Link
                        href={`/ballot-review?tournamentId=${encodeURIComponent(tournamentId)}`}
                        className="inline-flex min-h-11 items-center text-xs font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] lg:min-h-8"
                      >
                        Open Ballot Review
                      </Link>
                    ) : null}
                  </div>
                </div>
                {notice?.target === `assignment:${item.assignment.id}` ? (
                  <div className="mt-1 text-xs">
                    <OperationNotice notice={notice} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {notice?.target === `slot:${position}` ? (
        <div className="mt-1 text-xs">
          <OperationNotice notice={notice} />
        </div>
      ) : null}
    </div>
  );
}

// Per-pairing Presiding and Scoring Judge assignment. This is the only place in
// the ADMIN workspace that creates, removes, or reactivates JudgeAssignments;
// it calls the existing /api/judge-assignments endpoints unchanged.
export default function PairingJudgeAssignments({
  tournamentId,
  pairing,
  judges,
  onReload,
  onAccessLost,
}: Readonly<{
  tournamentId: string;
  pairing: AdminPairing;
  judges: readonly AdminJudge[];
  onReload: () => Promise<void>;
  onAccessLost: (kind: "ANONYMOUS" | "FORBIDDEN") => void;
}>) {
  const [choices, setChoices] = useState<Record<JudgeAssignmentPosition, string>>({
    PRESIDING: "",
    SCORING: "",
  });
  const [busy, setBusy] = useState<"" | JudgeAssignmentPosition | "CONFIRM">("");
  const [notice, setNotice] = useState<OperationNoticeValue | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const busyRef = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const confirmationTrigger = useRef<HTMLButtonElement | null>(null);
  const titleId = `${useId()}-assignment-confirmation`;

  const assignments = pairingJudgeAssignments(judges, pairing.id);
  // Each position has its own list: availability restricts both the round
  // and the position (for example, a Presiding-only Judge).
  const eligibleJudgesByPosition: Record<
    JudgeAssignmentPosition,
    readonly AdminJudge[]
  > = {
    PRESIDING: judges.filter((judge) =>
      judgeEligibleForPairingPosition(judge, pairing, "PRESIDING")
    ),
    SCORING: judges.filter((judge) =>
      judgeEligibleForPairingPosition(judge, pairing, "SCORING")
    ),
  };
  const invalidAssignments = assignments.filter(
    ({ assignment }) => assignment.position === null
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (confirmation && dialog && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => cancelButton.current?.focus());
    } else if (!confirmation && dialog?.open) {
      dialog.close();
    }
  }, [confirmation]);

  function focusSlot(position: string | null) {
    requestAnimationFrame(() => {
      document.getElementById(assignmentSlotId(pairing.id, position))?.focus();
    });
  }

  async function handleFailure(
    result: Exclude<AdminJudgeMutationResult, { kind: "SUCCESS" }>,
    operation: JudgeAssignmentOperation,
    target: string
  ) {
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      onAccessLost(result.kind);
      return;
    }
    if (
      result.kind === "NOT_FOUND" ||
      (result.kind === "INVALID" && result.error !== "INVALID_REQUEST")
    ) {
      await onReload();
    }
    setNotice({
      kind: "ERROR",
      text: judgeAssignmentMutationMessage(result, operation),
      target,
    });
  }

  async function assign(position: JudgeAssignmentPosition) {
    if (busyRef.current) return;
    const judgeId = eligibleJudgesByPosition[position].some(
      (judge) => judge.id === choices[position]
    )
      ? choices[position]
      : "";
    if (!judgeId) {
      setNotice({
        kind: "ERROR",
        text: "Select an eligible Judge first.",
        target: `slot:${position}`,
      });
      return;
    }
    busyRef.current = true;
    setBusy(position);
    setNotice(null);
    const result = await assignAdminJudge({
      judgeId,
      pairingId: pairing.id,
      position,
    });
    if (result.kind !== "SUCCESS") {
      setChoices((current) => ({ ...current, [position]: "" }));
      await handleFailure(result, "ASSIGN", `slot:${position}`);
    } else {
      setChoices((current) => ({ ...current, [position]: "" }));
      setNotice({
        kind: "SUCCESS",
        text: `${judgeAssignmentPositionLabel(position)} assigned.`,
        target: `slot:${position}`,
      });
      await onReload();
    }
    busyRef.current = false;
    setBusy("");
  }

  function openConfirmation(next: Confirmation, trigger: HTMLButtonElement) {
    if (busyRef.current) return;
    confirmationTrigger.current = trigger;
    setConfirmation(next);
  }

  function dismissConfirmation() {
    const trigger = confirmationTrigger.current;
    confirmationTrigger.current = null;
    setConfirmation(null);
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus();
    });
  }

  async function confirmAction() {
    if (!confirmation || busyRef.current) return;
    const { kind, item } = confirmation;
    const target =
      kind === "REMOVE_ASSIGNMENT"
        ? `slot:${item.assignment.position}`
        : `assignment:${item.assignment.id}`;
    busyRef.current = true;
    setBusy("CONFIRM");
    setNotice(null);
    const result =
      kind === "REMOVE_ASSIGNMENT"
        ? await removeAdminJudgeAssignment(item.assignment.id)
        : await reactivateAdminJudgeAssignment(item.assignment.id);
    confirmationTrigger.current = null;
    setConfirmation(null);
    if (result.kind !== "SUCCESS") {
      await handleFailure(result, kind, target);
    } else {
      setNotice({
        kind: "SUCCESS",
        target,
        text:
          kind === "REMOVE_ASSIGNMENT"
            ? `${item.judge.name}'s assignment was removed. No other assignment changed.`
            : `${item.judge.name}'s assignment was reactivated. Its existing Draft and Ballot history were preserved.`,
      });
      await onReload();
    }
    busyRef.current = false;
    setBusy("");
    focusSlot(item.assignment.position);
  }

  const locked = busy !== "";

  return (
    // On desktop this section spans the Presiding and Scoring columns of the Pairings row and
    // aligns its two slots to them (CSS subgrid); on small screens the slots stack or pair up.
    <section
      aria-label={`Judges for Round ${pairing.roundNumber}, ${pairing.room ?? "room not set"}`}
      className="col-span-2 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-subgrid lg:gap-x-4 lg:gap-y-2"
    >
      <>
        {JUDGE_ASSIGNMENT_POSITIONS.map((position) => (
          <AssignmentSlot
            key={position}
            tournamentId={tournamentId}
            pairing={pairing}
            position={position}
            assignments={assignments.filter(
              ({ assignment }) => assignment.position === position
            )}
            eligibleJudges={eligibleJudgesByPosition[position]}
            value={
              eligibleJudgesByPosition[position].some(
                (judge) => judge.id === choices[position]
              )
                ? choices[position]
                : ""
            }
            busy={busy === position}
            locked={locked}
            notice={notice}
            onChange={(judgeId) =>
              setChoices((current) => ({ ...current, [position]: judgeId }))
            }
            onAssign={() => void assign(position)}
            onConfirm={openConfirmation}
          />
        ))}

        {invalidAssignments.length > 0 ? (
          <div className="col-span-full text-sm text-red-900">
            <p className="font-semibold">
              {invalidAssignments.length} assignment record
              {invalidAssignments.length === 1 ? " has" : "s have"} no position.
            </p>
            <ul className="mt-2 space-y-2">
              {invalidAssignments.map((item) => {
                const presentation = describeAdminJudgeAssignment(
                  item.judge,
                  item.assignment
                );
                return (
                  <li
                    key={item.assignment.id}
                    className="flex items-center justify-between gap-3"
                  >
                    <span>{item.judge.name}</span>
                    {presentation.canRemove ? (
                      <button
                        type="button"
                        onClick={(event) =>
                          openConfirmation(
                            { kind: "REMOVE_ASSIGNMENT", item },
                            event.currentTarget
                          )
                        }
                        disabled={locked}
                        className="min-h-10 rounded-md border border-red-700 px-3 py-1.5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-800"
                      >
                        Remove invalid assignment
                      </button>
                    ) : presentation.needsBallotReview ? (
                      <Link
                        href={`/ballot-review?tournamentId=${encodeURIComponent(tournamentId)}`}
                        className="font-semibold text-[#0727bd] underline underline-offset-4"
                      >
                        Open Ballot Review
                      </Link>
                    ) : (
                      <span className="text-xs font-medium text-neutral-700">
                        {presentation.label}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            {notice?.target === "slot:null" ? (
              <div className="mt-2">
                <OperationNotice notice={notice} />
              </div>
            ) : null}
          </div>
        ) : null}
      </>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          if (!busyRef.current) dismissConfirmation();
        }}
        className="m-auto w-[min(92vw,32rem)] rounded-md border border-black bg-white p-0 text-black shadow-2xl backdrop:bg-black/40"
      >
        {confirmation ? (
          <div className="p-6">
            <h2 id={titleId} className="text-2xl font-semibold">
              {confirmation.kind === "REMOVE_ASSIGNMENT"
                ? "Remove this assignment?"
                : "Reactivate this assignment?"}
            </h2>
            <p className="mt-3 text-sm leading-6 text-neutral-700">
              {confirmation.kind === "REMOVE_ASSIGNMENT"
                ? `${confirmation.item.judge.name} will no longer be assigned to this Pairing. This is allowed only before any Ballot activity and does not affect other positions.`
                : `${confirmation.item.judge.name} will regain this exact Pairing position. Existing Draft scores, comments, ownership, and revisions will remain unchanged. Other assignments will not be restored.`}
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button
                type="button"
                ref={cancelButton}
                onClick={dismissConfirmation}
                disabled={locked}
                className="min-h-11 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmAction()}
                disabled={locked}
                className={`min-h-11 rounded-md px-4 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:bg-neutral-500 ${
                  confirmation.kind === "REACTIVATE_ASSIGNMENT"
                    ? "bg-[#0727bd] hover:bg-[#061f94] focus-visible:outline-[#0727bd]"
                    : "bg-red-800 hover:bg-red-900 focus-visible:outline-red-800"
                }`}
              >
                {locked
                  ? "Working..."
                  : confirmation.kind === "REACTIVATE_ASSIGNMENT"
                    ? "Reactivate assignment"
                    : "Remove assignment"}
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </section>
  );
}
