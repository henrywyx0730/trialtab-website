import { createHmac, pbkdf2Sync } from "node:crypto";

import type { PrismaClient } from "@/app/generated/prisma/client";
import { OfficialScoringPolicyError } from "@/lib/scoring/official-scoring-policy";
import { rankStandings } from "@/lib/standings";
import { calculateTournamentStandings } from "@/lib/standings/service";
import {
  StandingsDataIntegrityError,
  compareTeamNumbers,
} from "@/lib/standings/types";

import {
  RECONCILIATION_FINGERPRINT_ALGORITHM,
  RECONCILIATION_SNAPSHOT_SCHEMA,
  RECONCILIATION_SNAPSHOT_VERSION,
  normalizeJudgeName,
  reconciliationScoreKeys,
  type BallotWinner,
  type ReconciliationFormat,
  type ReconciliationMode,
  type ReconciliationSnapshot,
  type SnapshotBallot,
  type SnapshotPairing,
  type SnapshotStandings,
} from "./snapshot-format";

export const MINIMUM_PASSPHRASE_LENGTH = 12;
export const MAXIMUM_PASSPHRASE_LENGTH = 256;

// Fixed so that the same passphrase yields the same key in both deployments.
const KEY_SALT = "trialtab.reconciliation.comment-fingerprint.v1";
const KEY_ITERATIONS = 310_000;
const KEY_CHECK_MESSAGE = "trialtab.reconciliation.key-check.v1";

export type ReconciliationSource = Readonly<{
  mode: ReconciliationMode;
  dataPartition: ReconciliationMode;
  origin: string | null;
}>;

export class ReconciliationSnapshotError extends Error {
  constructor(readonly code: "NOT_FOUND" | "RANKING_POLICY_BLOCKED" | "UNSUPPORTED_FORMAT") {
    super(code);
    this.name = "ReconciliationSnapshotError";
  }
}

export function isAcceptablePassphrase(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= MINIMUM_PASSPHRASE_LENGTH &&
    value.length <= MAXIMUM_PASSPHRASE_LENGTH &&
    value.trim().length >= MINIMUM_PASSPHRASE_LENGTH
  );
}

export function deriveCommentFingerprintKey(passphrase: string) {
  if (!isAcceptablePassphrase(passphrase)) {
    throw new RangeError("The comparison passphrase is invalid.");
  }
  return pbkdf2Sync(passphrase.normalize("NFC"), KEY_SALT, KEY_ITERATIONS, 32, "sha256");
}

// Whitespace-only differences are not treated as different comments.
function normalizeComment(value: string | null) {
  const normalized = value?.normalize("NFC").trim().replace(/\s+/gu, " ") ?? "";
  return normalized || null;
}

function fingerprint(key: Buffer, location: string, value: string | null) {
  const comment = normalizeComment(value);
  if (comment === null) return null;
  // The location is included so identical text in two fields is not linkable.
  return createHmac("sha256", key).update(`${location}\n${comment}`).digest("hex");
}

function isFormat(value: string): value is ReconciliationFormat {
  return value === "4v4" || value === "6v6";
}

async function loadTournament(database: PrismaClient, tournamentId: string) {
  return database.tournament.findUnique({
    where: { id: tournamentId },
    select: {
      name: true,
      rounds: true,
      format: true,
      rankingFormulaVersion: true,
      teams: { select: { id: true, teamNumber: true, name: true } },
      pairings: {
        select: {
          id: true,
          roundNumber: true,
          prosecutionId: true,
          defenseId: true,
          prosecutionAllLossPenalty: true,
          defenseAllLossPenalty: true,
          isChampionship: true,
          ballots: {
            select: {
              id: true,
              judgeName: true,
              prosecutionTotal: true,
              defenseTotal: true,
              winnerTeamId: true,
              margin: true,
              generalComments: true,
              provenance: true,
              lifecycleStatus: true,
              submitted: true,
              judgeAssignment: { select: { position: true } },
              scores: {
                select: { side: true, category: true, slot: true, value: true, comment: true },
              },
            },
          },
        },
      },
    },
  });
}

