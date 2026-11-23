"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";

import {
  passwordProblemMessage,
  saveAccountPassword,
  type PasswordChangeResult,
} from "@/lib/identity/password-entry-client";

const inputClass =
  "mt-2 w-full rounded-md border border-neutral-400 bg-white px-3 py-3 text-base outline-none focus:border-black focus:ring-2 focus:ring-black/15 disabled:bg-neutral-100";
const primaryButtonClass =
  "w-full rounded-md bg-black px-4 py-3 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";

function failureMessage(result: Exclude<PasswordChangeResult, { kind: "SAVED" }>) {
  switch (result.kind) {
    case "REJECTED":
      return passwordProblemMessage(result.reason);
    case "INVALID_CURRENT_PASSWORD":
      return "Your current password is incorrect.";
    case "REAUTHENTICATION_REQUIRED":
      return "For your security, confirm it's you with an email code first.";
    case "AUTHENTICATION_REQUIRED":
      return "Your session ended. Sign in again to set a password.";
    case "RATE_LIMITED":
      return "Too many attempts. Please wait a few minutes and try again.";
    case "UNAVAILABLE":
      return "TrialTab could not save your password. Check your connection and try again.";
  }
}

// Sets or changes the signed-in account's password. The server decides whether the current
// password or a recent sign-in is required; this form only collects input.
export default function PasswordSetupForm({
  requireCurrentPassword,
  submitLabel,
  onSaved,
  onReauthenticationRequired,
  secondaryAction,
}: Readonly<{
  requireCurrentPassword: boolean;
  submitLabel: string;
  onSaved: () => void;
  onReauthenticationRequired?: () => void;
  secondaryAction?: ReactNode;
}>) {
  const id = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError("");
    if ([...newPassword.normalize("NFKC")].length < 12) {
      setError(passwordProblemMessage("TOO_SHORT"));
      return;
    }
    if (newPassword !== confirmation) {
      setError("The passwords don't match.");
      return;
    }
    setSaving(true);
    const result = await saveAccountPassword({
      newPassword,
      currentPassword: requireCurrentPassword ? currentPassword : undefined,
    });
    setSaving(false);
    if (result.kind === "SAVED") {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmation("");
      onSaved();
      return;
    }
    if (result.kind === "REAUTHENTICATION_REQUIRED" && onReauthenticationRequired) {
      onReauthenticationRequired();
      return;
    }
    setError(failureMessage(result));
  }

  const type = visible ? "text" : "password";
  return (
    <form onSubmit={submit} noValidate>
      {requireCurrentPassword ? (
        <>
          <label htmlFor={`${id}-current`} className="mt-6 block text-sm font-semibold">
            Current password
          </label>
          <input
            id={`${id}-current`}
            type={type}
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            disabled={saving}
            className={inputClass}
          />
        </>
      ) : null}
      <label htmlFor={`${id}-new`} className="mt-6 block text-sm font-semibold">
        New password
      </label>
      <input
        id={`${id}-new`}
        type={type}
        autoComplete="new-password"
        required
        minLength={8}
        maxLength={128}
        aria-describedby={`${id}-hint`}
        value={newPassword}
        onChange={(event) => setNewPassword(event.target.value)}
        disabled={saving}
        className={inputClass}
      />
      <p id={`${id}-hint`} className="mt-2 text-sm leading-6 text-neutral-600">
        At least 8 characters. A short phrase is easy to remember and hard to guess.
      </p>
      <label htmlFor={`${id}-confirm`} className="mt-5 block text-sm font-semibold">
        Confirm new password
      </label>
      <input
        id={`${id}-confirm`}
        type={type}
        autoComplete="new-password"
        required
        value={confirmation}
        onChange={(event) => setConfirmation(event.target.value)}
        disabled={saving}
        className={inputClass}
      />
      <label className="mt-4 inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={visible}
          onChange={(event) => setVisible(event.target.checked)}
          className="h-4 w-4 accent-black"
        />
        Show passwords
      </label>
      {error ? (
        <p role="alert" className="mt-4 border-l-2 border-red-700 bg-red-50 px-4 py-3 text-sm leading-6 text-red-800">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={saving} className={`mt-5 ${primaryButtonClass}`}>
        {saving ? "Saving password..." : submitLabel}
      </button>
      {secondaryAction ? <div className="mt-4 text-center">{secondaryAction}</div> : null}
    </form>
  );
}
