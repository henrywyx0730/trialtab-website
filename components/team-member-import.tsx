"use client";

import { useId, useMemo, useRef, useState, type ChangeEvent } from "react";

import {
  applyRosterImport,
  previewRosterImport,
  type ImportPreview,
  type ImportSummary,
  type RosterFailure,
} from "@/lib/authorization/admin-team-roster-client";
import { readRosterFile, rosterFileProblemMessage } from "@/lib/teams/roster-workbook";
import {
  importDisplayName,
  IMPORT_NAME_FORMATS,
  type ImportNameFormat,
  type ImportPlanRow,
  type ImportRowStatus,
  type ImportSourceRow,
} from "@/lib/teams/team-roster";

const FORMAT_LABELS: Record<ImportNameFormat, string> = {
  ENGLISH_WITH_CHINESE: "English (中文) — both names",
  ENGLISH: "English certificate name only",
  CHINESE: "Chinese name only",
};

const STATUS: Record<ImportRowStatus, Readonly<{ label: string; tone: string }>> = {
  NEW: { label: "New", tone: "text-[#0727bd]" },
  UNCHANGED: { label: "Already registered", tone: "text-neutral-600" },
  UPDATE_AVAILABLE: { label: "Matches existing", tone: "text-amber-900" },
  DUPLICATE_IN_FILE: { label: "Duplicate in file", tone: "text-neutral-600" },
  CONFLICT: { label: "Conflict", tone: "text-red-800" },
  UNKNOWN_TEAM: { label: "Unknown team", tone: "text-red-800" },
  INVALID: { label: "Invalid", tone: "text-red-800" },
};

const smallButton =
  "min-h-11 rounded-md px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-60";

type Loaded = Readonly<{
  fileName: string;
  sheetName: string;
  columns: Readonly<Record<string, string>>;
  ignoredColumns: readonly string[];
  blankRows: number;
  rows: readonly ImportSourceRow[];
}>;

function previewFailure(result: Exclude<RosterFailure, { kind: "ANONYMOUS" | "FORBIDDEN" }>) {
  if (result.kind === "INVALID" && result.error === "PLAN_CHANGED") {
    return "The roster or file changed since the preview. Review the new preview before importing.";
  }
  if (result.kind === "INVALID" && result.error === "PAYLOAD_TOO_LARGE") return "The file has too many rows to import at once.";
  if (result.kind === "INVALID") return "TrialTab could not accept these rows. Check the file and try again.";
  return "TrialTab could not reach the server. Try again.";
}

