"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import PairingJudgeAssignments from "@/components/pairing-judge-assignments";
import TournamentOperationsShell from "@/components/tournament-operations-shell";
import { useOperationsNavigation, useTrialTabInterface } from "@/components/trialtab-interface-context";
import {
  loadAdminDashboard,
  selectAuthorizedAdminTournament,
  type AdminDashboardResult,
  type AdminTournament,
} from "@/lib/authorization/admin-dashboard-client";
import {
  loadAdminJudges,
  type AdminJudge,
} from "@/lib/authorization/admin-judges-client";
import {
  createAdminPairing,
  deleteAdminPairing,
  loadAdminPairings,
  updateAdminPairingCourtroom,
  type AdminPairing,
  type AdminPairingMutationResult,
} from "@/lib/authorization/admin-pairings-client";
import {
  loadAdminTeams,
  type AdminTeam,
} from "@/lib/authorization/admin-teams-client";
import {
  COURTROOM_MAX_LENGTH,
  COURTROOM_UNASSIGNED_LABEL,
  courtroomConflict,
  normalizeCourtroom,
} from "@/lib/pairings/courtroom";
import {
  downloadPairingsRoundImage,
  pairingsRoundImageRows,
} from "@/lib/pairings/pairings-round-image";
import { parseRoundParameter, withRoundParameter } from "@/lib/pairings/round-url";

type PageState = AdminDashboardResult | Readonly<{ kind: "LOADING" }>;
type WorkspaceState =
  | Readonly<{ kind: "IDLE" | "LOADING" | "UNAVAILABLE" }>
  | Readonly<{
      kind: "READY";
      teams: readonly AdminTeam[];
      pairings: readonly AdminPairing[];
    }>;
type JudgesState =
  | Readonly<{ kind: "LOADING" | "UNAVAILABLE" }>
  | Readonly<{ kind: "READY"; judges: readonly AdminJudge[] }>;
type Notice = Readonly<{ kind: "SUCCESS" | "ERROR"; text: string }>;


function rememberTournament(tournament: AdminTournament) {
  window.localStorage.setItem("activeTournamentId", tournament.id);
  window.localStorage.setItem("activeTournamentName", tournament.name);
}

function teamDisplay(team: AdminPairing["prosecutionTeam"]) {
  return `Team ${team.teamNumber}${team.name ? ` · ${team.name}` : ""}`;
}

function sameMatchup(
  pairing: AdminPairing,
  prosecutionId: string,
  defenseId: string
) {
  return (
    (pairing.prosecutionId === prosecutionId &&
      pairing.defenseId === defenseId) ||
    (pairing.prosecutionId === defenseId &&
      pairing.defenseId === prosecutionId)
  );
}

function mutationError(
  result: Exclude<AdminPairingMutationResult, { kind: "SUCCESS" }>,
  operation: "CREATE" | "DELETE"
) {
  if (result.kind === "INVALID") {
    if (result.error === "COURTROOM_IN_USE") {
      return "That courtroom is already used by another pairing in this round.";
    }
    if (result.error === "CONCURRENT_MODIFICATION") {
      return "Pairings changed while this was saving. Reload the page, then try again.";
    }
    return result.error === "MUTATION_CONFLICT"
      ? operation === "CREATE"
        ? "That pairing conflicts with an existing round or matchup."
        : "This pairing cannot be removed because related tournament records depend on it."
      : "Check the pairing details and try again.";
  }
  if (result.kind === "UNAVAILABLE") {
    return `TrialTab could not ${operation === "CREATE" ? "create" : "remove"} this pairing. Try again.`;
  }
  return "Your tournament access changed. Refresh the page to continue.";
}

// Courtroom | P Team | D Team | Presiding Judge | Scoring Judge | Actions on one line from the
// lg breakpoint; below it each pairing is a two-column stack with visible labels.
const PAIRING_ROW_COLUMNS =
  "lg:grid-cols-[minmax(7rem,0.7fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(10.5rem,1.1fr)_minmax(10.5rem,1.1fr)_3.5rem]";