type LoadedTournament = NonNullable<Awaited<ReturnType<typeof loadTournament>>>;

function snapshotStandings(tournament: LoadedTournament): SnapshotStandings {
  const teamNumbers = new Map(tournament.teams.map((team) => [team.id, team.teamNumber]));
  try {
    const calculation = calculateTournamentStandings({
      rankingFormulaVersion: tournament.rankingFormulaVersion,
      teams: tournament.teams,
      pairings: tournament.pairings.map((pairing) => ({
        id: pairing.id,
        prosecutionId: pairing.prosecutionId,
        defenseId: pairing.defenseId,
        prosecutionAllLossPenalty: pairing.prosecutionAllLossPenalty,
        defenseAllLossPenalty: pairing.defenseAllLossPenalty,
        isChampionship: pairing.isChampionship,
        // Exactly the Ballots counted by the authoritative standings API.
        ballots: pairing.ballots
          .filter((ballot) => ballot.submitted && ballot.lifecycleStatus === "SUBMITTED")
          .map((ballot) => ({
            id: ballot.id,
            submitted: ballot.submitted,
            prosecutionTotal: ballot.prosecutionTotal,
            defenseTotal: ballot.defenseTotal,
          })),
      })),
    });
    if (calculation.version !== "opponent_adjusted_v2") {
      throw new ReconciliationSnapshotError("RANKING_POLICY_BLOCKED");
    }
    return {
      status: "AVAILABLE",
      rows: rankStandings(calculation).map(({ rank, standing }) => ({
        rank,
        teamNumber: standing.teamNumber,
        rankingWins: standing.rankingWins,
        rawWins: standing.rawWins,
        rawLosses: standing.rawLosses,
        allLossPenaltyCount: standing.allLossPenaltyCount,
        PD: standing.PD,
        OAP: standing.OAP,
        S: standing.S,
        opponents: standing.opponents.map((id) => teamNumbers.get(id) ?? "?"),
      })),
    };
  } catch (error) {
    if (error instanceof StandingsDataIntegrityError) {
      return { status: "UNAVAILABLE", reason: "MALFORMED_SUBMITTED_BALLOT" };
    }
    if (error instanceof OfficialScoringPolicyError) {
      throw new ReconciliationSnapshotError("RANKING_POLICY_BLOCKED");
    }
    throw error;
  }
}

