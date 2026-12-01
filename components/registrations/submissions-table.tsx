"use client";

import { useMemo, useState } from "react";

import { formatStructuredEnglishScoreLabel } from "@/lib/registration/english-level";
import type { CodeBasedRegistrationRecord } from "@/lib/registration/team-formation";

function SubmissionRow({
  record,
  fullTeamLabel,
  locked,
  busy,
  onSaveOverride,
  onDelete,
}: Readonly<{
  record: CodeBasedRegistrationRecord;
  fullTeamLabel: string | null;
  locked: boolean;
  busy: boolean;
  onSaveOverride: (submissionId: string, override: number | null) => Promise<void>;
  onDelete: (record: CodeBasedRegistrationRecord) => Promise<void>;
}>) {
  const [overrideInput, setOverrideInput] = useState(
    record.englishScoreOverride === null ? "" : String(record.englishScoreOverride)
  );
  const [copiedWechat, setCopiedWechat] = useState(false);

  async function handleCopyWechat() {
    if (!record.wechatId) return;
    try {
      await navigator.clipboard.writeText(record.wechatId);
      setCopiedWechat(true);
      window.setTimeout(() => setCopiedWechat(false), 2000);
    } catch {
      setCopiedWechat(false);
    }
  }

  const scoreLabel = formatStructuredEnglishScoreLabel(
    record.englishScoreType,
    record.englishScoreRaw
  );
  const effectiveScore =
    record.englishScoreOverride ?? record.englishScoreNormalized;

  function handleSaveOverride() {
    const trimmed = overrideInput.trim();
    if (!trimmed) {
      void onSaveOverride(record.id, null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 100) return;
    void onSaveOverride(record.id, parsed);
  }

  return (
    <tr className="border-b border-neutral-200 align-top text-sm">
      <td className="py-3 pr-3">
        <div className="font-semibold">
          {record.englishName} ({record.chineseName})
        </div>
        {record.certificateName ? (
          <div className="text-xs text-neutral-700">
            Cert: {record.certificateName}
            {record.gender ? ` · ${record.gender}` : ""}
            {record.graduationYear ? ` · Class of ${record.graduationYear}` : ""}
          </div>
        ) : null}
        <div className="break-all text-xs text-neutral-600">
          {record.displayEmail}
        </div>
      </td>
      <td className="py-3 pr-3">
        {record.registrationType === "FULL_TEAM" ? (
          <span className="font-semibold">{fullTeamLabel ?? "Full Team"}</span>
        ) : (
          <span className="font-medium text-[#0727bd]">Free Agent</span>
        )}
      </td>
      <td className="py-3 pr-3 text-neutral-700">
        {record.preferredRole ?? "—"}
      </td>
      <td className="py-3 pr-3 text-xs text-neutral-700">
        {record.school ? <div>{record.school}</div> : null}
        {record.phone ? <div>Tel: {record.phone}</div> : null}
        {record.wechatId ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span>WeChat: {record.wechatId}</span>
            <button
              type="button"
              onClick={() => void handleCopyWechat()}
              className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                copiedWechat
                  ? "border-emerald-700 bg-emerald-50 text-emerald-900"
                  : "border-neutral-400 bg-white text-black hover:bg-neutral-100"
              }`}
            >
              {copiedWechat ? "Copied ✓" : "Copy"}
            </button>
          </div>
        ) : null}
        {record.parentPhone ? <div>Parent: {record.parentPhone}</div> : null}
        {record.counselorSupport ? (
          <div>Counselor: {record.counselorSupport}</div>
        ) : null}
        {!record.school && !record.wechatId && !record.phone ? "—" : null}
      </td>
      <td className="py-3 pr-3">
        <div className="space-y-1.5">
          <div className="text-xs text-neutral-700">
            {scoreLabel ?? "—"} →{" "}
            <strong>{effectiveScore ?? "Needs review"}</strong>/100
            {record.englishScoreOverride !== null ? " (override)" : ""}
          </div>
          {!locked ? (
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={0}
                max={100}
                disabled={busy}
                value={overrideInput}
                onChange={(event) => setOverrideInput(event.target.value)}
                placeholder="0-100"
                aria-label={`English score override for ${record.englishName}`}
                className="w-20 rounded border border-neutral-400 px-2 py-1 text-xs"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveOverride}
                className="rounded border border-black px-2 py-1 text-xs font-semibold hover:bg-neutral-100 disabled:opacity-50"
              >
                Set
              </button>
            </div>
          ) : null}
        </div>
      </td>
      <td className="py-3 text-right">
        {!locked ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void onDelete(record)}
            className="text-xs font-semibold text-red-800 underline hover:text-red-950 disabled:opacity-50"
          >
            Remove
          </button>
        ) : (
          <span className="text-xs text-neutral-500">Synced</span>
        )}
      </td>
    </tr>
  );
}

export default function SubmissionsTable({
  submissions,
  fullTeamLabelByGroupKey,
  locked,
  busy,
  onSaveOverride,
  onDelete,
}: Readonly<{
  submissions: readonly CodeBasedRegistrationRecord[];
  fullTeamLabelByGroupKey: ReadonlyMap<string, string>;
  locked: boolean;
  busy: boolean;
  onSaveOverride: (submissionId: string, override: number | null) => Promise<void>;
  onDelete: (record: CodeBasedRegistrationRecord) => Promise<void>;
}>) {
  const [searchQuery, setSearchQuery] = useState("");

  const filteredSubmissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return submissions;
    return submissions.filter((item) =>
      [
        item.englishName,
        item.chineseName,
        item.displayEmail,
        item.school ?? "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(q)
    );
  }, [submissions, searchQuery]);

  return (
    <section className="mt-10" aria-labelledby="submissions-heading">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-black pb-3">
        <h2 id="submissions-heading" className="text-2xl font-semibold">
          All Submissions ({submissions.length})
        </h2>
        <label className="block text-sm font-medium">
          Search
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Name, email, school"
            className="mt-1 min-h-10 w-64 rounded-md border border-neutral-400 px-3 py-1.5 text-sm"
          />
        </label>
      </div>

      {filteredSubmissions.length === 0 ? (
        <p className="py-8 text-sm text-neutral-600">
          No matching registration submissions.
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[46rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-neutral-400 text-xs text-neutral-600">
                <th className="py-2 pr-3">Participant</th>
                <th className="py-2 pr-3">Pool</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">School / WeChat</th>
                <th className="py-2 pr-3">English Level</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredSubmissions.map((record) => (
                <SubmissionRow
                  key={`${record.id}:${record.englishScoreOverride ?? "none"}`}
                  record={record}
                  fullTeamLabel={
                    record.teamJoinCode
                      ? (fullTeamLabelByGroupKey.get(record.teamJoinCode) ?? null)
                      : null
                  }
                  locked={locked}
                  busy={busy}
                  onSaveOverride={onSaveOverride}
                  onDelete={onDelete}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