// Shows a pairing's courtroom (TBD when unassigned) with an inline editor. Only the courtroom
// changes; the pairing, its teams and its Judge assignments are untouched.
function CourtroomCell({
  pairing,
  onSave,
}: Readonly<{
  pairing: AdminPairing;
  onSave: (value: string) => Promise<string | null>;
}>) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = `courtroom-error-${pairing.id}`;
  const room = normalizeCourtroom(pairing.room);
  const description = `Round ${pairing.roundNumber}, ${teamDisplay(pairing.prosecutionTeam)} vs ${teamDisplay(pairing.defenseTeam)}`;

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  function startEditing() {
    setDraft(room ?? "");
    setError("");
    setEditing(true);
  }

  function stopEditing() {
    setEditing(false);
    setError("");
    requestAnimationFrame(() => editButton.current?.focus());
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    const failure = await onSave(draft);
    setSaving(false);
    if (failure) {
      setError(failure);
      requestAnimationFrame(() => input.current?.focus());
      return;
    }
    stopEditing();
  }

  return (
    <div>
      <p className="text-xs text-neutral-600 lg:sr-only">Courtroom</p>
      {editing ? (
        <form onSubmit={submit} className="space-y-1.5">
          <input
            ref={input}
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                stopEditing();
              }
            }}
            maxLength={COURTROOM_MAX_LENGTH}
            placeholder={COURTROOM_UNASSIGNED_LABEL}
            autoComplete="off"
            disabled={saving}
            aria-label={`Courtroom for ${description}`}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className="min-h-11 w-full rounded-md border border-neutral-400 bg-white px-2 py-1 text-sm focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20 disabled:bg-neutral-100 lg:min-h-9"
          />
          <div className="flex gap-1.5">
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 rounded-md bg-[#0727bd] px-2.5 text-xs font-semibold text-white hover:bg-[#061f92] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-60 lg:min-h-8"
            >
              {saving ? "Saving..." : "Save"}
            </button>
            <button
              type="button"
              onClick={stopEditing}
              disabled={saving}
              className="min-h-11 rounded-md border border-neutral-400 px-2.5 text-xs font-semibold hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:text-neutral-400 lg:min-h-8"
            >
              Cancel
            </button>
          </div>
          {error ? (
            <p id={errorId} role="alert" className="text-xs font-medium text-red-700">
              {error}
            </p>
          ) : null}
        </form>
      ) : (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 lg:pt-1.5">
          <span
            className={`break-words text-sm ${room ? "font-semibold" : "text-neutral-500"}`}
          >
            {room ?? COURTROOM_UNASSIGNED_LABEL}
          </span>
          <button
            ref={editButton}
            type="button"
            onClick={startEditing}
            aria-label={`Edit courtroom for ${description}`}
            className="inline-flex min-h-11 items-center text-xs font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] lg:min-h-0"
          >
            Edit
          </button>
        </div>
      )}
      {pairing.presidingJudgeName || pairing.scoringJudgeNames ? (
        <p className="mt-1 text-xs text-neutral-500">
          Schedule display:{" "}
          {[pairing.presidingJudgeName, pairing.scoringJudgeNames].filter(Boolean).join(" · ")}
        </p>
      ) : null}
    </div>
  );
}