export function buildReconciliationSnapshot(
  tournament: LoadedTournament,
  input: Readonly<{ fingerprintKey: Buffer; source: ReconciliationSource; now: Date }>
): ReconciliationSnapshot {
  if (tournament.rankingFormulaVersion !== "opponent_adjusted_v2") {
    throw new ReconciliationSnapshotError("RANKING_POLICY_BLOCKED");
  }
  if (!isFormat(tournament.format)) {
    throw new ReconciliationSnapshotError("UNSUPPORTED_FORMAT");
  }
  const format = tournament.format;
  const scoreOrder = new Map(reconciliationScoreKeys(format).map((key, index) => [key, index]));
  const teamNumbers = new Map(tournament.teams.map((team) => [team.id, team.teamNumber]));
  const { fingerprintKey: key } = input;

  const pairings: SnapshotPairing[] = tournament.pairings.map((pairing) => {
    const ballots: SnapshotBallot[] = pairing.ballots.map((ballot) => {
      const seen = new Set<string>();
      const scores = ballot.scores
        // A draft row may hold a Comment before its score (value NULL); it is
        // not a score, so the portable snapshot carries scored rows only.
        .flatMap((score) => (score.value === null ? [] : [{ ...score, value: score.value }]))
        .map((score) => ({ ...score, key: `${score.side}:${score.category}:${score.slot ?? "none"}` }))
        // Only fields in the enforced score structure are portable. Each field
        // appears at most once, as the Ballot lifecycle guarantees.
        .filter((score) => scoreOrder.has(score.key) && !seen.has(score.key) && seen.add(score.key))
        .sort((a, b) => scoreOrder.get(a.key)! - scoreOrder.get(b.key)!)
        .map((score) => ({
          key: score.key,
          value: score.value,
          commentFingerprint: fingerprint(key, score.key, score.comment),
        }));
      const complete = ballot.prosecutionTotal !== null && ballot.defenseTotal !== null;
      let winner: BallotWinner | null = null;
      if (ballot.winnerTeamId === pairing.prosecutionId) winner = "P";
      else if (ballot.winnerTeamId === pairing.defenseId) winner = "D";
      else if (ballot.winnerTeamId === null && complete && ballot.margin !== null) winner = "TIE";
      return {
        judgeName: ballot.judgeName,
        // The same rule the authoritative Standings API uses to count a Ballot.
        counted: ballot.submitted && ballot.lifecycleStatus === "SUBMITTED",
        position: ballot.judgeAssignment?.position ?? null,
        provenance: ballot.provenance,
        lifecycleStatus: ballot.lifecycleStatus,
        prosecutionTotal: ballot.prosecutionTotal,
        defenseTotal: ballot.defenseTotal,
        winner,
        margin: ballot.margin,
        generalCommentFingerprint: fingerprint(key, "general", ballot.generalComments),
        scores,
      };
    });
    ballots.sort((a, b) =>
      normalizeJudgeName(a.judgeName).localeCompare(normalizeJudgeName(b.judgeName))
    );
    return {
      roundNumber: pairing.roundNumber,
      championship: pairing.isChampionship,
      prosecutionTeamNumber: teamNumbers.get(pairing.prosecutionId) ?? "?",
      defenseTeamNumber: teamNumbers.get(pairing.defenseId) ?? "?",
      prosecutionAllLossPenalty: pairing.prosecutionAllLossPenalty,
      defenseAllLossPenalty: pairing.defenseAllLossPenalty,
      ballots,
    };
  });
  pairings.sort(
    (a, b) =>
      Number(a.championship) - Number(b.championship) ||
      a.roundNumber - b.roundNumber ||
      compareTeamNumbers(a.prosecutionTeamNumber, b.prosecutionTeamNumber) ||
      compareTeamNumbers(a.defenseTeamNumber, b.defenseTeamNumber)
  );

  return {
    schema: RECONCILIATION_SNAPSHOT_SCHEMA,
    version: RECONCILIATION_SNAPSHOT_VERSION,
    source: { ...input.source, generatedAt: input.now.toISOString() },
    tournament: {
      name: tournament.name,
      format,
      rounds: tournament.rounds,
      rankingFormulaVersion: "opponent_adjusted_v2",
    },
    commentFingerprints: {
      algorithm: RECONCILIATION_FINGERPRINT_ALGORITHM,
      keyCheck: createHmac("sha256", key).update(KEY_CHECK_MESSAGE).digest("hex"),
    },
    teams: [...tournament.teams]
      .sort((a, b) => compareTeamNumbers(a.teamNumber, b.teamNumber))
      .map((team) => ({ teamNumber: team.teamNumber, name: team.name })),
    pairings,
    standings: snapshotStandings(tournament),
  };
}

// Reads only. The caller must already have verified exact-tournament ADMIN
// authority for tournamentId.
export async function loadReconciliationSnapshot(
  database: PrismaClient,
  input: Readonly<{
    tournamentId: string;
    fingerprintKey: Buffer;
    source: ReconciliationSource;
    now: Date;
  }>
) {
  const tournament = await loadTournament(database, input.tournamentId);
  if (!tournament) throw new ReconciliationSnapshotError("NOT_FOUND");
  return buildReconciliationSnapshot(tournament, input);
}
