"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import OperationNotice, {
  type OperationNoticeValue,
} from "@/components/operation-notice";
import RegistrationQrCode from "@/components/registration-qr-code";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation } from "@/components/trialtab-interface-context";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import { formatStructuredEnglishScoreLabel } from "@/lib/registration/english-level";
import { downloadRegistrationExcel } from "@/lib/registration/registration-excel";
import {
  configureAdminRegistrationForm,
  deleteAdminRegistrationSubmission,
  loadAdminRegistrations,
  moveAdminFreeAgentGroup,
  resetAdminFreeAgentGroups,
  syncAdminRegistrationsToTeams,
  updateAdminRegistrationSubmission,
  type AdminRegistrationsData,
} from "@/lib/registration/registration-client";
import type { CodeBasedRegistrationRecord } from "@/lib/registration/team-formation";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type WorkspaceState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; data: AdminRegistrationsData }>;

function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function replaceTournamentPreference(tournamentId: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("tournamentId", tournamentId);
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

function suggestSlugFromName(name: string) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return base.length >= 3 ? base : "tournament-registration";
}

function AccessState({ state }: Readonly<{ state: PageState }>) {
  const { homeLink } = useOperationsNavigation();
  if (state.kind === "LOADING") {
    return (
      <section className="flex min-h-[65vh] items-center justify-center" role="status">
        <div className="text-center">
          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
          <p className="mt-4 text-sm font-medium">Loading Registrations...</p>
        </div>
      </section>
    );
  }
  const anonymous = state.kind === "ANONYMOUS";
  const unavailable = state.kind === "UNAVAILABLE";
  return (
    <section className="flex min-h-[65vh] items-center py-16">
      <div className="max-w-xl border-l-4 border-black pl-6">
        <h1 className="text-3xl font-semibold">
          {anonymous
            ? "Sign in to continue"
            : unavailable
              ? "Registrations unavailable"
              : "Admin access required"}
        </h1>
        <p className="mt-4 leading-7 text-neutral-700">
          {anonymous
            ? "Tournament registration management requires a current TrialTab Session."
            : unavailable
              ? "TrialTab could not verify the current Session and tournament access."
              : "Your account does not currently have ADMIN membership in an available tournament."}
        </p>
        <Link
          href={anonymous ? "/login" : homeLink.href}
          className="mt-6 inline-flex text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
        >
          {anonymous ? "Sign in" : homeLink.returnLabel}
        </Link>
      </div>
    </section>
  );
}