function AccessState({ state }: Readonly<{ state: PageState }>) {
  const { homeLink } = useOperationsNavigation();
  if (state.kind === "LOADING") {
    return (
      <section
        className="flex min-h-[65vh] items-center justify-center"
        role="status"
      >
        <div className="text-center">
          <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-neutral-300 border-t-black motion-reduce:animate-none" />
          <p className="mt-4 text-sm font-medium">Loading Pairings...</p>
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
              ? "Pairings unavailable"
              : "Admin access required"}
        </h1>
        <p className="mt-4 leading-7 text-neutral-700">
          {anonymous
            ? "Pairing management requires a current TrialTab Session."
            : unavailable
              ? "TrialTab could not verify the current Session and tournament access. No cached authority was used."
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

export default function PairingsPage() {
  const { homeLink, navigation } = useOperationsNavigation();
  const { classic: classicLayout } = useTrialTabInterface();
  const [pageState, setPageState] = useState<PageState>({ kind: "LOADING" });
  const [selectedTournamentId, setSelectedTournamentId] = useState("");
  const [workspaceState, setWorkspaceState] = useState<WorkspaceState>({
    kind: "IDLE",
  });
  const [selectedRound, setSelectedRound] = useState(1);
  const [formRoundNumber, setFormRoundNumber] = useState(1);
  const [prosecutionId, setProsecutionId] = useState("");
  const [defenseId, setDefenseId] = useState("");
  const [formRoom, setFormRoom] = useState("");
  const [createOpen, setCreateOpen] = useState(classicLayout);
  // Classic always shows the create form; Modern opens it on demand. Derived on every render so
  // switching interfaces in place never hides the form behind a toggle that Classic lacks.
  const formOpen = classicLayout || createOpen;
  const [creating, setCreating] = useState(false);
  const [deletingPairingId, setDeletingPairingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [exportingImage, setExportingImage] = useState(false);
  const [judgesState, setJudgesState] = useState<JudgesState>({
    kind: "LOADING",
  });
  const judgesRequestId = useRef(0);
  const prosecutionInput = useRef<HTMLSelectElement>(null);
  const workspaceRequestId = useRef(0);
  const navigationVersion = useRef(0);

  const loadWorkspace = useCallback(async (tournamentId: string) => {
    const requestId = workspaceRequestId.current + 1;
    workspaceRequestId.current = requestId;
    judgesRequestId.current += 1;
    const judgesRequest = judgesRequestId.current;
    setJudgesState({ kind: "LOADING" });
    const [teamsResult, pairingsResult, judgesResult] = await Promise.all([
      loadAdminTeams(tournamentId),
      loadAdminPairings(tournamentId),
      loadAdminJudges(tournamentId),
    ]);
    if (workspaceRequestId.current !== requestId) return;

    if (
      teamsResult.kind === "ANONYMOUS" ||
      pairingsResult.kind === "ANONYMOUS" ||
      judgesResult.kind === "ANONYMOUS"
    ) {
      setPageState({ kind: "ANONYMOUS" });
      return;
    }
    if (
      teamsResult.kind === "FORBIDDEN" ||
      pairingsResult.kind === "FORBIDDEN" ||
      judgesResult.kind === "FORBIDDEN"
    ) {
      setPageState({ kind: "FORBIDDEN" });
      return;
    }
    if (judgesRequestId.current === judgesRequest) {
      setJudgesState(
        judgesResult.kind === "SUCCESS"
          ? { kind: "READY", judges: judgesResult.judges }
          : { kind: "UNAVAILABLE" }
      );
    }
    if (
      teamsResult.kind !== "SUCCESS" ||
      pairingsResult.kind !== "SUCCESS"
    ) {
      setWorkspaceState({ kind: "UNAVAILABLE" });
      return;
    }

    setWorkspaceState({
      kind: "READY",
      teams: teamsResult.teams,
      pairings: pairingsResult.pairings,
    });
    setProsecutionId(teamsResult.teams[0]?.id ?? "");
    setDefenseId(teamsResult.teams[1]?.id ?? "");
  }, []);

  // Refreshes only Judge assignments, keeping the Pairings list mounted so
  // per-pairing feedback and focus survive an assignment change.
  const refreshJudges = useCallback(async (tournamentId: string) => {
    judgesRequestId.current += 1;
    const requestId = judgesRequestId.current;
    const result = await loadAdminJudges(tournamentId);
    if (judgesRequestId.current !== requestId) return;
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return;
    }
    setJudgesState(
      result.kind === "SUCCESS"
        ? { kind: "READY", judges: result.judges }
        : { kind: "UNAVAILABLE" }
    );
  }, []);

  useEffect(() => {
    let active = true;
    void loadAdminDashboard().then((result) => {
      if (!active) return;
      setPageState(result);
      if (result.kind !== "AUTHORIZED") return;

      const requestedId = new URLSearchParams(window.location.search).get("tournamentId");
      const selected = selectAuthorizedAdminTournament(
        result.tournaments,
        requestedId,
        window.localStorage.getItem("activeTournamentId")
      );
      if (!selected) {
        setPageState({ kind: "FORBIDDEN" });
        return;
      }
      setSelectedTournamentId(selected.id);
      // Restore the round from the URL (refresh, shared link). Without a valid
      // `round`, keep the existing Round 1 default and drop a stale value.
      const requestedRound = new URLSearchParams(window.location.search).get("round");
      const round = parseRoundParameter(requestedRound, selected.rounds);
      if (round !== null) {
        setSelectedRound(round);
        setFormRoundNumber(round);
      } else if (requestedRound !== null) {
        window.history.replaceState(window.history.state, "", withRoundParameter(window.location, null));
      }
      rememberTournament(selected);
      void loadWorkspace(selected.id);
    });
    return () => {
      active = false;
      workspaceRequestId.current += 1;
      judgesRequestId.current += 1;
    };
  }, [loadWorkspace]);

  useEffect(() => {
    if (createOpen) prosecutionInput.current?.focus();
  }, [createOpen]);

  const selectedTournament = useMemo(() => {
    if (pageState.kind !== "AUTHORIZED") return null;
    return (
      pageState.tournaments.find(({ id }) => id === selectedTournamentId) ??
      pageState.tournaments[0]
    );
  }, [pageState, selectedTournamentId]);

  const roundPairings = useMemo(() => {
    if (workspaceState.kind !== "READY") return [];
    return workspaceState.pairings.filter(
      (pairing) => pairing.roundNumber === selectedRound
    );
  }, [selectedRound, workspaceState]);

  function selectTournament(id: string) {
    if (pageState.kind !== "AUTHORIZED") return;
    const tournament = pageState.tournaments.find((item) => item.id === id);
    if (!tournament) return;
    navigationVersion.current += 1;
    setWorkspaceState({ kind: "LOADING" });
    setNotice(null);
    setSelectedTournamentId(tournament.id);
    setSelectedRound(1);
    setFormRoundNumber(1);
    setCreateOpen(classicLayout);
    // A round from another tournament is not carried over; the URL follows
    // the selected tournament so a refresh reopens it.
    const url = new URL(withRoundParameter(window.location, null), window.location.origin);
    url.searchParams.set("tournamentId", tournament.id);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    rememberTournament(tournament);
    void loadWorkspace(tournament.id);
  }

  function applyRound(round: number) {
    navigationVersion.current += 1;
    setSelectedRound(round);
    setFormRoundNumber(round);
    setCreateOpen(classicLayout);
    setNotice(null);
  }

  // Selecting a round adds a history entry with `?round=N`, so refresh keeps
  // the round and browser Back/Forward move between rounds without refetching.
  function selectRound(round: number) {
    applyRound(round);
    if (parseRoundParameter(new URLSearchParams(window.location.search).get("round"), Infinity) !== round) {
      window.history.pushState(window.history.state, "", withRoundParameter(window.location, round));
    }
  }

  const applyRoundRef = useRef(applyRound);
  useEffect(() => {
    applyRoundRef.current = applyRound;
  });
  const roundCount = selectedTournament?.rounds ?? 0;
  useEffect(() => {
    if (!roundCount) return;
    const restore = () => {
      const round = parseRoundParameter(
        new URLSearchParams(window.location.search).get("round"),
        roundCount
      );
      applyRoundRef.current(round ?? 1);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [roundCount]);

  function openCreateForm() {
    setCreateOpen(true);
    setNotice(null);
  }

  function handleMutationFailure(
    result: Exclude<AdminPairingMutationResult, { kind: "SUCCESS" }>,
    operation: "CREATE" | "DELETE"
  ) {
    if (result.kind === "ANONYMOUS") {
      setPageState({ kind: "ANONYMOUS" });
    } else if (result.kind === "FORBIDDEN") {
      setPageState({ kind: "FORBIDDEN" });
    } else {
      setNotice({ kind: "ERROR", text: mutationError(result, operation) });
    }
  }

  async function createPairing(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !selectedTournament ||
      workspaceState.kind !== "READY" ||
      creating
    ) {
      return;
    }
    setNotice(null);
    if (!prosecutionId || !defenseId || prosecutionId === defenseId) {
      setNotice({
        kind: "ERROR",
        text: "P Team and D Team must be different teams.",
      });
      return;
    }
    const sameRoundConflict = workspaceState.pairings.some(
      (pairing) =>
        pairing.roundNumber === formRoundNumber &&
        [pairing.prosecutionId, pairing.defenseId].some((teamId) =>
          [prosecutionId, defenseId].includes(teamId)
        )
    );
    if (sameRoundConflict) {
      setNotice({
        kind: "ERROR",
        text: "One of these teams is already paired in this round.",
      });
      return;
    }
    const previousMatchup = workspaceState.pairings.some((pairing) =>
      sameMatchup(pairing, prosecutionId, defenseId)
    );
    if (previousMatchup) {
      setNotice({
        kind: "ERROR",
        text: "These teams are already paired in another round.",
      });
      return;
    }

    const room = normalizeCourtroom(formRoom);
    const roomConflict = courtroomConflict(workspaceState.pairings, {
      roundNumber: formRoundNumber,
      room,
    });
    if (roomConflict) {
      setNotice({
        kind: "ERROR",
        text: `${normalizeCourtroom(roomConflict.room)} is already used by another pairing in Round ${formRoundNumber}.`,
      });
      return;
    }

    setCreating(true);
    const expectedNavigationVersion = navigationVersion.current;
    const result = await createAdminPairing({
      tournamentId: selectedTournament.id,
      roundNumber: formRoundNumber,
      prosecutionId,
      defenseId,
      room: room ?? "",
    });
    setCreating(false);
    if (navigationVersion.current !== expectedNavigationVersion) return;
    if (result.kind !== "SUCCESS") {
      handleMutationFailure(result, "CREATE");
      return;
    }

    setSelectedRound(formRoundNumber);
    window.history.replaceState(window.history.state, "", withRoundParameter(window.location, formRoundNumber));
    setFormRoom("");
    setCreateOpen(classicLayout);
    await loadWorkspace(selectedTournament.id);
    setNotice({ kind: "SUCCESS", text: "Pairing created." });
  }

  async function removePairing(pairing: AdminPairing) {
    if (deletingPairingId) return;
    const confirmed = window.confirm(
      `Delete Round ${pairing.roundNumber} pairing: ${teamDisplay(pairing.prosecutionTeam)} vs ${teamDisplay(pairing.defenseTeam)}?`
    );
    if (!confirmed) return;

    setDeletingPairingId(pairing.id);
    setNotice(null);
    const expectedNavigationVersion = navigationVersion.current;
    const result = await deleteAdminPairing(pairing.id);
    setDeletingPairingId(null);
    if (navigationVersion.current !== expectedNavigationVersion) return;
    if (result.kind !== "SUCCESS") {
      handleMutationFailure(result, "DELETE");
      return;
    }
    setWorkspaceState((current) =>
      current.kind === "READY"
        ? {
            ...current,
            pairings: current.pairings.filter((item) => item.id !== pairing.id),
          }
        : current
    );
    setNotice({ kind: "SUCCESS", text: "Pairing removed." });
  }

  // Changes only this pairing's courtroom. Returns an error message for the inline editor, or
  // null on success (the saved value then feeds the list and the PNG export immediately).
  async function saveCourtroom(pairing: AdminPairing, value: string): Promise<string | null> {
    if (workspaceState.kind !== "READY") return "Pairings are still loading. Try again.";
    const room = normalizeCourtroom(value);
    if (room === normalizeCourtroom(pairing.room)) return null;
    const conflict = courtroomConflict(workspaceState.pairings, {
      roundNumber: pairing.roundNumber,
      room,
      excludePairingId: pairing.id,
    });
    if (conflict) {
      return `${normalizeCourtroom(conflict.room)} is already used by ${teamDisplay(conflict.prosecutionTeam)} vs ${teamDisplay(conflict.defenseTeam)}.`;
    }
    setNotice(null);
    const result = await updateAdminPairingCourtroom({ id: pairing.id, room: room ?? "" });
    if (result.kind === "ANONYMOUS" || result.kind === "FORBIDDEN") {
      setPageState({ kind: result.kind });
      return "Your tournament access changed.";
    }
    if (result.kind !== "SUCCESS") {
      return result.kind === "INVALID" && result.error === "COURTROOM_IN_USE"
        ? "That courtroom is already used by another pairing in this round."
        : result.kind === "INVALID" && result.error === "INVALID_REQUEST"
          ? `Use ${COURTROOM_MAX_LENGTH} characters or fewer.`
          : result.kind === "INVALID" && result.error === "CONCURRENT_MODIFICATION"
            ? "Pairings changed while this was saving. Try again."
            : "TrialTab could not save the courtroom. Try again.";
    }
    setWorkspaceState((current) =>
      current.kind === "READY"
        ? {
            ...current,
            pairings: current.pairings.map((item) =>
              item.id === pairing.id ? { ...item, room } : item
            ),
          }
        : current
    );
    setNotice({
      kind: "SUCCESS",
      text: room
        ? `Courtroom set to ${room}.`
        : "Courtroom cleared. It now shows as TBD.",
    });
    return null;
  }

  // Assignment completeness is not required: an empty position exports as TBD.
  // Export waits only for loaded data (pairings and the Judge list).
  const canExportRoundImage =
    !exportingImage &&
    workspaceState.kind === "READY" &&
    judgesState.kind === "READY" &&
    roundPairings.length > 0;

  function exportRoundImage() {
    if (!selectedTournament || !canExportRoundImage || judgesState.kind !== "READY") return;
    const tournamentName = selectedTournament.name;
    const roundNumber = selectedRound;
    const rows = pairingsRoundImageRows(roundPairings, judgesState.judges, roundNumber);
    setExportingImage(true);
    // Let the disabled "Exporting..." state render before the canvas work runs.
    window.setTimeout(() => {
      const exported = downloadPairingsRoundImage({ tournamentName, roundNumber, rows });
      setExportingImage(false);
      setNotice(
        exported
          ? { kind: "SUCCESS", text: `Exported Round ${roundNumber} pairings image.` }
          : { kind: "ERROR", text: "Could not prepare image export." }
      );
    }, 0);
  }

  const teams = workspaceState.kind === "READY" ? workspaceState.teams : [];
  const pairings = workspaceState.kind === "READY" ? workspaceState.pairings : [];
  const canCreatePairing = teams.length >= 2;
  const judges = judgesState.kind === "READY" ? judgesState.judges : [];
  const activeJudgeCount = judges.filter(
    (judge) => judge.accessStatus === "ACTIVE"
  ).length;

  return (
    <TournamentOperationsShell navigation={navigation}>
      {pageState.kind !== "AUTHORIZED" || !selectedTournament ? (
        <AccessState state={pageState} />
      ) : (
        <div className="py-8 sm:py-10">
          <section className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div>
              <Link
                href={homeLink.href}
                className="text-sm font-semibold text-neutral-600 hover:text-[#0727bd] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
              >
                ← {homeLink.backLabel}
              </Link>
              <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
                Pairings
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-neutral-600 sm:text-base">
                Build preliminary-round matchups and assign each pairing&rsquo;s
                Presiding and Scoring Judges.
              </p>
            </div>
            {!classicLayout && workspaceState.kind === "READY" && canCreatePairing ? (
              <button
                type="button"
                aria-expanded={createOpen}
                aria-controls="create-pairing-form"
                onClick={() =>
                  createOpen ? setCreateOpen(false) : openCreateForm()
                }
                className="inline-flex min-h-11 items-center justify-center rounded-md bg-black px-5 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black sm:justify-self-end"
              >
                {createOpen ? "Close form" : "Add pairing"}
              </button>
            ) : null}
          </section>

          <section className="mt-7 grid gap-x-8 gap-y-4 border-y border-neutral-300 py-5 text-sm sm:grid-cols-[minmax(0,1fr)_8rem_8rem] sm:items-end">
            <div>
              <p className="text-neutral-600">Tournament</p>
              {pageState.tournaments.length > 1 ? (
                <label className="mt-1 block font-semibold">
                  <span className="sr-only">Selected tournament</span>
                  <select
                    value={selectedTournament.id}
                    onChange={(event) => selectTournament(event.target.value)}
                    className="w-full max-w-md rounded-md border border-neutral-400 bg-white px-3 py-2.5 text-sm font-semibold focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    {pageState.tournaments.map((tournament) => (
                      <option key={tournament.id} value={tournament.id}>
                        {tournament.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="mt-1 font-semibold">{selectedTournament.name}</p>
              )}
            </div>
            <div>
              <p className="text-neutral-600">Format</p>
              <p className="mt-1 font-semibold">{selectedTournament.format}</p>
            </div>
            <div>
              <p className="text-neutral-600">Rounds</p>
              <p className="mt-1 font-semibold">{selectedTournament.rounds}</p>
            </div>
          </section>

          <nav
            aria-label="Tournament rounds"
            className="overflow-x-auto border-b border-neutral-300"
          >
            <div className="flex min-w-max gap-1 py-3">
              {Array.from(
                { length: selectedTournament.rounds },
                (_, index) => index + 1
              ).map((round) => {
                const count = pairings.filter(
                  (pairing) => pairing.roundNumber === round
                ).length;
                const selected = round === selectedRound;
                return (
                  <button
                    key={round}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    onClick={() => selectRound(round)}
                    className={`min-h-11 border-b-2 px-4 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] ${
                      selected
                        ? "border-[#0727bd] font-semibold text-[#0727bd]"
                        : "border-transparent text-neutral-600 hover:border-neutral-400 hover:text-black"
                    }`}
                  >
                    <span className="block">Round {round}</span>
                    <span className="mt-0.5 block text-xs font-normal text-neutral-500">
                      {count} {count === 1 ? "pairing" : "pairings"}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>

          {formOpen && canCreatePairing ? (
            <section
              id="create-pairing-form"
              aria-labelledby="create-pairing-heading"
              className="border-b border-neutral-300 bg-neutral-50 px-4 py-6 sm:px-6"
            >
              <h2 id="create-pairing-heading" className="text-lg font-semibold">
                Add a pairing
              </h2>
              <p className="mt-1 text-sm text-neutral-600">
                Assign one P Team and one D Team to a preliminary round. The courtroom is
                optional and can be changed later.
              </p>
              <form
                onSubmit={createPairing}
                className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-[8rem_minmax(9rem,0.8fr)_minmax(12rem,1fr)_minmax(12rem,1fr)_auto] lg:items-end"
              >
                <label className="block text-sm font-medium">
                  Round
                  <select
                    value={formRoundNumber}
                    onChange={(event) =>
                      setFormRoundNumber(Number(event.target.value))
                    }
                    className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    {Array.from(
                      { length: selectedTournament.rounds },
                      (_, index) => index + 1
                    ).map((round) => (
                      <option key={round} value={round}>
                        Round {round}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium">
                  Courtroom
                  <input
                    type="text"
                    value={formRoom}
                    onChange={(event) => setFormRoom(event.target.value)}
                    maxLength={COURTROOM_MAX_LENGTH}
                    placeholder={`Optional · ${COURTROOM_UNASSIGNED_LABEL}`}
                    autoComplete="off"
                    className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black placeholder:text-neutral-500 focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  />
                </label>
                <label className="block text-sm font-medium">
                  P Team
                  <select
                    ref={prosecutionInput}
                    value={prosecutionId}
                    onChange={(event) => setProsecutionId(event.target.value)}
                    required
                    className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    <option value="">Select P Team</option>
                    {teams.map((team) => (
                      <option key={team.id} value={team.id}>
                        Team {team.teamNumber}
                        {team.name ? ` · ${team.name}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium">
                  D Team
                  <select
                    value={defenseId}
                    onChange={(event) => setDefenseId(event.target.value)}
                    required
                    className="mt-2 min-h-11 w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-black focus:border-[#0727bd] focus:outline-none focus:ring-2 focus:ring-[#0727bd]/20"
                  >
                    <option value="">Select D Team</option>
                    {teams.map((team) => (
                      <option key={team.id} value={team.id}>
                        Team {team.teamNumber}
                        {team.name ? ` · ${team.name}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="submit"
                  disabled={creating}
                  className="min-h-11 rounded-md bg-[#0727bd] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#061f92] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {creating ? "Creating..." : "Create pairing"}
                </button>
              </form>
            </section>
          ) : null}

          <div
            aria-live="polite"
            className={notice ? "min-h-12 py-4" : "h-4"}
          >
            {notice ? (
              <p
                className={`text-sm font-medium ${
                  notice.kind === "SUCCESS"
                    ? "text-[#0727bd]"
                    : "text-red-700"
                }`}
              >
                {notice.text}
              </p>
            ) : null}
          </div>

          <section aria-labelledby="round-pairings-heading" className="mt-3">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h2 id="round-pairings-heading" className="text-2xl font-semibold">
                  Round {selectedRound}
                </h2>
                <p className="mt-2 text-sm text-neutral-600">
                  Matchups and Judge assignments for this round.
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-2 sm:flex-row sm:items-center sm:gap-4">
                {roundPairings.length > 0 ? (
                  <p className="text-sm text-neutral-600">
                    {roundPairings.length}{" "}
                    {roundPairings.length === 1 ? "pairing" : "pairings"}
                  </p>
                ) : null}
                <button
                  type="button"
                  onClick={exportRoundImage}
                  disabled={!canExportRoundImage}
                  className="min-h-11 rounded-md border border-black bg-white px-4 py-2 text-sm font-semibold text-black hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd] disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-400"
                >
                  {exportingImage ? "Exporting..." : "Export Image"}
                </button>
              </div>
            </div>

            {workspaceState.kind === "LOADING" ||
            workspaceState.kind === "IDLE" ? (
              <div
                className="mt-5 border-y border-neutral-300 py-12 text-center"
                role="status"
              >
                <p className="text-sm font-medium">Loading pairings...</p>
              </div>
            ) : null}

            {workspaceState.kind === "UNAVAILABLE" ? (
              <div className="mt-5 border-y border-neutral-300 py-12 text-center">
                <h3 className="font-semibold">Pairings unavailable</h3>
                <p className="mt-2 text-sm text-neutral-600">
                  TrialTab could not load this tournament’s teams and pairings.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setWorkspaceState({ kind: "LOADING" });
                    setNotice(null);
                    void loadWorkspace(selectedTournament.id);
                  }}
                  className="mt-4 text-sm font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0727bd]"
                >
                  Try again
                </button>
              </div>
            ) : null}

            {workspaceState.kind === "READY" && teams.length < 2 ? (
              <div className="mt-5 border-y border-neutral-300 py-14 text-center">
                <h3 className="text-lg font-semibold">
                  {teams.length === 0 ? "Add teams before pairing" : "One more team needed"}
                </h3>
                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-neutral-600">
                  Pairings require distinct P Team and D Team assignments in the
                  selected tournament.
                </p>
                <Link
                  href="/teams"
                  className="mt-5 inline-flex rounded-md border border-black px-4 py-2.5 text-sm font-semibold hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
                >
                  Manage teams
                </Link>
              </div>
            ) : null}

            {workspaceState.kind === "READY" &&
            canCreatePairing &&
            roundPairings.length === 0 ? (
              <div className="mt-5 border-y border-neutral-300 py-14 text-center">
                <h3 className="text-lg font-semibold">
                  No Round {selectedRound} pairings yet
                </h3>
                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-neutral-600">
                  Use Add pairing to assign one P Team and one D Team to this
                  round.
                </p>
              </div>
            ) : null}

            {workspaceState.kind === "READY" &&
            roundPairings.length > 0 &&
            judgesState.kind === "UNAVAILABLE" ? (
              <div
                role="alert"
                className="mt-5 border-l-4 border-red-700 bg-red-50 px-3 py-2 text-sm leading-6 text-red-900"
              >
                TrialTab could not load Judge assignments. Matchups are still
                shown.{" "}
                <button
                  type="button"
                  onClick={() => {
                    setJudgesState({ kind: "LOADING" });
                    void refreshJudges(selectedTournament.id);
                  }}
                  className="font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-800"
                >
                  Try again
                </button>
              </div>
            ) : null}

            {workspaceState.kind === "READY" &&
            roundPairings.length > 0 &&
            judgesState.kind === "READY" &&
            activeJudgeCount === 0 ? (
              <p className="mt-5 border-l-4 border-neutral-400 bg-neutral-50 px-3 py-2 text-sm leading-6 text-neutral-700">
                No Judge has active access yet, so positions cannot be filled.{" "}
                <Link
                  href={`/judges?tournamentId=${encodeURIComponent(selectedTournament.id)}`}
                  className="font-semibold text-[#0727bd] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0727bd]"
                >
                  Invite Judges
                </Link>
              </p>
            ) : null}

            {workspaceState.kind === "READY" && roundPairings.length > 0 ? (
              <div className="mt-5 border-y border-neutral-300">
                {/* Column headings for the single-row desktop layout. Each cell also carries its
                    own label for assistive technology and small screens. */}
                <div
                  aria-hidden="true"
                  className={`hidden border-b border-neutral-300 py-2 text-xs font-medium text-neutral-600 lg:grid lg:gap-x-4 ${PAIRING_ROW_COLUMNS}`}
                >
                  <span>Courtroom</span>
                  <span>P Team</span>
                  <span>D Team</span>
                  <span>Presiding Judge</span>
                  <span>Scoring Judge</span>
                  <span className="text-right">Actions</span>
                </div>
                <ul className="divide-y divide-neutral-200">
                  {roundPairings.map((pairing) => (
                    <li
                      key={pairing.id}
                      data-pairing-row={pairing.id}
                      className={`grid grid-cols-2 items-start gap-x-4 gap-y-3 py-4 lg:gap-y-2 lg:py-3 ${PAIRING_ROW_COLUMNS}`}
                    >
                      <div className="order-1 min-w-0 lg:order-none">
                        <CourtroomCell
                          pairing={pairing}
                          onSave={(value) => saveCourtroom(pairing, value)}
                        />
                      </div>
                      <div className="order-3 min-w-0 lg:order-none">
                        <p className="text-xs text-neutral-600 lg:sr-only">P Team</p>
                        <p className="break-words text-sm font-semibold lg:pt-1.5">
                          {teamDisplay(pairing.prosecutionTeam)}
                        </p>
                      </div>
                      <div className="order-4 min-w-0 lg:order-none">
                        <p className="text-xs text-neutral-600 lg:sr-only">D Team</p>
                        <p className="break-words text-sm font-semibold lg:pt-1.5">
                          {teamDisplay(pairing.defenseTeam)}
                        </p>
                      </div>
                      <div className="order-5 col-span-2 min-w-0 lg:order-none lg:col-span-2 lg:grid lg:grid-cols-subgrid">
                        {judgesState.kind === "READY" ? (
                          <PairingJudgeAssignments
                            tournamentId={selectedTournament.id}
                            pairing={pairing}
                            judges={judges}
                            onReload={() => refreshJudges(selectedTournament.id)}
                            onAccessLost={(kind) => setPageState({ kind })}
                          />
                        ) : judgesState.kind === "LOADING" ? (
                          <p role="status" className="text-sm text-neutral-600 lg:col-span-2 lg:pt-1.5">
                            Loading Judge assignments...
                          </p>
                        ) : (
                          <p className="text-sm text-neutral-600 lg:col-span-2 lg:pt-1.5">
                            Judge assignments are unavailable.
                          </p>
                        )}
                      </div>
                      <div className="order-2 flex justify-end lg:order-none lg:pt-1.5">
                        <button
                          type="button"
                          disabled={deletingPairingId !== null}
                          onClick={() => void removePairing(pairing)}
                          className="inline-flex min-h-11 items-center text-sm font-semibold text-red-700 underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-red-700 disabled:cursor-not-allowed disabled:text-neutral-400 lg:min-h-0"
                        >
                          {deletingPairingId === pairing.id ? "Removing..." : "Delete"}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </div>
      )}
    </TournamentOperationsShell>
  );
}
