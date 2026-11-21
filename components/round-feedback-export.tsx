"use client";

import { useId, useState } from "react";

import { caseSideLabel } from "@/lib/case-sides";
import { authenticatedMutationFetch } from "@/lib/identity/authenticated-fetch";

type TeamSummary = Readonly<{ id: string; teamNumber: string; name: string | null }>;

type Preview = Readonly<{
  roundLabel: string;
  archiveName: string;
  eligibleBallots: number;
  documentCount: number;
  teamArchiveCount: number;
  files: readonly string[];
  skipped: readonly Readonly<{ pairingLabel: string; judgeName: string | null; reason: string }>[];
  generalComments: readonly Readonly<{
    ballotId: string;
    judgeName: string;
    pairingLabel: string;
    prosecutionTeam: TeamSummary;
    defenseTeam: TeamSummary;
    text: string;
  }>[];
}>;

type Side = "P" | "D";
type Notice = Readonly<{ kind: "SUCCESS" | "ERROR"; text: string }>;

function errorText(code: string | null, status: number) {
  if (code === "NO_ELIGIBLE_BALLOTS") return "This round has no submitted Ballots to export.";
  if (code === "STALE_REVIEW") return "Ballots changed since your review. Review the round again before exporting.";
  if (status === 401 || status === 403) return "Your ADMIN access to this tournament has changed. Sign in again.";
  if (status === 400) return "Choose a valid round.";
  return "TrialTab could not prepare the feedback export. Try again.";
}

async function readCode(response: Response) {
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}