// Imports participants (TeamMembers) for existing Teams from the organizer's registration file.
// Nothing is written until the ADMIN reviews the preview and selects Import; Teams are never
// created, and existing participants change only for rows the ADMIN explicitly confirms.
export default function TeamMemberImport({
  tournamentId,
  onImported,
  onAccessLost,
  onClose,
}: Readonly<{
  tournamentId: string;
  onImported: (summary: ImportSummary) => Promise<void>;
  onAccessLost: (kind: "ANONYMOUS" | "FORBIDDEN") => void;
  onClose: () => void;
}>) {
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [format, setFormat] = useState<ImportNameFormat>("ENGLISH_WITH_CHINESE");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [confirmed, setConfirmed] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState<"" | "READING" | "PREVIEWING" | "IMPORTING">("");
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  async function requestPreview(rows: readonly ImportSourceRow[], nameFormat: ImportNameFormat) {
    setBusy("PREVIEWING");
    setError("");
    setConfirmed(new Set());
    const result = await previewRosterImport({ tournamentId, format: nameFormat, rows });
    setBusy("");
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      onAccessLost(result.kind);
      return;
    }
    if (result.kind !== "SUCCESS") {
      setPreview(null);
      setError(previewFailure(result));
      return;
    }
    setPreview(result.preview);
  }

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy("READING");
    setError("");
    setPreview(null);
    setSummary(null);
    setLoaded(null);
    try {
      // SheetJS is loaded only when a file is chosen, keeping it out of the page bundle.
      const xlsx = await import("xlsx");
      const parsed = readRosterFile(xlsx, await file.arrayBuffer(), file.name);
      if (!parsed.ok) {
        setBusy("");
        setError(rosterFileProblemMessage(parsed.problem, parsed.detail));
        return;
      }
      const next = {
        fileName: file.name,
        sheetName: parsed.sheetName,
        columns: parsed.columns as Readonly<Record<string, string>>,
        ignoredColumns: parsed.ignoredColumns,
        blankRows: parsed.blankRows,
        rows: parsed.rows,
      };
      setLoaded(next);
      await requestPreview(next.rows, format);
    } catch {
      setBusy("");
      setError("TrialTab could not read this file. Use an .xlsx workbook or a UTF-8 CSV.");
    }
  }

  async function runImport() {
    if (!loaded || !preview || busy) return;
    setBusy("IMPORTING");
    setError("");
    const result = await applyRosterImport({
      tournamentId,
      format,
      rows: loaded.rows,
      digest: preview.digest,
      confirmUpdates: [...confirmed],
    });
    setBusy("");
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      onAccessLost(result.kind);
      return;
    }
    if (result.kind !== "SUCCESS") {
      setError(previewFailure(result));
      if (result.kind === "INVALID" && result.error === "PLAN_CHANGED") await requestPreview(loaded.rows, format);
      return;
    }
    setSummary(result.summary);
    setPreview(null);
    await onImported(result.summary);
  }

  const groups = useMemo(() => {
    if (!preview) return [];
    const byTeam = new Map<string, ImportPlanRow[]>();
    for (const row of preview.rows) {
      const key = row.teamId ? `Team ${row.teamNumber}` : "Rows without a valid team";
      byTeam.set(key, [...(byTeam.get(key) ?? []), row]);
    }
    return [...byTeam.entries()].sort(([a], [b]) => {
      if (a.startsWith("Rows")) return 1;
      if (b.startsWith("Rows")) return -1;
      return Number(a.slice(5)) - Number(b.slice(5)) || a.localeCompare(b);
    });
  }, [preview]);

  const toCreate = preview?.counts.NEW ?? 0;
  const toUpdate = confirmed.size;
  const blocked = preview ? preview.counts.CONFLICT + preview.counts.UNKNOWN_TEAM + preview.counts.INVALID : 0;

  return (
    <section
      id="import-members-panel"
      aria-labelledby={`${id}-heading`}
      className="border-b border-neutral-300 bg-neutral-50 px-4 py-6 sm:px-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={`${id}-heading`} className="text-lg font-semibold">
            Import participants
          </h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-neutral-600">
            Upload the organizer&rsquo;s registration workbook (.xlsx) or a CSV with a team column
            (队伍 / Team) and name columns (中文名, 证书姓名 or Name). Rows are matched to existing
            teams only: 一队, 1队 and Team 1 all mean Team 1. Nothing is saved until you select
            Import.
          </p>
        </div>
        <button type="button" onClick={onClose} className={`${smallButton} border border-neutral-400 bg-white hover:bg-neutral-100`}>
          Close
        </button>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(14rem,0.8fr)] sm:items-end">
        <label className="block text-sm font-medium">
          Registration file
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={(event) => void chooseFile(event)}
            disabled={busy !== ""}
            className="mt-2 block w-full text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:border-black file:bg-white file:px-4 file:text-sm file:font-semibold"
          />
        </label>
        <label className="block text-sm font-medium">
          Stored participant name
          <select
            value={format}
            disabled={busy !== ""}
            onChange={(event) => {
              const next = event.target.value as ImportNameFormat;
              setFormat(next);
              if (loaded) void requestPreview(loaded.rows, next);
            }}
            className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
          >
            {IMPORT_NAME_FORMATS.map((value) => (
              <option key={value} value={value}>
                {FORMAT_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="mt-2 text-xs text-neutral-600">
        Example: {importDisplayName(format, "Alex Chen", "陈同学")}. Paper Ballot award lists show this
        name exactly. Roles and sides are imported only from a role/side column; otherwise they stay
        unspecified.
      </p>

      <div aria-live="polite" className="mt-3 text-sm">
        {busy === "READING" ? <p role="status">Reading file...</p> : null}
        {busy === "PREVIEWING" ? <p role="status">Checking rows against the current roster...</p> : null}
        {busy === "IMPORTING" ? <p role="status">Importing...</p> : null}
        {error ? (
          <p role="alert" className="font-medium text-red-700">
            {error}
          </p>
        ) : null}
        {summary ? (
          <p className="font-medium text-[#0727bd]">
            Import complete: {summary.created} created, {summary.updated} updated, {summary.unchanged} already
            registered, {summary.skipped} skipped, {summary.conflicts} conflicts not imported.
          </p>
        ) : null}
      </div>

      {loaded && preview ? (
        <div className="mt-4">
          <p className="text-sm text-neutral-700">
            <span className="font-semibold">{loaded.fileName}</span> · sheet {loaded.sheetName} ·{" "}
            {loaded.rows.length} participant rows · {loaded.blankRows} blank rows skipped
          </p>
          <p className="mt-1 text-xs text-neutral-600">
            Columns used: {Object.values(loaded.columns).join(", ")}
            {loaded.ignoredColumns.length > 0 ? ` · Not imported: ${loaded.ignoredColumns.join(", ")}` : ""}
          </p>
          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {(Object.keys(STATUS) as ImportRowStatus[]).map((status) =>
              preview.counts[status] > 0 ? (
                <div key={status} className="flex gap-1.5">
                  <dt className={STATUS[status].tone}>{STATUS[status].label}</dt>
                  <dd className="font-semibold">{preview.counts[status]}</dd>
                </div>
              ) : null
            )}
          </dl>

          <div className="mt-4 space-y-4">
            {groups.map(([group, rows]) => (
              <section key={group} aria-label={`${group} import preview`}>
                <h3 className="text-sm font-semibold">
                  {group} <span className="font-normal text-neutral-600">· {rows.length} rows</span>
                </h3>
                <ul className="mt-1 divide-y divide-neutral-200 border-y border-neutral-200 bg-white">
                  {rows.map((row) => (
                    <li key={row.rowNumber} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[3.5rem_minmax(0,1fr)_9rem] sm:items-start sm:gap-3">
                      <span className="text-xs text-neutral-500">Row {row.rowNumber}</span>
                      <div className="min-w-0">
                        <p className="break-words font-semibold">{row.name ?? "—"}</p>
                        {row.missing.length > 0 && row.name ? (
                          <p className="text-xs text-amber-900">
                            Missing {row.missing.map((field) => (field === "CHINESE_NAME" ? "Chinese name" : "English name")).join(" and ")}
                          </p>
                        ) : null}
                        {row.reason ? <p className="text-xs text-neutral-600">{row.reason}</p> : null}
                        {row.status === "UPDATE_AVAILABLE" ? (
                          <label className="mt-1 inline-flex min-h-11 items-center gap-2 text-xs font-medium sm:min-h-0">
                            <input
                              type="checkbox"
                              checked={confirmed.has(row.rowNumber)}
                              onChange={(event) =>
                                setConfirmed((current) => {
                                  const next = new Set(current);
                                  if (event.target.checked) next.add(row.rowNumber);
                                  else next.delete(row.rowNumber);
                                  return next;
                                })
                              }
                              className="h-4 w-4 accent-[#0727bd]"
                            />
                            Rename &ldquo;{row.existingName}&rdquo; to &ldquo;{row.name}&rdquo;
                          </label>
                        ) : null}
                      </div>
                      <span className={`text-xs font-semibold ${STATUS[row.status].tone}`}>{STATUS[row.status].label}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void runImport()}
              disabled={busy !== "" || toCreate + toUpdate === 0}
              className={`${smallButton} bg-[#0727bd] text-white hover:bg-[#061f92]`}
            >
              {busy === "IMPORTING"
                ? "Importing..."
                : `Import ${toCreate} new${toUpdate > 0 ? ` and update ${toUpdate}` : ""}`}
            </button>
            <p className="text-xs text-neutral-600">
              {blocked > 0 ? `${blocked} row${blocked === 1 ? "" : "s"} with problems will not be imported. ` : ""}
              Importing the same file again skips participants already registered.
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
}
