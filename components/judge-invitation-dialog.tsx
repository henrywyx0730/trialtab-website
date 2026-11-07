"use client";

import { useEffect, useId, useRef, useState } from "react";

import {
  JUDGE_EMAIL_MAX_LENGTH,
  JUDGE_NAME_MAX_LENGTH,
  validateJudgeInvitation,
  type JudgeInvitationErrors,
} from "@/lib/authorization/admin-judges-presentation";

export type JudgeInvitationTarget =
  | Readonly<{ kind: "NEW" }>
  | Readonly<{ kind: "EXISTING"; judgeName: string; initialEmail: string }>;

export type JudgeInvitationValues = Readonly<{ name: string; email: string }>;

const fieldClass =
  "mt-2 min-h-11 w-full rounded-md border bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100";

// A focused, modal invitation interaction. The parent owns the request and
// remounts this component (via `key`) for each new invitation so field state
// never leaks between Judges.
export default function JudgeInvitationDialog({
  open,
  target,
  tournamentName,
  submitting,
  serverError,
  onSubmit,
  onClose,
}: Readonly<{
  open: boolean;
  target: JudgeInvitationTarget;
  tournamentName: string;
  submitting: boolean;
  serverError: string | null;
  onSubmit: (values: JudgeInvitationValues) => void;
  onClose: () => void;
}>) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(
    target.kind === "EXISTING" ? target.initialEmail : ""
  );
  const [errors, setErrors] = useState<JudgeInvitationErrors>({});
  const id = useId();
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  const nameErrorId = `${id}-name-error`;
  const emailHintId = `${id}-email-hint`;
  const emailErrorId = `${id}-email-error`;
  const newJudge = target.kind === "NEW";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() =>
        (newJudge ? nameInput : emailInput).current?.focus()
      );
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, newJudge]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const nextErrors = validateJudgeInvitation({
      name,
      email,
      requireName: newJudge,
    });
    setErrors(nextErrors);
    if (nextErrors.name) {
      nameInput.current?.focus();
      return;
    }
    if (nextErrors.email) {
      emailInput.current?.focus();
      return;
    }
    onSubmit({ name: name.trim(), email: email.trim() });
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting) onClose();
      }}
      className="m-auto w-[min(92vw,34rem)] rounded-md border border-black bg-white p-0 text-black shadow-2xl backdrop:bg-black/40"
    >
      <form noValidate onSubmit={submit} className="p-6">
        <h2 id={titleId} className="text-2xl font-semibold">
          {newJudge ? "Invite Judge" : `Invite ${target.judgeName}`}
        </h2>
        <p id={descriptionId} className="mt-2 text-sm leading-6 text-neutral-700">
          TrialTab emails an activation link for{" "}
          <span className="font-semibold">{tournamentName}</span>. The Judge
          must verify this email address before claiming access.
        </p>

        {serverError ? (
          <p
            role="alert"
            className="mt-4 border-l-4 border-red-700 bg-red-50 px-3 py-2 text-sm leading-5 text-red-900"
          >
            {serverError}
          </p>
        ) : null}

        <div className="mt-5 space-y-4">
          {newJudge ? (
            <div>
              <label htmlFor={`${id}-name`} className="block text-sm font-medium">
                Judge name
              </label>
              <input
                ref={nameInput}
                id={`${id}-name`}
                name="judgeName"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={JUDGE_NAME_MAX_LENGTH}
                autoComplete="off"
                disabled={submitting}
                aria-invalid={errors.name ? true : undefined}
                aria-describedby={errors.name ? nameErrorId : undefined}
                className={`${fieldClass} ${errors.name ? "border-red-700" : "border-neutral-400"}`}
              />
              {errors.name ? (
                <p id={nameErrorId} className="mt-2 text-sm font-medium text-red-800">
                  {errors.name}
                </p>
              ) : null}
            </div>
          ) : null}
          <div>
            <label htmlFor={`${id}-email`} className="block text-sm font-medium">
              Email address
            </label>
            <input
              ref={emailInput}
              id={`${id}-email`}
              name="judgeEmail"
              type="email"
              inputMode="email"
              spellCheck={false}
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              maxLength={JUDGE_EMAIL_MAX_LENGTH}
              disabled={submitting}
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={
                errors.email ? `${emailErrorId} ${emailHintId}` : emailHintId
              }
              className={`${fieldClass} ${errors.email ? "border-red-700" : "border-neutral-400"}`}
            />
            {errors.email ? (
              <p id={emailErrorId} className="mt-2 text-sm font-medium text-red-800">
                {errors.email}
              </p>
            ) : null}
            <p id={emailHintId} className="mt-2 text-xs leading-5 text-neutral-600">
              The invitation can only be claimed by an account that verifies
              this address.
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="min-h-11 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:text-neutral-400"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting || undefined}
            className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2 text-sm font-semibold text-white hover:bg-[#061f94] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-wait disabled:bg-neutral-500"
          >
            {submitting ? "Sending invitation..." : "Send invitation"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