// ADMIN batch export: every submitted Ballot of one round, one score-free PDF
// per Judge × recipient team, downloaded as a single ZIP. General Comments
// are included for both teams by default; the ADMIN can exclude them per Ballot
// and per recipient team after review.
export default function RoundFeedbackExport(props: Readonly<{
  tournamentId: string;
  roundNumbers: readonly number[];
}>) {
  const id = useId();
  const [round, setRound] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewKey, setPreviewKey] = useState("");
  const [state, setState] = useState<"IDLE" | "LOADING" | "DOWNLOADING">("IDLE");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [approvals, setApprovals] = useState<Readonly<Record<string, readonly Side[]>>>({});

  const currentKey = `${props.tournamentId}:${round}`;
  const shown = preview && previewKey === currentKey ? preview : null;

  async function review() {
    if (!round) return;
    setState("LOADING");
    setNotice(null);
    setApprovals({});
    const key = currentKey;
    try {
      const response = await fetch(
        `/api/feedback/round?tournamentId=${encodeURIComponent(props.tournamentId)}&round=${encodeURIComponent(round)}`,
        { cache: "no-store", credentials: "same-origin" }
      );
      if (!response.ok) {
        setPreview(null);
        setNotice({ kind: "ERROR", text: errorText(await readCode(response), response.status) });
        return;
      }
      const loaded = (await response.json()) as Preview;
      setPreview(loaded);
      // General Comments are included for both teams by default; the ADMIN
      // unchecks a team to exclude them from that team's PDF.
      setApprovals(
        Object.fromEntries(loaded.generalComments.map((item) => [item.ballotId, ["P", "D"] as const]))
      );
      setPreviewKey(key);
    } catch {
      setNotice({ kind: "ERROR", text: errorText(null, 0) });
    } finally {
      setState("IDLE");
    }
  }

  function toggleApproval(ballotId: string, side: Side, checked: boolean) {
    setApprovals((current) => {
      const sides = new Set(current[ballotId] ?? []);
      if (checked) sides.add(side);
      else sides.delete(side);
      return { ...current, [ballotId]: [...sides] };
    });
  }

  async function download() {
    if (!shown) return;
    setState("DOWNLOADING");
    setNotice(null);
    try {
      const response = await authenticatedMutationFetch("/api/feedback/round", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tournamentId: props.tournamentId,
          roundNumber: Number(round),
          generalComments: Object.entries(approvals)
            .filter(([, sides]) => sides.length > 0)
            .map(([ballotId, sides]) => ({ ballotId, sides })),
        }),
      });
      if (!response.ok) {
        setNotice({ kind: "ERROR", text: errorText(await readCode(response), response.status) });
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = shown.archiveName;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setNotice({
        kind: "SUCCESS",
        text: `Downloaded ${shown.archiveName} (${shown.documentCount} feedback PDFs in ${shown.teamArchiveCount} team ${shown.teamArchiveCount === 1 ? "ZIP" : "ZIPs"}).`,
      });
    } catch {
      setNotice({ kind: "ERROR", text: errorText(null, 0) });
    } finally {
      setState("IDLE");
    }
  }

  const approvedCount = Object.values(approvals).reduce((sum, sides) => sum + sides.length, 0);

  return (
    <section
      className="rounded-2xl border border-neutral-300 bg-white p-5 sm:p-6"
      aria-labelledby={`${id}-title`}
      data-round-feedback-export=""
    >
      <h2 id={`${id}-title`} className="text-xl font-semibold">Export Round Feedback</h2>
      <p className="mt-1 text-sm text-neutral-700">
        Download every submitted Ballot&apos;s written feedback for a round as one ZIP containing a
        separate ZIP for each team, with only that team&apos;s PDFs (one per Judge). Scores, totals,
        results, and Individual Awards are never included.
      </p>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <label htmlFor={`${id}-round`} className="block text-sm font-medium sm:w-56">
          Round
          <select
            id={`${id}-round`}
            value={round}
            onChange={(event) => {
              setRound(event.target.value);
              setNotice(null);
            }}
            className="mt-1 min-h-11 w-full rounded-xl border border-neutral-400 bg-white px-3"
          >
            <option value="">Choose round</option>
            {props.roundNumbers.map((value) => (
              <option key={value} value={value}>
                Round {value}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void review()}
          disabled={!round || state !== "IDLE"}
          className="min-h-11 rounded-xl border border-black px-5 font-medium hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
        >
          {state === "LOADING" ? "Reviewing…" : "Review Round"}
        </button>
      </div>

      {shown ? (
        <div className="mt-5 space-y-4" data-round-feedback-review="">
          <p className="text-sm font-medium" data-round-feedback-summary="">
            {shown.roundLabel}: {shown.eligibleBallots} submitted{" "}
            {shown.eligibleBallots === 1 ? "Ballot" : "Ballots"} → {shown.documentCount} feedback PDFs in{" "}
            {shown.teamArchiveCount} team {shown.teamArchiveCount === 1 ? "ZIP" : "ZIPs"}
          </p>
          {shown.skipped.length > 0 ? (
            <div>
              <p className="text-sm font-semibold">Not included</p>
              <ul className="mt-1 list-disc pl-5 text-sm text-neutral-700" data-round-feedback-skipped="">
                {shown.skipped.map((item, index) => (
                  <li key={`${item.pairingLabel}:${item.judgeName}:${index}`}>
                    {item.pairingLabel}
                    {item.judgeName ? ` · ${item.judgeName}` : ""} — {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {shown.generalComments.length > 0 ? (
            <fieldset className="space-y-3" data-round-feedback-general="">
              <legend className="text-sm font-semibold">General Comments (included for both teams unless excluded)</legend>
              <p className="text-xs text-neutral-600">
                General Comments may discuss both teams. Read each one and uncheck any team that should
                not receive it.
              </p>
              {shown.generalComments.map((item) => (
                <div key={item.ballotId} className="rounded-lg border border-neutral-200 p-3" data-general-review={item.ballotId}>
                  <p className="text-sm font-medium">
                    {item.pairingLabel} · Judge {item.judgeName}
                  </p>
                  <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm">{item.text}</p>
                  <div className="mt-2 flex flex-wrap gap-4 text-sm">
                    {(["P", "D"] as const).map((side) => {
                      const team = side === "P" ? item.prosecutionTeam : item.defenseTeam;
                      return (
                        <label key={side} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            checked={approvals[item.ballotId]?.includes(side) ?? false}
                            onChange={(event) => toggleApproval(item.ballotId, side, event.target.checked)}
                          />
                          Include for {caseSideLabel(side).full} · Team {team.teamNumber}
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </fieldset>
          ) : null}

          {shown.documentCount > 0 ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={() => void download()}
                disabled={state !== "IDLE"}
                className="min-h-11 rounded-xl bg-black px-5 font-medium text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:opacity-50"
              >
                {state === "DOWNLOADING" ? "Preparing ZIP…" : "Download ZIP"}
              </button>
              <p className="text-xs text-neutral-600">
                {shown.archiveName} · General Comments included for {approvedCount}{" "}
                {approvedCount === 1 ? "recipient" : "recipients"}
              </p>
            </div>
          ) : (
            <p className="text-sm font-medium" role="status">
              No submitted Ballots in this round yet. Nothing to export.
            </p>
          )}
        </div>
      ) : null}

      {notice ? (
        <p
          role={notice.kind === "ERROR" ? "alert" : "status"}
          className={`mt-4 border-l-4 pl-3 text-sm font-medium ${
            notice.kind === "ERROR" ? "border-red-700 text-red-800" : "border-[#0727bd] text-[#0727bd]"
          }`}
        >
          {notice.text}
        </p>
      ) : null}
    </section>
  );
}
