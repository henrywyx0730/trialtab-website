"use client";

import { useId, useState, type FormEvent } from "react";

import {
  MINIMUM_COMPARISON_PASSPHRASE_LENGTH,
  downloadSnapshot,
  requestReconciliationSnapshot,
} from "@/lib/reconciliation/reconciliation-client";

type Notice = Readonly<{ kind: "SUCCESS" | "ERROR"; text: string }>;

// Official-side export for Scoring Reconciliation. It reads the authorized
// tournament and downloads a file; it never changes Official records.
export default function ReconciliationSnapshotExport({
  tournamentId,
}: Readonly<{ tournamentId: string }>) {
  const [passphrase, setPassphrase] = useState("");
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const passphraseId = useId();

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working || !tournamentId) return;
    if (passphrase.trim().length < MINIMUM_COMPARISON_PASSPHRASE_LENGTH) {
      setNotice({
        kind: "ERROR",
        text: `Enter a comparison passphrase of at least ${MINIMUM_COMPARISON_PASSPHRASE_LENGTH} characters.`,
      });
      return;
    }
    setWorking(true);
    setNotice(null);
    const result = await requestReconciliationSnapshot({ tournamentId, passphrase });
    setWorking(false);
    if (result.kind !== "SUCCESS") {
      setNotice({
        kind: "ERROR",
        text:
          result.kind === "ANONYMOUS"
            ? "Your Session ended. Sign in again to continue."
            : result.kind === "FORBIDDEN"
              ? "Your ADMIN access to this tournament has changed."
              : result.kind === "BLOCKED"
                ? "This tournament uses a ranking configuration that cannot be reconciled."
                : "TrialTab could not create the snapshot. Try again.",
      });
      return;
    }
    downloadSnapshot(result.snapshot);
    setPassphrase("");
    setNotice({ kind: "SUCCESS", text: "Downloaded the reconciliation snapshot." });
  }

  return (
    <section className="border-t border-neutral-300 pt-6" aria-labelledby={`${passphraseId}-title`}>
      <h2 id={`${passphraseId}-title`} className="text-lg font-semibold text-black">
        Reconciliation snapshot
      </h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-neutral-700">
        Download a read-only file of this tournament&apos;s Ballots, scores, and standings to compare
        in Beta Testing. Comment text is not included; comments are fingerprinted with the passphrase
        below. Official Scoring remains the authoritative record. The file is not signed, so anyone
        comparing it must obtain it directly from you. Store it securely and delete it afterwards.
      </p>
      <form onSubmit={(event) => void download(event)} className="mt-4 flex flex-col gap-3 md:flex-row md:items-end">
        <div className="md:w-96">
          <label htmlFor={passphraseId} className="block text-sm font-medium text-black">
            Comparison passphrase
          </label>
          <input
            id={passphraseId}
            type="password"
            autoComplete="off"
            minLength={MINIMUM_COMPARISON_PASSPHRASE_LENGTH}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
          />
        </div>
        <button
          type="submit"
          disabled={working || !tournamentId}
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-black bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400"
        >
          {working ? "Preparing snapshot..." : "Download reconciliation snapshot"}
        </button>
      </form>
      {notice ? (
        <p
          className={`mt-3 text-sm font-medium ${notice.kind === "ERROR" ? "text-red-800" : "text-black"}`}
          role={notice.kind === "ERROR" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
    </section>
  );
}
