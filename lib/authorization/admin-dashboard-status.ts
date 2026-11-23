// Read-only progress lines for the ADMIN dashboard. Every count is derived from the same
// ADMIN-authorized reads the workflow pages already use (Teams, Judges, Pairings, Ballots,
// Championship) and uses the same rules as those pages, so the dashboard never shows a number
// the page itself would not. A read that fails simply leaves its line out; nothing is guessed.
import type { BrowserFetch } from "@/lib/identity/authenticated-fetch";

import { loadAdminJudges, type AdminJudge } from "./admin-judges-client";
import { judgeRosterSummary } from "./admin-judges-presentation";
import { loadAdminPairings } from "./admin-pairings-client";
import { loadAdminTeams } from "./admin-teams-client";

export type DashboardStatusPart = Readonly<{ text: string; attention?: boolean }>;
export type DashboardStatusLine = readonly DashboardStatusPart[];
export type DashboardStatusKey =
  | "teams"
  | "judges"
  | "pairings"
  | "ballotReview"
  | "standings"
  | "championship";
export type DashboardStatus = Readonly<Partial<Record<DashboardStatusKey, DashboardStatusLine>>>;

type RoundPairing = Readonly<{ id: string; roundNumber: number }>;
export type DashboardBallot = Readonly<{
  pairingId: string;
  lifecycleStatus: string;
  submitted: boolean;
}>;
type TeamLabel = Readonly<{ id: string; teamNumber: string }>;
export type DashboardChampionship = Readonly<{
  teams: readonly TeamLabel[];
  pairing: Readonly<{
    prosecutionId: string;
    defenseId: string;
    ballotCount: number;
  }> | null;
}>;

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

// The Ballot Review "Submitted · counted" rule, which is also what Standings counts.
function counted(ballot: DashboardBallot) {
  return ballot.lifecycleStatus === "SUBMITTED" && ballot.submitted;
}

export function summarizeTeams(teamCount: number): DashboardStatusLine {
  return [{ text: teamCount === 0 ? "No teams yet" : plural(teamCount, "team", "teams") }];
}

// Same counts as the summary line at the top of the Judges page.
export function summarizeJudges(judges: readonly AdminJudge[]): DashboardStatusLine {
  if (judges.length === 0) return [{ text: "No Judges yet" }];
  const summary = judgeRosterSummary(judges);
  const parts: DashboardStatusPart[] = [];
  if (summary.active > 0) parts.push({ text: `${summary.active} active` });
  if (summary.pending > 0) parts.push({ text: `${summary.pending} pending` });
  if (summary.attention > 0) {
    parts.push({
      text: `${summary.attention} ${summary.attention === 1 ? "needs" : "need"} attention`,
      attention: true,
    });
  }
  return parts.length > 0 ? parts : [{ text: plural(summary.total, "Judge", "Judges") }];
}

// Preliminary pairings only (the Pairings read never includes the championship).
export function summarizePairings(
  pairings: readonly RoundPairing[],
  rounds: number
): DashboardStatusLine {
  const paired = new Set(pairings.map((pairing) => pairing.roundNumber)).size;
  if (paired === 0) return [{ text: "No pairings yet" }];
  return [{ text: `${paired} of ${plural(rounds, "round", "rounds")} paired` }];
}

// Ballot Review: the latest paired preliminary round. Standings: every counted preliminary
// Ballot. Championship Ballots are excluded because their pairing is not a preliminary one.
export function summarizeBallots(
  pairings: readonly RoundPairing[],
  ballots: readonly DashboardBallot[]
): Readonly<{ ballotReview: DashboardStatusLine; standings: DashboardStatusLine }> {
  const roundByPairing = new Map(pairings.map((pairing) => [pairing.id, pairing.roundNumber]));
  const preliminary = ballots.filter((ballot) => roundByPairing.has(ballot.pairingId));
  const countedTotal = preliminary.filter(counted).length;
  const standings: DashboardStatusLine = [
    {
      text:
        countedTotal === 0
          ? "No submitted Ballots yet"
          : `Based on ${plural(countedTotal, "submitted Ballot", "submitted Ballots")}`,
    },
  ];
  if (preliminary.length === 0 || pairings.length === 0) {
    return { ballotReview: [{ text: "No Ballots yet" }], standings };
  }
  const latestRound = Math.max(...pairings.map((pairing) => pairing.roundNumber));
  const inRound = preliminary.filter(
    (ballot) => roundByPairing.get(ballot.pairingId) === latestRound
  );
  const submitted = inRound.filter(counted).length;
  const notCounted = inRound.length - submitted;
  const ballotReview: DashboardStatusPart[] = [
    { text: `Round ${latestRound}: ${submitted} submitted` },
  ];
  if (notCounted > 0) ballotReview.push({ text: `${notCounted} not counted` });
  return { ballotReview, standings };
}

