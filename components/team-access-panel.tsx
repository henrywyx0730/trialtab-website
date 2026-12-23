"use client";

import { useEffect, useState, type FormEvent } from "react";

import {
  addTeamAccessAccount,
  loadTeamAccess,
  removeTeamAccessAccount,
  type TeamAccessAccount,
} from "@/lib/authorization/team-access-client";

export default function TeamAccessPanel({
  tournamentId,
  teamId,
  teamNumber,
  onAccessLost,
}: Readonly<{
  tournamentId: string;
  teamId: string;
  teamNumber: string;
  onAccessLost: (kind: "ANONYMOUS" | "FORBIDDEN") => void;
}>) {
  const [accounts, setAccounts] = useState<readonly TeamAccessAccount[] | null>(
    null
  );
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadTeamAccess(tournamentId, teamId).then((result) => {
      if (!active) return;
      if (result.kind === "SUCCESS") {
        setAccounts(result.data.accounts);
        setError(null);
      } else if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
        onAccessLost(result.kind);
      } else {
        setError(
          result.kind === "INVALID"
            ? (result.detail ?? result.error)
            : "Could not load Team Portal accounts."
        );
      }
    });
    return () => {
      active = false;
    };
  }, [tournamentId, teamId, onAccessLost]);

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim() || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await addTeamAccessAccount({
      tournamentId,
      teamId,
      email: email.trim(),
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setAccounts(result.data.accounts);
      setNotice(`Added Team Portal access for ${email.trim()}.`);
      setEmail("");
      setDisplayName("");
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      onAccessLost(result.kind);
      return;
    }
    setError(
      result.kind === "INVALID"
        ? (result.detail ?? result.error)
        : "Could not add Team Portal access."
    );
  }

  async function handleRemove(account: TeamAccessAccount) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await removeTeamAccessAccount({
      tournamentId,
      teamId,
      userId: account.userId,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setAccounts(result.data.accounts);
      setNotice(`Removed Team Portal access for ${account.email || account.userId}.`);
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      onAccessLost(result.kind);
      return;
    }
    setError(
      result.kind === "INVALID"
        ? (result.detail ?? result.error)
        : "Could not remove Team Portal access."
    );
  }

  return (
    <div className="mt-4 border-t border-neutral-200 pt-4">
      <p className="text-xs font-semibold text-neutral-600">
        Accounts with Team Portal access for Team {teamNumber}
      </p>

      {accounts === null && !error ? (
        <p role="status" className="mt-2 text-sm text-neutral-600">
          Loading Team Portal accounts...
        </p>
      ) : accounts && accounts.length === 0 ? (
        <p className="mt-2 text-sm text-neutral-600">
          No captain or student accounts assigned yet.
        </p>
      ) : accounts ? (
        <ul className="mt-2 divide-y divide-neutral-200 border-y border-neutral-200">
          {accounts.map((account) => (
            <li
              key={account.userId}
              className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"
            >
              <div className="min-w-0">
                <strong className="font-semibold text-black">
                  {account.displayName || account.email}
                </strong>
                {account.email && account.displayName !== account.email ? (
                  <span className="ml-2 break-all text-neutral-600">
                    {account.email}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRemove(account)}
                className="min-h-8 rounded-md border border-red-800 px-2.5 py-1 text-xs font-semibold text-red-800 hover:bg-red-50 disabled:opacity-50"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <form
        onSubmit={(event) => void handleAdd(event)}
        className="mt-3 flex flex-wrap items-end gap-2"
      >
        <label className="min-w-[14rem] flex-1 text-xs font-medium text-neutral-700">
          Captain / Student email
          <input
            type="email"
            required
            disabled={busy}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="captain@school.edu"
            className="mt-1 min-h-10 w-full rounded-md border border-neutral-400 bg-white px-3 py-1.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          />
        </label>
        <label className="min-w-[10rem] flex-[0.7] text-xs font-medium text-neutral-700">
          Display name (optional)
          <input
            type="text"
            disabled={busy}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="Alice Chen"
            className="mt-1 min-h-10 w-full rounded-md border border-neutral-400 bg-white px-3 py-1.5 text-sm text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          />
        </label>
        <button
          type="submit"
          disabled={busy || !email.trim()}
          className="min-h-10 rounded-md bg-black px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800 disabled:opacity-50"
        >
          {busy ? "Adding..." : "Add Team Access"}
        </button>
      </form>

      <p className="mt-2 text-xs text-neutral-500">
        No invitation email is required — once added, they sign in at /login using this email and can submit Round Rosters only for Team {teamNumber}.
      </p>

      {notice ? (
        <p role="status" className="mt-2 text-xs font-semibold text-emerald-800">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-xs font-semibold text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
