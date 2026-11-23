// Ranking Engine v3 — Phase 1 analysis only. Not imported by the application.
// Loads an Official reconciliation snapshot (validated by the application's own
// strict parser) into flat, judge-anonymized Ballot records.
import { readFileSync } from "node:fs";

import { parseReconciliationSnapshotText } from "../../lib/reconciliation/snapshot-format";

export type Side = "P" | "D";

export type BallotRecord = Readonly<{
  id: string; // R<round>-<P team>v<D team>-<judge alias>
  round: number;
  pairing: string; // R<round>-<P>v<D>
  pTeam: string;
  dTeam: string;
  judge: string; // anonymized alias J01..Jnn (stable: sorted by first appearance)
  position: string | null;
  pTotal: number;
  dTotal: number;
  scores: ReadonlyArray<{ key: string; value: number }>;
  pAllLoss: boolean;
  dAllLoss: boolean;
}>;

export type OfficialStandingRow = Readonly<{
  rank: number;
  teamNumber: string;
  rankingWins: number;
  rawWins: number;
  rawLosses: number;
  allLossPenaltyCount: number;
  PD: number;
  OAP: number;
  S: number;
}>;

export type Dataset = Readonly<{
  format: "4v4" | "6v6";
  rankingFormulaVersion: string;
  teams: string[];
  ballots: BallotRecord[];
  officialStandings: OfficialStandingRow[];
  judgeCount: number;
}>;

export function loadSnapshot(path: string): Dataset {
  const parsed = parseReconciliationSnapshotText(readFileSync(path, "utf8"));
  if (!parsed.ok) throw new Error(`Snapshot rejected by the application parser: ${parsed.error}`);
  const snapshot = parsed.snapshot as unknown as {
    source: { mode: string };
    tournament: { format: "4v4" | "6v6"; rankingFormulaVersion: string };
    teams: Array<{ teamNumber: string }>;
    pairings: Array<{
      roundNumber: number;
      championship: boolean;
      prosecutionTeamNumber: string;
      defenseTeamNumber: string;
      prosecutionAllLossPenalty: boolean;
      defenseAllLossPenalty: boolean;
      ballots: Array<{
        judgeName: string;
        counted: boolean;
        position: string | null;
        lifecycleStatus: string;
        prosecutionTotal: number | null;
        defenseTotal: number | null;
        scores: Array<{ key: string; value: number }>;
      }>;
    }>;
    standings: { rows: OfficialStandingRow[] };
  };
  if (snapshot.source.mode !== "official") throw new Error("Not an Official snapshot.");

  const aliases = new Map<string, string>();
  const alias = (name: string) => {
    const key = name.trim().toLowerCase().replace(/\s+/g, " ");
    if (!aliases.has(key)) aliases.set(key, `J${String(aliases.size + 1).padStart(2, "0")}`);
    return aliases.get(key)!;
  };
  const pairings = [...snapshot.pairings]
    .filter((pairing) => !pairing.championship)
    .sort((a, b) => a.roundNumber - b.roundNumber || Number(a.prosecutionTeamNumber) - Number(b.prosecutionTeamNumber));
  const ballots: BallotRecord[] = [];
  for (const pairing of pairings) {
    for (const ballot of pairing.ballots) {
      // Only Ballots the authoritative standings count: submitted and complete.
      if (!ballot.counted) continue;
      if (ballot.lifecycleStatus !== "SUBMITTED" || ballot.prosecutionTotal === null || ballot.defenseTotal === null) {
        throw new Error("A counted Ballot is not a complete submitted Ballot.");
      }
      const judge = alias(ballot.judgeName);
      const pairingId = `R${pairing.roundNumber}-${pairing.prosecutionTeamNumber}v${pairing.defenseTeamNumber}`;
      ballots.push({
        id: `${pairingId}-${judge}`,
        round: pairing.roundNumber,
        pairing: pairingId,
        pTeam: pairing.prosecutionTeamNumber,
        dTeam: pairing.defenseTeamNumber,
        judge,
        position: ballot.position,
        pTotal: ballot.prosecutionTotal,
        dTotal: ballot.defenseTotal,
        scores: ballot.scores.map(({ key, value }) => ({ key, value })),
        pAllLoss: pairing.prosecutionAllLossPenalty,
        dAllLoss: pairing.defenseAllLossPenalty,
      });
    }
  }
  return {
    format: snapshot.tournament.format,
    rankingFormulaVersion: snapshot.tournament.rankingFormulaVersion,
    teams: snapshot.teams.map((team) => team.teamNumber).sort((a, b) => Number(a) - Number(b)),
    ballots,
    officialStandings: snapshot.standings.rows,
    judgeCount: aliases.size,
  };
}