function FormSettingsEditor({
  tournament,
  form,
  busy,
  onSave,
}: Readonly<{
  tournament: AdminRegistrationsData["tournament"];
  form: AdminRegistrationsData["form"];
  busy: boolean;
  onSave: (input: {
    slug: string;
    status: "OPEN" | "CLOSED";
    minTeamSize: number;
    maxTeamSize: number;
  }) => Promise<void>;
}>) {
  const [slug, setSlug] = useState(
    form?.slug ?? suggestSlugFromName(tournament.name)
  );
  const [status, setStatus] = useState<"OPEN" | "CLOSED">(
    form?.status === "CLOSED" ? "CLOSED" : "OPEN"
  );
  const [minTeamSize, setMinTeamSize] = useState(String(form?.minTeamSize ?? 4));
  const [maxTeamSize, setMaxTeamSize] = useState(String(form?.maxTeamSize ?? 8));
  const [copied, setCopied] = useState(false);

  const isLocked = form?.status === "LOCKED";
  const publicUrl =
    form && typeof window !== "undefined"
      ? `${window.location.origin}/register/${encodeURIComponent(form.slug)}`
      : form
        ? `/register/${encodeURIComponent(form.slug)}`
        : null;

  async function handleCopy() {
    if (!publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onSave({
      slug: slug.trim().toLowerCase(),
      status,
      minTeamSize: Number(minTeamSize),
      maxTeamSize: Number(maxTeamSize),
    });
  }

  return (
    <section
      aria-labelledby="form-settings-heading"
      className="mt-8 rounded-md border border-neutral-300 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="form-settings-heading" className="text-xl font-semibold">
            Public Registration Form
          </h2>
          <p className="mt-1 text-sm text-neutral-600">
            Captains submit a whole Full Team in one form, or individuals sign up as Free Agents. Teams are numbered sequentially (Team 1, Team 2, …).
          </p>
        </div>
        {form ? (
          <span
            className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold ${
              form.status === "OPEN"
                ? "bg-emerald-100 text-emerald-900"
                : form.status === "LOCKED"
                  ? "bg-neutral-200 text-neutral-900"
                  : "bg-amber-100 text-amber-900"
            }`}
          >
            {form.status}
          </span>
        ) : (
          <span className="inline-flex rounded-full bg-neutral-100 px-3 py-1 text-xs font-semibold text-neutral-700">
            NOT CONFIGURED
          </span>
        )}
      </div>

      {publicUrl && form ? (
        <div className="mt-4 space-y-4 rounded-md border border-neutral-300 bg-neutral-50 px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <span className="block text-xs text-neutral-500">Shareable URL</span>
              <span className="block break-all font-mono text-sm font-medium text-black">
                {publicUrl}
              </span>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="min-h-10 rounded-md border border-black bg-white px-3.5 py-2 text-xs font-semibold hover:bg-neutral-100"
              >
                {copied ? "Copied" : "Copy link"}
              </button>
              <a
                href={`/register/${encodeURIComponent(form.slug)}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-10 items-center rounded-md bg-[#0727bd] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#061f94]"
              >
                Open form ↗
              </a>
            </div>
          </div>
          <RegistrationQrCode url={publicUrl} slug={form.slug} />
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(14rem,1.4fr)_10rem_6.5rem_6.5rem_auto] lg:items-end"
      >
        <label className="block text-sm font-medium">
          URL Slug (`/register/...`)
          <input
            type="text"
            required
            disabled={busy || isLocked}
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            placeholder="spring-2026"
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 font-mono text-sm disabled:bg-neutral-100"
          />
        </label>
        <label className="block text-sm font-medium">
          Form Status
          <select
            disabled={busy || isLocked}
            value={status}
            onChange={(event) =>
              setStatus(event.target.value as "OPEN" | "CLOSED")
            }
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
          >
            <option value="OPEN">OPEN</option>
            <option value="CLOSED">CLOSED</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Min Size
          <input
            type="number"
            min={1}
            max={20}
            required
            disabled={busy || isLocked}
            value={minTeamSize}
            onChange={(event) => setMinTeamSize(event.target.value)}
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
          />
        </label>
        <label className="block text-sm font-medium">
          Max Size
          <input
            type="number"
            min={1}
            max={20}
            required
            disabled={busy || isLocked}
            value={maxTeamSize}
            onChange={(event) => setMaxTeamSize(event.target.value)}
            className="mt-1.5 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm disabled:bg-neutral-100"
          />
        </label>
        <button
          type="submit"
          disabled={busy || isLocked}
          className="min-h-11 rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-400"
        >
          {isLocked ? "Locked" : form ? "Save settings" : "Enable form"}
        </button>
      </form>
    </section>
  );
}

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
        <div className="text-xs text-neutral-600 break-all">
          {record.displayEmail}
        </div>
      </td>
      <td className="py-3 pr-3">
        {record.registrationType === "FULL_TEAM" ? (
          <span className="font-semibold">
            {fullTeamLabel ?? "Full Team"}
          </span>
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

export default function AdminRegistrationsPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  const headerNavigation = navigation.filter((item) => "action" in item);

  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [workspaceState, setWorkspaceState] = useState<WorkspaceState>({
    kind: "IDLE",
  });
  const [notice, setNotice] = useState<OperationNoticeValue | null>(null);
  const [busy, setBusy] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [startingTeamNumber, setStartingTeamNumber] = useState("1");
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<number | null>(null);
  const [extraEmptyGroups, setExtraEmptyGroups] = useState<number[]>([]);

  const requestIdRef = useRef(0);

  const loadWorkspace = useCallback(async (tournamentId: string) => {
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    const result = await loadAdminRegistrations(tournamentId);
    if (requestIdRef.current !== reqId) return;
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      return;
    }
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    if (result.kind === "FORBIDDEN") {
      setPageState({ kind: "FORBIDDEN" });
      return;
    }
    setWorkspaceState({ kind: "UNAVAILABLE" });
  }, []);

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      setPageState(result);
      if (result.kind !== "AUTHORIZED") return;
      const selected = selectAuthorizedAdminTournament(
        result.tournaments,
        new URLSearchParams(window.location.search).get("tournamentId"),
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      setSelectedTournamentId(selected.id);
      rememberTournament(selected);
      setWorkspaceState({ kind: "LOADING" });
      void loadWorkspace(selected.id);
    });
    return () => {
      active = false;
      requestIdRef.current += 1;
    };
  }, [loadWorkspace]);

  const selectedTournament = useMemo(() => {
    if (pageState.kind !== "AUTHORIZED") return null;
    return (
      pageState.tournaments.find(({ id }) => id === selectedTournamentId) ??
      pageState.tournaments[0]
    );
  }, [pageState, selectedTournamentId]);

  function selectTournament(id: string) {
    if (pageState.kind !== "AUTHORIZED") return;
    const tournament = pageState.tournaments.find((item) => item.id === id);
    if (!tournament) return;
    setSelectedTournamentId(id);
    rememberTournament(tournament);
    replaceTournamentPreference(id);
    setNotice(null);
    setConfirmSyncOpen(false);
    setWorkspaceState({ kind: "LOADING" });
    void loadWorkspace(id);
  }

  async function handleSaveSettings(input: {
    slug: string;
    status: "OPEN" | "CLOSED";
    minTeamSize: number;
    maxTeamSize: number;
  }) {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await configureAdminRegistrationForm({
      tournamentId: selectedTournament.id,
      ...input,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: `Registration form saved (/register/${result.data.form?.slug}, ${result.data.form?.status}).`,
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not save registration settings.",
    });
  }

  async function handleSaveOverride(
    submissionId: string,
    override: number | null
  ) {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await updateAdminRegistrationSubmission({
      tournamentId: selectedTournament.id,
      submissionId,
      englishScoreOverride: override,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: "English score override saved and team grouping updated.",
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not update submission.",
    });
  }

  async function handleDeleteSubmission(record: CodeBasedRegistrationRecord) {
    if (!selectedTournament || busy) return;
    if (
      !window.confirm(
        `Remove registration for ${record.englishName} (${record.chineseName})?`
      )
    ) {
      return;
    }
    setBusy(true);
    setNotice(null);
    const result = await deleteAdminRegistrationSubmission({
      tournamentId: selectedTournament.id,
      submissionId: record.id,
    });
    setBusy(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: `Removed registration for ${record.englishName} (${record.chineseName}).`,
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not remove submission.",
    });
  }

  async function handleSyncToTeams() {
    if (!selectedTournament || busy) return;
    const startNum = Number(startingTeamNumber);
    if (!Number.isSafeInteger(startNum) || startNum < 1) {
      setNotice({
        kind: "ERROR",
        target: "page",
        text: "Starting Team Number must be a positive integer.",
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    const result = await syncAdminRegistrationsToTeams({
      tournamentId: selectedTournament.id,
      startingTeamNumber: startNum,
    });
    setBusy(false);
    setConfirmSyncOpen(false);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      const labels = result.createdTeams.map((t) => `Team ${t.teamNumber}`).join(", ");
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: `Synced ${result.syncedTeamCount} Teams (${labels}; ${result.syncedMemberCount} members) to Official Teams and locked the registration form.`,
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not sync registrations to Official Teams.",
    });
  }

  async function handleMoveFreeAgent(
    submissionId: string,
    targetGroupNumber: number
  ) {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await moveAdminFreeAgentGroup({
      tournamentId: selectedTournament.id,
      submissionId,
      targetGroupNumber,
    });
    setBusy(false);
    setDraggingId(null);
    setDragOverGroup(null);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setExtraEmptyGroups((current) =>
        current.filter(
          (g) => !result.data.plan.freeAgentTeams.some((t) => t.groupNumber === g)
        )
      );
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not move Free Agent.",
    });
  }

  async function handleResetFreeAgentGroups() {
    if (!selectedTournament || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await resetAdminFreeAgentGroups(selectedTournament.id);
    setBusy(false);
    setExtraEmptyGroups([]);
    if (result.kind === "SUCCESS") {
      setWorkspaceState({ kind: "READY", data: result.data });
      setNotice({
        kind: "SUCCESS",
        target: "page",
        text: "Reset Free-Agent teams back to automatic English-level grouping.",
      });
      return;
    }
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setNotice({
      kind: "ERROR",
      target: "page",
      text:
        result.kind === "INVALID"
          ? (result.detail ?? result.error)
          : "Could not reset Free-Agent teams.",
    });
  }

  function handleAddEmptyFreeAgentTeam() {
    if (!data) return;
    const existingNums = [
      ...data.plan.freeAgentTeams.map((t) => t.groupNumber),
      ...extraEmptyGroups,
    ];
    const nextGroup =
      existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;
    setExtraEmptyGroups((current) => [...current, nextGroup]);
  }

  const data = workspaceState.kind === "READY" ? workspaceState.data : null;
  const startNumberPreview =
    Number.isSafeInteger(Number(startingTeamNumber)) &&
    Number(startingTeamNumber) >= 1
      ? Number(startingTeamNumber)
      : 1;

  const fullTeamLabelByGroupKey = useMemo(() => {
    const map = new Map<string, string>();
    if (!data) return map;
    data.plan.fullTeams.forEach((team, index) => {
      map.set(team.groupKey, `Team ${startNumberPreview + index} (Full Team)`);
    });
    return map;
  }, [data, startNumberPreview]);

  const filteredSubmissions = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return data.submissions;
    return data.submissions.filter((item) =>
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
  }, [data, searchQuery]);

  const syncBlockers = useMemo(() => {
    if (!data || !data.form) return ["Enable the registration form first."];
    if (data.form.status === "LOCKED") return [];
    const blockers: string[] = [];
    if (data.submissions.length === 0) {
      blockers.push("No submissions yet.");
    }
    data.plan.fullTeams.forEach((team, index) => {
      if (team.status !== "READY") {
        blockers.push(
          `Team ${startNumberPreview + index} (Full Team) has ${team.members.length} members (required: ${data.form!.minTeamSize}-${data.form!.maxTeamSize}).`
        );
      }
    });
    if (data.plan.unparsedFreeAgents.length > 0) {
      blockers.push(
        `${data.plan.unparsedFreeAgents.length} Free Agent(s) need an Admin English score override.`
      );
    }
    data.plan.freeAgentTeams.forEach((team, index) => {
      if (team.status !== "READY") {
        blockers.push(
          `Team ${startNumberPreview + data.plan.fullTeams.length + index} (Free Agent) has ${team.members.length} members (required: ${data.form!.minTeamSize}-${data.form!.maxTeamSize}).`
        );
      }
    });
    return blockers;
  }, [data, startNumberPreview]);

  const isLocked = data?.form?.status === "LOCKED";
  const plannedTeamTotal = data
    ? data.plan.fullTeams.length + data.plan.freeAgentTeams.length
    : 0;

  return (
    <TournamentOperationsShell navigation={headerNavigation}>
      {pageState.kind !== "AUTHORIZED" ? (
        <AccessState state={pageState} />
      ) : selectedTournament ? (
        <div className="py-8 sm:py-10">
          <header className="flex flex-col gap-6 border-b border-neutral-300 pb-7 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <Link
                href={`${homeLink.href}?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
                className="inline-flex min-h-11 items-center text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
              >
                ← Back to Dashboard
              </Link>
              <p className="mt-2 text-sm font-medium text-neutral-600">
                Tournament setup
              </p>
              <h1 className="mt-2 text-4xl font-semibold tracking-tight sm:text-5xl">
                Registrations
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
                Collect Full Team and Free Agent sign-ups natively, review same-level Free-Agent team formation, and sync numbered Teams into{" "}
                <Link
                  href={`/teams?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
                  className="font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current"
                >
                  Teams
                </Link>
                .
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              {pageState.tournaments.length > 1 ? (
                <label className="block text-sm font-medium">
                  Tournament
                  <select
                    value={selectedTournament.id}
                    onChange={(event) => selectTournament(event.target.value)}
                    disabled={busy}
                    className="mt-2 min-h-11 w-full min-w-64 rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    {pageState.tournaments.map((tournament) => (
                      <option key={tournament.id} value={tournament.id}>
                        {tournament.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="text-sm">
                  <span className="text-neutral-500">Tournament</span>
                  <strong className="mt-1 block">{selectedTournament.name}</strong>
                </div>
              )}
              <button
                type="button"
                disabled={busy || !data || data.submissions.length === 0}
                onClick={() => {
                  if (data) downloadRegistrationExcel(data, startNumberPreview);
                }}
                className="min-h-11 shrink-0 rounded-md bg-[#0727bd] px-4 py-2 text-sm font-semibold text-white hover:bg-[#061f94] disabled:cursor-not-allowed disabled:bg-neutral-400"
              >
                Export Excel (.xlsx)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setWorkspaceState({ kind: "LOADING" });
                  void loadWorkspace(selectedTournament.id);
                }}
                className="min-h-11 shrink-0 rounded-md border border-black px-4 py-2 text-sm font-semibold hover:bg-neutral-100 disabled:opacity-50"
              >
                Refresh
              </button>
            </div>
          </header>

          {notice?.target === "page" ? (
            <div className="mt-6 max-w-3xl">
              <OperationNotice notice={notice} />
            </div>
          ) : null}

          {workspaceState.kind === "LOADING" || workspaceState.kind === "IDLE" ? (
            <p role="status" className="py-16 text-center text-sm font-medium">
              Loading registrations...
            </p>
          ) : workspaceState.kind === "UNAVAILABLE" || !data ? (
            <section className="py-14">
              <h2 className="text-2xl font-semibold">
                Registrations unavailable
              </h2>
              <p className="mt-3 text-sm text-neutral-600">
                TrialTab could not load registration data for this tournament.
              </p>
            </section>
          ) : (
            <>
              <FormSettingsEditor
                key={`${data.tournament.id}:${data.form?.updatedAt ?? "none"}`}
                tournament={data.tournament}
                form={data.form}
                busy={busy}
                onSave={handleSaveSettings}
              />

              {/* Summary Strip */}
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

              {/* Full Teams */}
              <section className="mt-10" aria-labelledby="full-teams-heading">
                <h2
                  id="full-teams-heading"
                  className="border-b border-black pb-2 text-2xl font-semibold"
                >
                  Full Teams ({data.plan.fullTeams.length})
                </h2>
                {data.plan.fullTeams.length === 0 ? (
                  <p className="py-6 text-sm text-neutral-600">
                    No Full Team registrations yet.
                  </p>
                ) : (
                  <div className="mt-4 space-y-3">
                    {data.plan.fullTeams.map((team, index) => (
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

              {/* Auto-Grouped Free-Agent Teams (Drag & Drop + Move Dropdown) */}
              <section className="mt-10" aria-labelledby="free-agent-teams-heading">
                <div className="flex flex-wrap items-end justify-between gap-3 border-b border-black pb-2">
                  <div>
                    <h2
                      id="free-agent-teams-heading"
                      className="text-2xl font-semibold"
                    >
                      Free-Agent Teams ({data.plan.freeAgentTeams.length})
                    </h2>
                    {!isLocked && data.plan.freeAgentTeams.length > 0 ? (
                      <p className="mt-1 text-xs text-neutral-600">
                        Drag any Free Agent onto another team card (or use their Move dropdown) to adjust teams before syncing.
                      </p>
                    ) : null}
                  </div>
                  {!isLocked && data.plan.freeAgentTeams.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleAddEmptyFreeAgentTeam}
                        className="min-h-9 rounded-md border border-black bg-white px-3 py-1.5 text-xs font-semibold hover:bg-neutral-100 disabled:opacity-50"
                      >
                        + New Empty Team
                      </button>
                      {data.plan.freeAgentTeams.some((team) => team.isManual) ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResetFreeAgentGroups()}
                          className="min-h-9 rounded-md border border-neutral-400 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-100 disabled:opacity-50"
                        >
                          Reset to Auto Grouping
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {data.plan.unparsedFreeAgents.length > 0 ? (
                  <div
                    role="alert"
                    className="mt-4 rounded-md border-l-4 border-amber-700 bg-amber-50 p-4 text-sm text-amber-950"
                  >
                    <strong>
                      {data.plan.unparsedFreeAgents.length} Free Agent(s) need an English score override
                    </strong>{" "}
                    before syncing. Set a 0–100 override in the Submissions table below.
                  </div>
                ) : null}
                {data.plan.freeAgentTeams.length === 0 &&
                extraEmptyGroups.length === 0 ? (
                  <p className="py-6 text-sm text-neutral-600">
                    No Free Agent registrations yet.
                  </p>
                ) : (
                  (() => {
                    const allTargetGroups = [
                      ...data.plan.freeAgentTeams.map((team, idx) => ({
                        groupNumber: team.groupNumber,
                        teamLabel: `Team ${startNumberPreview + data.plan.fullTeams.length + idx}`,
                      })),
                      ...extraEmptyGroups.map((groupNumber, idx) => ({
                        groupNumber,
                        teamLabel: `Team ${startNumberPreview + data.plan.fullTeams.length + data.plan.freeAgentTeams.length + idx} (New)`,
                      })),
                    ];
                    return (
                      <div className="mt-4 space-y-3">
                        {data.plan.freeAgentTeams.map((team, index) => {
                          const isDropTarget = dragOverGroup === team.groupNumber;
                          return (
                            <div
                              key={team.groupNumber}
                              onDragOver={(event) => {
                                if (isLocked || busy || !draggingId) return;
                                event.preventDefault();
                                setDragOverGroup(team.groupNumber);
                              }}
                              onDragLeave={() => {
                                if (dragOverGroup === team.groupNumber) {
                                  setDragOverGroup(null);
                                }
                              }}
                              onDrop={(event) => {
                                event.preventDefault();
                                const droppedId =
                                  event.dataTransfer.getData("text/plain") ||
                                  draggingId;
                                setDragOverGroup(null);
                                if (!droppedId || isLocked || busy) return;
                                if (
                                  team.members.some(
                                    (m) => m.record.id === droppedId
                                  )
                                ) {
                                  setDraggingId(null);
                                  return;
                                }
                                void handleMoveFreeAgent(
                                  droppedId,
                                  team.groupNumber
                                );
                              }}
                              className={`rounded-md border p-4 transition-colors ${
                                isDropTarget
                                  ? "border-[#0727bd] bg-blue-50/50 ring-2 ring-[#0727bd]"
                                  : "border-neutral-300 bg-white"
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <strong className="text-base">
                                    Team {startNumberPreview + data.plan.fullTeams.length + index}
                                  </strong>
                                  {team.isManual ? (
                                    <span className="ml-2 rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700">
                                      Manual
                                    </span>
                                  ) : null}
                                  <span className="ml-2 text-xs text-neutral-600">
                                    English score: {team.minScore}–{team.maxScore} (avg{" "}
                                    {team.averageScore}, spread {team.spread})
                                  </span>
                                </div>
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
                              <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                                {team.members.map(({ record, effectiveScore }) => (
                                  <li
                                    key={record.id}
                                    draggable={!isLocked && !busy}
                                    onDragStart={(event) => {
                                      setDraggingId(record.id);
                                      event.dataTransfer.setData(
                                        "text/plain",
                                        record.id
                                      );
                                      event.dataTransfer.effectAllowed = "move";
                                    }}
                                    onDragEnd={() => {
                                      setDraggingId(null);
                                      setDragOverGroup(null);
                                    }}
                                    className={`flex items-center justify-between gap-2 rounded border border-neutral-200 bg-neutral-50/70 px-2.5 py-1.5 text-neutral-800 ${
                                      !isLocked && !busy
                                        ? "cursor-grab active:cursor-grabbing hover:border-neutral-400"
                                        : ""
                                    } ${draggingId === record.id ? "opacity-50" : ""}`}
                                  >
                                    <div className="min-w-0">
                                      {!isLocked ? (
                                        <span
                                          aria-hidden="true"
                                          className="mr-1.5 select-none text-neutral-400"
                                        >
                                          ⋮⋮
                                        </span>
                                      ) : null}
                                      <span className="font-medium">
                                        {record.englishName} ({record.chineseName})
                                      </span>
                                      <span className="text-xs text-neutral-600">
                                        {" "}
                                        · Score {effectiveScore}
                                        {record.preferredRole
                                          ? ` · ${record.preferredRole}`
                                          : ""}
                                      </span>
                                    </div>
                                    {!isLocked && allTargetGroups.length > 1 ? (
                                      <select
                                        aria-label={`Move ${record.englishName} to another team`}
                                        disabled={busy}
                                        value={String(team.groupNumber)}
                                        onChange={(event) => {
                                          const nextGroup = Number(
                                            event.target.value
                                          );
                                          if (nextGroup !== team.groupNumber) {
                                            void handleMoveFreeAgent(
                                              record.id,
                                              nextGroup
                                            );
                                          }
                                        }}
                                        className="shrink-0 rounded border border-neutral-300 bg-white px-1.5 py-0.5 text-xs text-neutral-800"
                                      >
                                        {allTargetGroups.map((opt) => (
                                          <option
                                            key={opt.groupNumber}
                                            value={String(opt.groupNumber)}
                                          >
                                            {opt.teamLabel}
                                          </option>
                                        ))}
                                      </select>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          );
                        })}

                        {extraEmptyGroups.map((groupNumber, idx) => {
                          const isDropTarget = dragOverGroup === groupNumber;
                          return (
                            <div
                              key={`empty-${groupNumber}`}
                              onDragOver={(event) => {
                                if (isLocked || busy || !draggingId) return;
                                event.preventDefault();
                                setDragOverGroup(groupNumber);
                              }}
                              onDragLeave={() => {
                                if (dragOverGroup === groupNumber) {
                                  setDragOverGroup(null);
                                }
                              }}
                              onDrop={(event) => {
                                event.preventDefault();
                                const droppedId =
                                  event.dataTransfer.getData("text/plain") ||
                                  draggingId;
                                setDragOverGroup(null);
                                if (!droppedId || isLocked || busy) return;
                                void handleMoveFreeAgent(
                                  droppedId,
                                  groupNumber
                                );
                              }}
                              className={`rounded-md border-2 border-dashed p-4 transition-colors ${
                                isDropTarget
                                  ? "border-[#0727bd] bg-blue-50/50"
                                  : "border-neutral-400 bg-neutral-50/50"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <strong className="text-base">
                                  Team {startNumberPreview + data.plan.fullTeams.length + data.plan.freeAgentTeams.length + idx} (New Empty Team)
                                </strong>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExtraEmptyGroups((current) =>
                                      current.filter((g) => g !== groupNumber)
                                    )
                                  }
                                  className="text-xs font-semibold text-neutral-600 underline hover:text-black"
                                >
                                  Dismiss
                                </button>
                              </div>
                              <p className="mt-2 text-xs text-neutral-600">
                                Drag a Free Agent here or select this team from their dropdown to create this team.
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()
                )}
              </section>

              {/* Sync & Lock Section */}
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
                      href={`/teams?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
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
                      ) and their{" "}
                      <strong>{data.submissions.length} TeamMembers</strong>, then locks the registration form.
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
                            setStartingTeamNumber(event.target.value)
                          }
                          className="mt-1.5 min-h-11 w-36 rounded-md border border-neutral-400 bg-white px-3 py-2 text-sm"
                        />
                      </label>
                      {!confirmSyncOpen ? (
                        <button
                          type="button"
                          disabled={busy || syncBlockers.length > 0}
                          onClick={() => setConfirmSyncOpen(true)}
                          className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#061f94] disabled:cursor-not-allowed disabled:bg-neutral-400"
                        >
                          Sync to Official Teams &amp; Lock
                        </button>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSyncToTeams()}
                            className="min-h-11 rounded-md bg-red-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-900 disabled:opacity-50"
                          >
                            {busy
                              ? "Syncing..."
                              : `Confirm: Create ${plannedTeamTotal} Teams & Lock`}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmSyncOpen(false)}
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

              {/* All Submissions Table */}
              <section className="mt-10" aria-labelledby="submissions-heading">
                <div className="flex flex-wrap items-end justify-between gap-4 border-b border-black pb-3">
                  <h2 id="submissions-heading" className="text-2xl font-semibold">
                    All Submissions ({data.submissions.length})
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
                        <tr className="border-b border-neutral-400 text-xs uppercase tracking-wide text-neutral-600">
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
                                ? (fullTeamLabelByGroupKey.get(record.teamJoinCode) ??
                                  null)
                                : null
                            }
                            locked={Boolean(isLocked)}
                            busy={busy}
                            onSaveOverride={handleSaveOverride}
                            onDelete={handleDeleteSubmission}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      ) : null}
    </TournamentOperationsShell>
  );
}