export function summarizeChampionship(data: DashboardChampionship): DashboardStatusLine {
  if (!data.pairing) return [{ text: "Not set up yet" }];
  const teamNumber = (id: string) =>
    data.teams.find((team) => team.id === id)?.teamNumber ?? "?";
  return [
    {
      text: `Team ${teamNumber(data.pairing.prosecutionId)} vs Team ${teamNumber(
        data.pairing.defenseId
      )}`,
    },
    { text: plural(data.pairing.ballotCount, "Ballot", "Ballots") },
  ];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(
  path: string,
  fetchImplementation: BrowserFetch
): Promise<unknown | null> {
  try {
    const response = await fetchImplementation(path, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

export function parseDashboardBallots(value: unknown): DashboardBallot[] | null {
  if (!Array.isArray(value)) return null;
  const ballots: DashboardBallot[] = [];
  for (const item of value) {
    if (
      !isObject(item) ||
      typeof item.pairingId !== "string" ||
      typeof item.lifecycleStatus !== "string" ||
      typeof item.submitted !== "boolean"
    ) {
      return null;
    }
    ballots.push({
      pairingId: item.pairingId,
      lifecycleStatus: item.lifecycleStatus,
      submitted: item.submitted,
    });
  }
  return ballots;
}

export function parseDashboardChampionship(value: unknown): DashboardChampionship | null {
  if (!isObject(value) || !Array.isArray(value.teams)) return null;
  const teams: TeamLabel[] = [];
  for (const team of value.teams) {
    if (!isObject(team) || typeof team.id !== "string" || typeof team.teamNumber !== "string") {
      return null;
    }
    teams.push({ id: team.id, teamNumber: team.teamNumber });
  }
  if (value.pairing === null) return { teams, pairing: null };
  const pairing = value.pairing;
  if (
    !isObject(pairing) ||
    typeof pairing.prosecutionId !== "string" ||
    typeof pairing.defenseId !== "string" ||
    !Array.isArray(pairing.ballots)
  ) {
    return null;
  }
  return {
    teams,
    pairing: {
      prosecutionId: pairing.prosecutionId,
      defenseId: pairing.defenseId,
      ballotCount: pairing.ballots.length,
    },
  };
}

export async function loadAdminDashboardStatus(
  tournament: Readonly<{ id: string; rounds: number }>,
  fetchImplementation: BrowserFetch = fetch
): Promise<DashboardStatus> {
  const id = encodeURIComponent(tournament.id);
  const [teams, judges, pairings, ballots, championship] = await Promise.all([
    loadAdminTeams(tournament.id, fetchImplementation),
    loadAdminJudges(tournament.id, fetchImplementation),
    loadAdminPairings(tournament.id, fetchImplementation),
    readJson(`/api/ballots?tournamentId=${id}`, fetchImplementation).then(parseDashboardBallots),
    readJson(`/api/championship?tournamentId=${id}`, fetchImplementation).then(
      parseDashboardChampionship
    ),
  ]);
  const status: Partial<Record<DashboardStatusKey, DashboardStatusLine>> = {};
  if (teams.kind === "SUCCESS") status.teams = summarizeTeams(teams.teams.length);
  if (judges.kind === "SUCCESS") status.judges = summarizeJudges(judges.judges);
  if (pairings.kind === "SUCCESS") {
    status.pairings = summarizePairings(pairings.pairings, tournament.rounds);
    if (ballots) Object.assign(status, summarizeBallots(pairings.pairings, ballots));
  }
  if (championship) status.championship = summarizeChampionship(championship);
  return status;
}
